// Claim: each call to the search daemon gets its own reply or a failure, however the bytes
// are cut up and whatever happens to the connection. The connection holds the process open
// exactly while a call waits.
// Bounds: every way to cut the shortest reply into chunks, and every sequence of 4 events
// on a connection and those that replace it. LCB_PROOFS=full tries every cut and 7 events.
// Stands for: src/db/search/daemon-connection.ts (DaemonConnection).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DaemonConnection, type Reply } from "@/db/search/daemon-connection";
import { standInReader } from "./stand-in-search";
import { frame, VirtualLoop, type StandInSocket } from "./virtual-loop";

const full = process.env.LCB_PROOFS === "full";

describe("a reply cut into chunks", () => {
  interface Reading {
    take(socket: StandInSocket, chunk: Buffer): void;
    settle(id: number): { resolve(reply: Reply): void };
    parts: Buffer[];
    bytes: number;
  }
  // The shortest reply the client accepts. A longer one only adds bytes after the length.
  const last = { id: 2, ok: true };
  const bytes = frame(last);
  const delivered: Reply[] = [];
  const reading = new DaemonConnection("unused", () => {}) as unknown as Reading;
  reading.settle = () => ({ resolve: (reply) => delivered.push(reply) });
  const socket = undefined as unknown as StandInSocket;

  // Reads `before` whole replies and `held` bytes of the last in one chunk, then the rest of
  // the last, cut before byte `held + k + 1` for each bit k of `cuts`.
  function read(before: Buffer, held: number, cuts: number): void {
    delivered.length = 0;
    const first = Buffer.concat([before, bytes.subarray(0, held)]);
    if (first.length > 0) reading.take(socket, first);
    let from = held;
    for (let end = held + 1; end <= bytes.length; end++) {
      if (end < bytes.length && !((cuts >> (end - held - 1)) & 1)) continue;
      reading.take(socket, bytes.subarray(from, end));
      from = end;
      if (reading.bytes !== reading.parts.reduce((sum, part) => sum + part.length, 0)) {
        throw new Error(`miscounts its bytes: held ${held}, cuts ${cuts.toString(2)}`);
      }
    }
  }

  it("is delivered once and whole, wherever the cuts fall", () => {
    const earlier = [0, 1, 2].map((count) =>
      Buffer.concat(Array.from({ length: count }, () => frame({ id: 1, ok: true }))),
    );
    // Past the length, one more cut position stands for the rest, as none is read alone.
    const cutPlaces = full ? bytes.length - 1 : 9;
    let tried = 0;
    for (const [count, before] of earlier.entries()) {
      for (let held = count === 0 ? 0 : 1; held < bytes.length; held++) {
        const places = Math.min(cutPlaces, bytes.length - 1 - held);
        // Two earlier replies leave what one does. A few cuts check that.
        for (let cuts = 0; cuts < 2 ** (count === 2 ? Math.min(places, 6) : places); cuts++) {
          read(before, held, cuts);
          const got = delivered.map(({ id }) => id).join();
          if (got !== [...Array(count).fill(1), 2].join() || reading.bytes !== 0) {
            throw new Error(`reads ${got}: ${count} before, held ${held}, cuts ${cuts}`);
          }
          tried++;
        }
      }
    }
    expect(tried).toBeGreaterThan(full ? 2 ** 22 : 10_000);
  }, 600_000);
});

