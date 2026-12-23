import type { Socket } from "node:net";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DaemonConnection } from "@/db/search/daemon-connection";
import { withSocketServer } from "../socket-server";
import { runs } from "./runs";

interface Asked {
  id: number;
  call: number;
}

// How many levels of objects and arrays a value holds, counted without the client's code.
function levelsOf(value: unknown): number {
  if (typeof value !== "object" || value === null) return 0;
  return 1 + Math.max(0, ...Object.values(value).map(levelsOf));
}

function frame(body: object): Buffer {
  const json = Buffer.from(JSON.stringify(body));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(json.length, 0);
  return Buffer.concat([head, json]);
}

// The daemon can't tell which request it couldn't read, so its answer names none.
const UNREAD = { id: null, ok: false, error: "bad JSON" };

// Serves every run of one property. `onAsked` gets each request the daemon could read.
function later<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

async function withDaemon(
  work: (daemon: {
    address: string;
    take: (listener: (asked: Asked, connection: Socket) => void) => void;
    unread: () => Promise<void>;
  }) => Promise<void>,
) {
  let listener: (asked: Asked, connection: Socket) => void = () => {};
  let sawUnreadable = later<void>();
  const serve = (connection: Socket) => {
    connection.on("error", () => {});
    let held: Buffer[] = [];
    let bytes = 0;
    connection.on("data", (chunk: Buffer) => {
      held.push(chunk);
      bytes += chunk.length;
      for (;;) {
        if (bytes < 4) return;
        if (held[0]!.length < 4) held = [Buffer.concat(held)];
        const end = 4 + held[0]!.readUInt32LE(0);
        if (bytes < end) return;
        const all = Buffer.concat(held);
        held = [all.subarray(end)];
        bytes -= end;
        const asked = JSON.parse(all.toString("utf8", 4, end)) as Asked;
        // serde_json refuses JSON nested 128 levels deep.
        if (levelsOf(asked) >= 128) {
          connection.write(frame(UNREAD));
          sawUnreadable.resolve();
        } else {
          listener(asked, connection);
        }
      }
    });
  };
  await withSocketServer(serve, (address) =>
    work({
      address,
      take: (next) => {
        listener = next;
        sawUnreadable = later<void>();
      },
      unread: () => sawUnreadable.promise,
    }),
  );
}

// One turn of Node's event loop, in which it reads its sockets.
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

const settle = (call: Promise<unknown>) =>
  call.then(
    (reply) => ({ reply }),
    (error: Error) => ({ error: error.message }),
  );

