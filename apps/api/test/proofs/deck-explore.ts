import { syncBuiltinESMExports } from "node:module";
import timers from "node:timers/promises";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { vi } from "vitest";

// Runs real asynchronous code through every order of outside events, up to a depth.
//
// Node finishes all promise work between two outside events (a timer, a socket, a request),
// so an order of events decides everything the code does, when nothing it awaits needs an
// event of its own. A world holds the code and what it is waiting for. Each path starts a
// new world, takes one event at a time and lets the code settle in between. Then `finish`
// answers everything still waiting, to show nothing is left behind.

export interface Event {
  name: string;
  run(): void;
}

export interface World {
  // What can happen next.
  events(): Event[];
  // Throws when a law is broken.
  check(): void;
  // Ends everything, and checks that nothing is left.
  finish(): Promise<void>;
}

export const settle = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};

// The next timer fires. Only the order matters, so time jumps to it.
export const timerEvents = (): Event[] =>
  vi.getTimerCount() > 0 ? [{ name: "timer", run: () => vi.advanceTimersToNextTimer() }] : [];

const dialect = new PgDialect();

/** The limit a read's first statement sets, at which Postgres stops it (readsBefore, query.ts). */
export const statementLimitMs = (statement: SQL): number =>
  Number(dialect.sqlToQuery(statement).params[0]);

// A busy process fires its timers late: the clock moves on, and they are still to come.
let lateMs = 0;
export const lateTimers = (ms: number): Event => ({
  name: `${ms} ms with no timer`,
  run: () => void (lateMs += ms),
});

export async function finishTimers() {
  for (let timers = 0; vi.getTimerCount() > 0; timers++) {
    if (timers > 1_000) throw new Error("the timers never end");
    vi.advanceTimersToNextTimer();
    await settle();
  }
}

/**
 * Makes node:timers/promises and AbortSignal.timeout wait on setTimeout, which fake timers
 * replace. Returns the way back.
 */
export function waitOnSetTimeout(): () => void {
  const { setTimeout: delay } = timers;
  const { timeout } = AbortSignal;
  timers.setTimeout = (<T>(ms: number, value: T, { signal }: { signal?: AbortSignal } = {}) =>
    new Promise<T>((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        reject(new Error("aborted"));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", stop);
        resolve(value);
      }, ms);
      if (signal?.aborted) return stop();
      signal?.addEventListener("abort", stop, { once: true });
    })) as typeof timers.setTimeout;
  syncBuiltinESMExports();
  AbortSignal.timeout = (ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("timed out", "TimeoutError")), ms);
    return controller.signal;
  };
  return () => {
    timers.setTimeout = delay;
    syncBuiltinESMExports();
    AbortSignal.timeout = timeout;
  };
}

/** Runs every path of up to `depth` events and gives their number. */
export async function everyOrder(depth: number, start: () => World): Promise<number> {
  const path: { taken: number; of: number }[] = [];
  let paths = 0;
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  const clock = performance.now.bind(performance);
  performance.now = () => clock() + lateMs;
  try {
    do {
      vi.clearAllTimers();
      lateMs = 0;
      const names: string[] = [];
      const world = start();
      try {
        for (let step = 0; step < depth; step++) {
          const events = world.events();
          if (events.length === 0) break;
          path[step] ??= { taken: 0, of: events.length };
          const event = events[path[step]!.taken]!;
          names.push(event.name);
          event.run();
          await settle();
          world.check();
        }
        await world.finish();
      } catch (error) {
        throw new Error(`after ${names.join(", ")}: ${String(error)}`, { cause: error });
      }
      paths++;
      while (path.length > 0 && path.at(-1)!.taken === path.at(-1)!.of - 1) path.pop();
      if (path.length > 0) path.at(-1)!.taken++;
    } while (path.length > 0);
  } finally {
    vi.clearAllTimers();
    performance.now = clock;
    vi.useRealTimers();
  }
  return paths;
}

export function law(holds: boolean, name: string): asserts holds {
  if (!holds) throw new Error(`broken law: ${name}`);
}