describe("a connection to the search daemon", () => {
  const loop = new VirtualLoop();
  beforeAll(() => loop.install());
  afterAll(() => {
    loop.restore();
    vi.restoreAllMocks();
  });

  const EVENTS = [
    ...["call", "reply 1", "reply 2", "reply 3", "wait out", "close", "error", "cut off"],
    ...["old close", "unread", "fill", "drain", "shut"],
  ] as const;
  type Event = (typeof EVENTS)[number];

  // What each call must come to, worked out without the connection.
  class Expected {
    calls: string[] = [];
    open = false;
    isFull = false;
    drops = 0;

    apply(event: Event): void {
      const waiting = this.calls.flatMap((outcome, k) => (outcome === "waiting" ? [k] : []));
      const fail = (reason: string) => waiting.forEach((k) => (this.calls[k] = reason));
      if (event === "call") {
        this.calls.push(this.isFull ? "full" : "waiting");
        this.open = true;
      } else if (event === "wait out") fail("late");
      else if (event === "fill") this.isFull = this.open;
      else if (event === "drain") this.isFull = false;
      else if (event.startsWith("reply")) {
        // Only calls that were sent have an ID.
        const sent = this.calls.flatMap((outcome, k) => (outcome === "full" ? [] : [k]));
        const asked = sent[Number(event.slice(6)) - 1];
        if (this.open && asked !== undefined && this.calls[asked] === "waiting") {
          this.calls[asked] = `reply ${sent.indexOf(asked) + 1}`;
        }
      } else if (event !== "unread" && event !== "old close" && this.open) {
        fail(event === "error" ? "broken" : "closed");
        this.open = false;
        this.isFull = false;
        this.drops++;
      }
    }
  }

  const outcomeOf = (error: Error) =>
    /didn't answer/.test(error.message)
      ? "late"
      : /full/.test(error.message)
        ? "full"
        : /closed/.test(error.message)
          ? "closed"
          : "broken";

  async function play(events: readonly Event[]): Promise<void> {
    loop.sockets.length = 0;
    loop.readers.set(
      "\0one",
      standInReader(() => undefined),
    );
    let drops = 0;
    const connection = new DaemonConnection("@one", () => drops++);
    const expected = new Expected();
    // Node says "close" once for each socket. For one the client destroyed, that can come
    // after its replacement has opened.
    const closed = new Set<StandInSocket>();
    const sayClosed = (socket: StandInSocket) => {
      if (closed.has(socket)) return;
      closed.add(socket);
      socket.emit("close");
    };
    const calls: { outcome: string }[] = [];
    const written: number[] = [];
    for (const event of events) {
      const socket = loop.sockets.at(-1);
      const live = socket && !socket.destroyed ? socket : undefined;
      if (event === "call") {
        const call = { outcome: "waiting" };
        calls.push(call);
        connection.call({ op: "search" }, 100).then(
          (reply) => (call.outcome = `reply ${reply.for as number}`),
          (error: Error) => (call.outcome = outcomeOf(error)),
        );
      } else if (event.startsWith("reply")) {
        const id = Number(event.slice(6));
        live?.emit("data", frame({ id, ok: true, for: id }));
      } else if (event === "unread") live?.emit("data", frame({ id: null, ok: false }));
      else if (event === "close") {
        if (live) sayClosed(live);
      } else if (event === "old close") {
        loop.sockets.filter(({ destroyed }) => destroyed).forEach(sayClosed);
      } else if (event === "cut off") {
        live?.emit("data", frame({ id: 1, ok: true }).subarray(0, 9));
        if (live) sayClosed(live);
      } else if (event === "error") live?.emit("error", new Error("reset"));
      else if (event === "shut") connection.close();
      else if (event === "wait out") await loop.pass(loop.now + 101);
      else if (live) live.writableNeedDrain = event === "fill";
      await loop.pass(loop.now);
      expected.apply(event);

      const label = `after ${event} in ${events.join(", ")}`;
      const outcomes = calls.map(({ outcome }) => outcome).join();
      if (outcomes !== expected.calls.join()) {
        throw new Error(`${outcomes}, not ${expected.calls.join()}, ${label}`);
      }
      if (drops !== expected.drops) {
        throw new Error(`says it closed ${drops} times, not ${expected.drops}, ${label}`);
      }
      for (const [k, each] of loop.sockets.entries()) {
        const current = k === loop.sockets.length - 1 && expected.open;
        if (each.destroyed === current) throw new Error(`keeps a dropped socket ${label}`);
        const waits = expected.calls.includes("waiting");
        if (current && each.referenced !== waits) throw new Error(`holds the process ${label}`);
      }
      written.splice(0, written.length, ...loop.sockets.flatMap(({ requests }) => requests));
      if (new Set(written).size !== written.length) throw new Error(`repeats an ID ${label}`);
    }
    connection.close();
    await loop.pass(loop.now + 1_000);
  }

  it("answers each call with its own reply or a failure, whatever happens to it", async () => {
    const most = full ? 7 : 4;
    let played = 0;
    const from = async (events: Event[]): Promise<void> => {
      if (events.length === most) {
        played++;
        return play(events);
      }
      // Nothing happens on a connection before its first call.
      for (const event of events.length === 0 ? (["call"] as const) : EVENTS) {
        await from([...events, event]);
      }
    };
    await from([]);
    expect(played).toBe(EVENTS.length ** (most - 1));
  }, 1_800_000);
});