// A value nested `levels` deep, each level an object or an array beside a flat neighbour.
function nested(levels: number, objects: readonly boolean[]): unknown {
  let value: unknown = 0;
  for (let level = 0; level < levels; level++) {
    value = objects[level % objects.length] ? { flat: 1, c: value } : [0, value];
  }
  return value;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("a connection to the search daemon", () => {
  it("refuses exactly the requests nested over 127 levels before sending them, and answers the rest (#949)", async () => {
    const levels = fc.oneof(
      { arbitrary: fc.constantFrom(125, 126, 127, 128), weight: 3 },
      { arbitrary: fc.integer({ min: 0, max: 300 }), weight: 2 },
    );
    const request = fc.record({
      levels,
      objects: fc.array(fc.boolean(), { minLength: 1, maxLength: 3 }),
    });
    await withDaemon(async (daemon) => {
      await fc.assert(
        fc.asyncProperty(fc.array(request, { minLength: 1, maxLength: 6 }), async (requests) => {
          const received: number[] = [];
          daemon.take(({ id, call }, connection) => {
            received.push(call);
            connection.write(frame({ id, ok: true, call }));
          });
          const onClose = vi.fn();
          const connection = new DaemonConnection(daemon.address, onClose);
          try {
            const reached = daemon.unread().then(() => ({ error: "reached the daemon" }));
            const outcomes = await Promise.all(
              requests.map(({ levels: deep, objects }, call) =>
                Promise.race([
                  settle(connection.call({ call, tree: nested(deep, objects) }, 30_000)),
                  reached,
                ]),
              ),
            );
            // The request object is one level itself.
            const sent = requests.map((each) => each.levels + 1 <= 127);
            expect(outcomes).toEqual(
              sent.map((readable, call) =>
                readable
                  ? { reply: { id: expect.any(Number), ok: true, call } }
                  : { error: "the search daemon can't read a request nested over 127 levels" },
              ),
            );
            expect(received).toEqual([...sent.keys()].filter((call) => sent[call]));
            expect(onClose).not.toHaveBeenCalled();
          } finally {
            connection.close();
          }
        }),
        {
          ...runs(60),
          examples: [
            [
              [
                { levels: 5, objects: [true] },
                { levels: 128, objects: [true, false] },
              ],
            ],
          ],
        },
      );
    });
  });

  it("gives each call its own reply, however replies are ordered, cut up or mixed with answers to unread requests (#949)", async () => {
    const plan = fc.integer({ min: 2, max: 12 }).chain((calls) =>
      fc.record({
        // The order of answers, and which requests the daemon answers as unread.
        order: fc.shuffledSubarray(
          Array.from({ length: calls }, (_, call) => call),
          { minLength: calls },
        ),
        unread: fc.array(fc.boolean(), { minLength: calls, maxLength: calls }),
        pieces: fc.array(fc.integer({ min: 1, max: 90 }), { minLength: 1, maxLength: 6 }),
      }),
    );
    await withDaemon(async (daemon) => {
      await fc.assert(
        fc.asyncProperty(plan, async ({ order, unread, pieces }) => {
          const asked = new Map<number, number>();
          const all = later<Socket>();
          daemon.take(({ id, call }, connection) => {
            asked.set(call, id);
            if (asked.size === order.length) all.resolve(connection);
          });
          const onClose = vi.fn();
          const connection = new DaemonConnection(daemon.address, onClose);
          try {
            const calls = order.map((_, call) => settle(connection.call({ call }, 30_000)));
            const daemonSide = await all.promise;
            const stream = Buffer.concat(
              order.map((call) =>
                frame(unread[call] ? UNREAD : { id: asked.get(call), ok: true, call }),
              ),
            );
            for (let at = 0, piece = 0; at < stream.length; piece++) {
              const end = at + pieces[piece % pieces.length]!;
              daemonSide.write(stream.subarray(at, end));
              at = end;
              await turn();
            }
            const answered = calls.filter((_, call) => !unread[call]);
            expect(await Promise.all(answered)).toEqual(
              [...calls.keys()]
                .filter((call) => !unread[call])
                .map((call) => ({ reply: { id: asked.get(call), ok: true, call } })),
            );
            await turn();
            expect(onClose).not.toHaveBeenCalled();
            connection.close();
            for (const waiting of calls.filter((_, call) => unread[call]))
              expect(await waiting).toEqual({ error: "the search daemon's connection was closed" });
          } finally {
            connection.close();
          }
        }),
        {
          ...runs(60),
          examples: [[{ order: [0, 1], unread: [true, false], pieces: [90] }]],
        },
      );
    });
  });

  it("holds at most a full socket and one request while the daemon stops reading, then carries on (#1000)", async () => {
    const step = fc.oneof(
      { arbitrary: fc.record({ bytes: fc.integer({ min: 100_000, max: 200_000 }) }), weight: 4 },
      { arbitrary: fc.record({ bytes: fc.integer({ min: 10, max: 5_000 }) }), weight: 2 },
      { arbitrary: fc.constant("stop reading" as const), weight: 1 },
      { arbitrary: fc.constant("read on" as const), weight: 1 },
    );
    await withDaemon(async (daemon) => {
      await fc.assert(
        fc.asyncProperty(fc.array(step, { minLength: 4, maxLength: 16 }), async (steps) => {
          let daemonSide!: Socket;
          daemon.take(({ id, call }, connection) => {
            daemonSide = connection;
            connection.write(frame({ id, ok: true, call }));
          });
          const onClose = vi.fn();
          const connection = new DaemonConnection(daemon.address, onClose);
          try {
            await connection.call({ call: -1 }, 30_000);
            const { socket } = connection as unknown as { socket: Socket };
            const sent: Promise<unknown>[] = [];
            const expected: object[] = [];
            let largest = 0;
            for (const [call, each] of steps.entries()) {
              if (each === "stop reading") daemonSide.pause();
              else if (each === "read on") daemonSide.resume();
              else {
                const empty = socket.writableLength === 0;
                const before = socket.writableLength;
                const outcome = settle(
                  connection.call({ call, x: "x".repeat(each.bytes) }, 30_000),
                );
                // A refused call settles before Node's next turn. A sent one waits longer.
                const refused = await Promise.race([outcome, Promise.resolve().then(turn)]);
                if (refused && "error" in refused) {
                  expect(refused.error).toBe("the connection to the search daemon is full");
                  expect(empty).toBe(false);
                  expect(socket.writableLength).toBeLessThanOrEqual(before);
                } else {
                  largest = Math.max(largest, each.bytes);
                  sent.push(outcome);
                  expected.push({ reply: { id: expect.any(Number), ok: true, call } });
                }
                // JSON adds a few bytes to each request.
                expect(socket.writableLength).toBeLessThanOrEqual(
                  socket.writableHighWaterMark + largest + 100,
                );
              }
              await turn();
            }
            daemonSide.resume();
            expect(await Promise.all(sent)).toEqual(expected);
            const last = steps.length;
            expect(await connection.call({ call: last }, 30_000)).toMatchObject({ call: last });
            expect(onClose).not.toHaveBeenCalled();
          } finally {
            connection.close();
          }
        }),
        {
          ...runs(20),
          examples: [[["stop reading", ...Array.from({ length: 8 }, () => ({ bytes: 150_000 }))]]],
        },
      );
    });
  });

  it("counts a reply that reached the socket in time, however long Node was busy as the wait ended (#1167)", async () => {
    const call = fc.record({
      waitMs: fc.integer({ min: 20, max: 200 }),
      // When each half of the reply reaches the socket, as a share of the wait. null: never.
      reply: fc.option(
        fc.record({ at: fc.integer({ min: 0, max: 150 }), rest: fc.integer({ min: 0, max: 30 }) }),
        { freq: 6 },
      ),
    });
    const plan = fc.record({
      calls: fc.array(call, { minLength: 1, maxLength: 6 }),
      busyFrom: fc.integer({ min: 0, max: 200 }),
      busyMs: fc.oneof(fc.constant(0), fc.integer({ min: 10, max: 300 })),
    });
    await withDaemon(async (daemon) => {
      await fc.assert(
        fc.asyncProperty(plan, async ({ calls, busyFrom, busyMs }) => {
          const asked = new Map<number, number>();
          const all = later<Socket>();
          daemon.take(({ id, call }, connection) => {
            asked.set(call, id);
            if (asked.size === calls.length) all.resolve(connection);
          });
          const connection = new DaemonConnection(daemon.address, vi.fn());
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
          try {
            const outcomes: ({ reply: unknown } | { error: string } | undefined)[] = [];
            const settled = calls.map(({ waitMs }, k) =>
              settle(connection.call({ call: k }, waitMs)).then((end) => (outcomes[k] = end)),
            );
            const daemonSide = await all.promise;
            // Node reads its sockets between a timer and the next immediate. Carry on from an
            // immediate, so the clock moved below keeps to that order.
            await turn();
            // The daemon writes one reply at a time, some in two packets.
            const arrived = calls.map(() => Infinity);
            const packets: { at: number; bytes: Buffer }[] = [];
            const replies = calls
              .flatMap(({ waitMs, reply }, k) =>
                reply ? [{ k, at: Math.round((waitMs * reply.at) / 100), rest: reply.rest }] : [],
              )
              .sort((a, b) => a.at - b.at);
            let free = 0;
            for (const { k, at, rest } of replies) {
              const bytes = frame({ id: asked.get(k), ok: true, call: k });
              const start = Math.max(at, free);
              free = arrived[k] = start + rest;
              packets.push({ at: start, bytes: bytes.subarray(0, 9) });
              packets.push({ at: free, bytes: bytes.subarray(9) });
            }
            const busyTo = busyFrom + busyMs;
            const busy = (at: number) => busyMs > 0 && at > busyFrom && at <= busyTo;
            const moments = new Set([
              ...packets.map(({ at }) => at),
              ...calls.map(({ waitMs }) => waitMs),
              busyTo,
            ]);
            let now = 0;
            // The daemon keeps writing while Node is busy, but Node runs no timer and reads
            // nothing until it is free. Then its due timers come first.
            const writeUpTo = (at: number) => {
              while (packets[0] && packets[0].at <= at) daemonSide.write(packets.shift()!.bytes);
            };
            for (const at of [...moments].sort((a, b) => a - b)) {
              if (busy(at) && at < busyTo) continue;
              if (busy(at)) writeUpTo(at);
              vi.advanceTimersByTime(at - now);
              now = at;
              writeUpTo(at);
              for (let turns = 0; turns < 3; turns++) await turn();
              for (const [k, { waitMs }] of calls.entries())
                if (waitMs > at && outcomes[k] && "error" in outcomes[k])
                  throw new Error(`call ${k} gave up ${waitMs - at} ms early`);
            }
            for (const [k, { waitMs }] of calls.entries()) {
              const freeAgain = busy(waitMs) ? busyTo : waitMs;
              const own = { reply: { id: asked.get(k), ok: true, call: k } };
              const late = { error: `the search daemon didn't answer in ${waitMs} ms` };
              if (arrived[k]! < waitMs) expect(outcomes[k]).toEqual(own);
              else if (arrived[k]! > freeAgain) expect(outcomes[k]).toEqual(late);
              // Whether a reply counts that came after the wait but before Node was free is
              // left open. It must still be one or the other.
              else expect([own, late]).toContainEqual(outcomes[k]);
            }
            await Promise.all(settled);
          } finally {
            vi.useRealTimers();
            connection.close();
          }
        }),
        {
          ...runs(120),
          examples: [
            [{ calls: [{ waitMs: 100, reply: { at: 90, rest: 0 } }], busyFrom: 50, busyMs: 100 }],
          ],
        },
      );
    });
  });
});
