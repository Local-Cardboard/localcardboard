// Runs the real daemon client, its connection and the pool gate on a clock the test owns, so
// a proof can try every order and time of the daemon's replies in seconds. It stands in for
// Node's event loop and net.connect. Each turn runs the timers that are due, then the socket
// data that has arrived, then the immediates, as Node does. A stall holds one turn up, as a
// busy process would. Everything above the socket is the product's own code.
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import timers from "node:timers/promises";

interface Task {
  at: number;
  order: number;
  run: () => void;
}

export type Request = Record<string, unknown> & { id: number; op: string; timeLimitMs?: number };

/** What a stand-in reader does with one request: reply `after` ms, or never. */
export interface Plan {
  after: number;
  body: Record<string, unknown> | "close";
}

export interface Reader {
  up?: boolean;
  answer: (request: Request) => Plan | undefined;
  // Every request, and every connection as "connect".
  received: { op: string; at: number }[];
}

const realImmediate = setImmediate;
const drained = () => new Promise<void>((resolve) => realImmediate(resolve));
const byTime = (a: Task, b: Task) => a.at - b.at || a.order - b.order;

export class VirtualLoop {
  now = 1_000_000;
  readonly readers = new Map<string, Reader>();
  readonly sockets: StandInSocket[] = [];
  private order = 0;
  private timers = new Set<Task>();
  private arrivals = new Set<Task>();
  private immediates: (() => void)[] = [];
  private stalls: { at: number; ms: number }[] = [];
  private jump: { reads: number; ms: number } | undefined;
  private undo: (() => void)[] = [];

  install(): void {
    const replace = <T extends object, K extends keyof T>(target: T, key: K, value: unknown) => {
      const before = target[key];
      target[key] = value as T[K];
      this.undo.push(() => (target[key] = before));
    };
    replace(globalThis, "setTimeout", (run: () => void, ms = 0) => this.timer(run, ms));
    replace(globalThis, "clearTimeout", (task: Task | undefined) => {
      if (task) this.timers.delete(task);
    });
    replace(globalThis, "setImmediate", (run: () => void) => void this.immediates.push(run));
    replace(performance, "now", () => {
      if (this.jump && this.jump.reads-- === 0) {
        this.now += this.jump.ms;
        this.jump = undefined;
      }
      return this.now;
    });
    replace(timers, "setTimeout", (ms: number) => new Promise<void>((r) => this.timer(r, ms)));
    replace(net, "connect", ({ path }: { path: string }) => new StandInSocket(this, path));
    syncBuiltinESMExports();
  }

  restore(): void {
    for (const undo of this.undo.splice(0).toReversed()) undo();
    syncBuiltinESMExports();
  }

  /** Holds the turn that starts at or after `at` up for `ms`, before its timers run. */
  stall(at: number, ms: number): void {
    this.stalls.push({ at, ms });
  }

  /** Moves the clock on by `ms` when the code reads it for the `nth` time from now, from 0. */
  jumpAtRead(nth: number, ms: number): void {
    this.jump = { reads: nth, ms };
  }

  /** Whether the code read the clock often enough to reach the last jump. */
  jumped(): boolean {
    const reached = this.jump === undefined;
    this.jump = undefined;
    return reached;
  }

  /** Runs `run` in the turn at `at`, where the socket data is read. */
  arrive(at: number, run: () => void): void {
    this.arrivals.add({ at, order: this.order++, run });
  }

  /** Turns the loop until `work` settles, or nothing is left to wait for. */
  async settle<T>(work: Promise<T>, until = Infinity): Promise<Settled<T>> {
    const state: { done?: Settled<T> } = {};
    work.then(
      (value) => (state.done = { at: this.now, value }),
      (error: unknown) => (state.done = { at: this.now, error }),
    );
    await drained();
    while (!state.done && (await this.turn(until)));
    return state.done ?? { at: this.now, pending: true };
  }

  /** Turns the loop until the clock reads `at`, and lets what that settles go on. */
  async pass(at: number): Promise<void> {
    await drained();
    while (await this.turn(at));
    this.now = Math.max(this.now, at);
  }

  private timer(run: () => void, ms: number): Task {
    // Node waits whole milliseconds, at least one.
    const wait = ms >= 1 ? Math.trunc(ms) : 1;
    const task = { at: this.now + wait, order: this.order++, run, unref: () => task };
    this.timers.add(task);
    return task;
  }

  private async turn(until: number): Promise<boolean> {
    const next = Math.min(
      this.immediates.length > 0 ? this.now : Infinity,
      ...[...this.timers, ...this.arrivals].map(({ at }) => at),
    );
    if (next === Infinity || next > until) return false;
    this.now = Math.max(this.now, next);
    for (const stall of this.stalls.filter(({ at }) => at <= this.now)) {
      this.stalls.splice(this.stalls.indexOf(stall), 1);
      this.now = Math.max(this.now, stall.at) + stall.ms;
    }
    for (const queue of [this.timers, this.arrivals]) {
      const due = [...queue].filter(({ at }) => at <= this.now).sort(byTime);
      for (const task of due) {
        // One timer can clear another that is due in the same turn.
        if (!queue.delete(task)) continue;
        task.run();
        await drained();
      }
    }
    for (const run of this.immediates.splice(0)) {
      run();
      await drained();
    }
    return true;
  }
}

export type Settled<T> = { at: number; value?: T; error?: unknown; pending?: true };

export class StandInSocket extends EventEmitter {
  writableNeedDrain = false;
  destroyed = false;
  referenced = true;
  readonly requests: number[] = [];

  constructor(
    private readonly loop: VirtualLoop,
    readonly path: string,
  ) {
    super();
    loop.sockets.push(this);
    const reader = loop.readers.get(path);
    reader?.received.push({ op: "connect", at: loop.now });
    const up = reader !== undefined && reader.up !== false;
    loop.arrive(loop.now, () =>
      up
        ? this.emit("connect")
        : this.emit("error", Object.assign(new Error("refused"), { code: "ECONNREFUSED" })),
    );
  }

  write(bytes: Buffer): boolean {
    const request = JSON.parse(bytes.toString("utf8", 4)) as Request;
    const reader = this.loop.readers.get(this.path)!;
    reader.received.push({ op: request.op, at: this.loop.now });
    this.requests.push(request.id);
    const plan = reader.answer(request);
    if (!plan) return true;
    this.loop.arrive(this.loop.now + plan.after, () => {
      if (this.destroyed) return;
      if (plan.body === "close") this.emit("close");
      else this.emit("data", frame({ id: request.id, ...plan.body }));
    });
    return true;
  }

  ref(): this {
    this.referenced = true;
    return this;
  }

  unref(): this {
    this.referenced = false;
    return this;
  }

  setNoDelay(): this {
    return this;
  }

  destroy(): this {
    this.destroyed = true;
    return this;
  }
}

export function frame(body: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(body));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(json.length, 0);
  return Buffer.concat([head, json]);
}

/** A promise the caller settles, as Promise.withResolvers gives. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, failed) => {
    resolve = done;
    reject = failed;
  });
  return { promise, resolve, reject };
}
