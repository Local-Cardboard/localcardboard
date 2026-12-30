import { AsyncLocalStorage } from "node:async_hooks";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import * as cardPage from "@/db/card-page";
import type { Db } from "@/db/query";
import * as engine from "@/db/search/engine";
import { answerSearch } from "@/db/search/search-endpoint";
import type { Answer } from "@/lib/request-log";
import { finish } from "./daemon-client-readers";
import { runs } from "./runs";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.stubEnv("LCB_SEARCH_SOCKET", "@primary");
  vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", "@standby");
  vi.stubEnv("LCB_SEARCH_FALLBACK", "postgres");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
// Lets all work that is ready go on, while the clock stands still.
const settle = () => new Promise<void>((resolve) => process.nextTick(resolve));
const maybe = <T>(arbitrary: fc.Arbitrary<T>, freq: number) =>
  fc.option(arbitrary, { nil: undefined, freq });
const count = (length: number) => Array.from({ length }, (_, k) => k);

// A pool with a connection for every read, so only the lines hold a request back.
const openPool = () =>
  ({
    transaction: async (work: (tx: unknown) => Promise<unknown>) =>
      work({ execute: async () => [] }),
  }) as unknown as Db;

/** Sends every burst of players at its own time, one player after another. */
async function arrive<T>(
  bursts: { at: number; players: T[] }[],
  ask: (player: T, id: number) => Promise<void>,
) {
  let ids = 0;
  const waves = bursts.map(async ({ at, players }) => {
    await wait(at);
    // A player who leaves at this moment is out of the line before the next one comes.
    await settle();
    const asked: Promise<void>[] = [];
    for (const player of players) {
      asked.push(ask(player, ids++));
      await settle();
    }
    await Promise.all(asked);
  });
  await finish(Promise.all(waves));
}

type Outcome = "answered" | "left" | "busy" | "too slow" | "failed";

/** How a request ended and when. A failure is one that would reach the player as a 500. */
async function outcome(answer: Promise<Answer>, expected: Error[] = []) {
  const result = await answer.then(
    async ({ response }): Promise<Outcome> => {
      const { ok, refusal } = (await response.json()) as { ok: boolean; refusal?: string };
      if (ok) return "answered";
      if (refusal === "left") {
        expect(response.status).toBe(499);
        return "left";
      }
      if (refusal !== "busy") return "too slow";
      expect(response.status).toBe(503);
      expect(response.headers.get("Retry-After")).toBe("1");
      return "busy";
    },
    (error: unknown): Outcome => {
      expect(expected).toContain(error);
      return "failed";
    },
  );
  return { result, at: performance.now() };
}

type Found = Awaited<ReturnType<typeof engine.searchWithTimeLimit>>;
const FOUND = {
  ...{ ok: true, cards: [], total: 0, leftOut: 0, page: 1, pageSize: 60, warnings: [] },
  coverage: { shops: 0, inventories: 0 },
} as unknown as Found;
const TOO_SLOW = { ok: false, refusal: "timed-out", message: "", warnings: [] } as unknown as Found;
const search = (text: string, signal?: AbortSignal) =>
  new Request(`http://127.0.0.1/api/search?q=${encodeURIComponent(text)}`, { signal });

describe("the line of searches", () => {
  const MAX_WAIT_MS = 4_000;
  const read = fc.record({
    // The daemon answers, or fails and leaves the search to Postgres.
    daemonMs: fc.integer({ min: 0, max: 300 }),
    postgresMs: maybe(fc.integer({ min: 0, max: 690 }), 2),
  });
  const player = fc.record({
    asks: fc.nat({ max: 59 }),
    leavesAfterMs: maybe(fc.integer({ min: 1, max: 1_000 }), 8),
  });
  const plan = fc.record({
    standby: fc.oneof(fc.constant(true), fc.boolean()),
    reads: fc.oneof(
      fc.array(read, { minLength: 1, maxLength: 60 }),
      // No daemon runs, so Postgres reads every search.
      fc.array(fc.record({ daemonMs: fc.constantFrom(0, 5), postgresMs: fc.nat({ max: 690 }) }), {
        minLength: 1,
        maxLength: 60,
      }),
    ),
    bursts: fc.array(
      fc.record({
        at: fc.integer({ min: 0, max: 2_000 }),
        players: fc.array(player, { minLength: 1, maxLength: 60 }),
      }),
      { minLength: 1, maxLength: 4 },
    ),
  });
  const together = (players: number, postgresMs?: number) => ({
    standby: true,
    reads: [{ daemonMs: 10, postgresMs }],
    bursts: [
      { at: 0, players: count(players).map((asks) => ({ asks, leavesAfterMs: undefined })) },
    ],
  });
  // Four searches end together, and the next in line ask the daemon before Postgres. So for a
  // moment no search reads Postgres while 36 wait.
  const longLine = {
    standby: true,
    reads: [{ daemonMs: 5, postgresMs: 100 }],
    bursts: [{ at: 0, players: together(4).bursts[0]!.players }].concat([
      {
        at: 50,
        players: count(40).map((k) => ({ asks: k + 4, leavesAfterMs: undefined })),
      },
    ]),
  };

  it("runs at most 24 searches, or 4 once Postgres answers, and gives each free place to one that waits (#983, #1003)", async () => {
    await fc.assert(
      fc.asyncProperty(plan, async ({ standby, reads, bursts }) => {
        vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", standby ? "@standby" : "");
        const db = openPool();
        const broken = new Set<string>();
        const law = (holds: boolean, what: string) => holds || broken.add(what);

        const asking = new AsyncLocalStorage<number>();
        // Timers due together run in one go, though two replies never reach Node that way. So
        // let each one's work settle before the next.
        let last = Promise.resolve();
        const waitAlone = async (ms: number) => {
          await wait(ms);
          const before = last;
          last = before.then(settle);
          await before;
        };
        let arriving = false;
        const running = new Set<{ onPostgres: boolean }>();
        const onPostgres = () => [...running].filter((each) => each.onPostgres).length;
        const mostNow = () => (onPostgres() > 0 ? 4 : 24);
        // How many searches could run once the last one to end had left its place.
        let mostAtEnd = 24;
        let timesIdle = 0;
        const waiting = new Map<string, Set<number>>();
        const line = (text: string) => {
          if (!waiting.has(text)) waiting.set(text, new Set());
          return waiting.get(text)!;
        };
        const toldFull = new Set<number>();
        const served = new Set<number>();

        vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(
          async (_db, { text }, _ms, beforePostgres) => {
            const { daemonMs, postgresMs } = reads[Number(text) % reads.length]!;
            const asker = asking.getStore()!;
            // Told that Postgres was full, a search asks for a place again, as a new one does.
            const asksAgain = toldFull.has(asker);
            law(!served.has(asker) || asksAgain, "a search is read once");
            // Players who wait for the same search share one read.
            const sharing = arriving ? [asker] : [...line(text), asker];
            for (const each of sharing) {
              served.add(each);
              line(text).delete(each);
            }
            const mine = { onPostgres: false };
            const most = arriving
              ? mostNow()
              : asksAgain
                ? Math.max(mostNow(), mostAtEnd)
                : mostAtEnd;
            law(running.size < most, "a search starts in a free place");
            const startedBeside = onPostgres();
            const idleBefore = timesIdle;
            running.add(mine);
            try {
              await waitAlone(daemonMs);
              if (postgresMs === undefined) return FOUND;
              const refused = beforePostgres?.();
              if (refused !== undefined) {
                law(onPostgres() === 4, "Postgres is full with 4 searches");
                law(
                  startedBeside === 0 || timesIdle > idleBefore,
                  "a search let in while Postgres answers finds a place there",
                );
                for (const each of sharing) {
                  served.delete(each);
                  toldFull.add(each);
                  line(text).add(each);
                }
                return refused;
              }
              mine.onPostgres = true;
              law(onPostgres() <= 4, "Postgres answers at most 4 searches at once");
              await waitAlone(postgresMs);
              return FOUND;
            } finally {
              running.delete(mine);
              mostAtEnd = mostNow();
              if (mine.onPostgres && onPostgres() === 0) timesIdle++;
              // Look again once the line has moved, before the next timer.
              setImmediate(() => {
                const left = [...waiting.values()].reduce((sum, { size }) => sum + size, 0);
                law(left === 0 || running.size >= mostNow(), "no search waits beside a free place");
              });
            }
          },
        );

        const ask = async (id: number, text: string, leavesAfterMs: number | undefined) => {
          const visit = new AbortController();
          if (leavesAfterMs !== undefined) setTimeout(() => visit.abort(), leavesAfterMs);
          const arrived = performance.now();
          const free = running.size < mostNow();
          line(text).add(id);
          arriving = true;
          const answer = answerSearch(db, search(text, visit.signal));
          arriving = false;
          law(served.has(id) === free, "a search starts at once exactly when a place is free");
          const { result, at } = await outcome(answer);
          line(text).delete(id);
          const waited = at - arrived;
          if (result === "too slow") law(waited >= 5_000, "a search has 5 s");
          if (result === "left") {
            const left = leavesAfterMs !== undefined && waited >= leavesAfterMs;
            law(left, "only a player who left is logged as gone");
          }
          if (result !== "busy") return;
          if (standby) law(waited === MAX_WAIT_MS, "a player waits up to 4 s for a place");
          else law(toldFull.has(id) || waited === 0, "a player is told to retry at once");
        };
        await arrive(bursts, ({ asks, leavesAfterMs }, id) =>
          asking.run(id, () => ask(id, String(asks), leavesAfterMs)),
        );
        expect([...broken]).toEqual([]);

        vi.mocked(engine.searchWithTimeLimit).mockImplementation(async () => {
          await wait(10);
          return FOUND;
        });
        vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", "");
        const after = await finish(
          Promise.all(count(25).map((k) => outcome(answerSearch(db, search(`after ${k}`))))),
        );
        expect(after.map(({ result }) => result === "answered")).toEqual(
          count(25).map((k) => k < 24),
        );
      }),
      {
        ...runs(100),
        examples: [
          [longLine],
          ...[4, 5, 24, 25, 60].flatMap((players): [ReturnType<typeof together>][] => [
            [together(players)],
            [together(players, 100)],
          ]),
        ],
      },
    );
    // A pass takes under a second. Shrinking a failure can take 10.
  }, 30_000);
});

// What ends a read early. The first four say the connection was lost.
const LOST = ["57P01", "CONNECTION_CLOSED", "ECONNRESET", "EPIPE"];
const failure = fc
  .record({
    code: fc.oneof(
      { arbitrary: fc.constantFrom(...LOST), weight: 6 },
      { arbitrary: fc.constantFrom("42P01", "57P03", "econnreset", undefined), weight: 1 },
    ),
    wraps: fc.nat({ max: 3 }),
  })
  .map(({ code, wraps }) => ({
    lost: LOST.includes(code!),
    error: count(wraps).reduce<Error>(
      (cause) => new Error("Failed query", { cause }),
      Object.assign(new Error(`broken by ${code}`), code && { code }),
    ),
  }));

interface Attempt {
  startedAt: number;
  limitMs: number;
}

describe("a search whose Postgres connection drops", () => {
  const LIMIT_MS = 1_000;
  // Arrivals, departures and losses fall on different milliseconds, except where a loss is
  // meant to come exactly at the limit.
  const arrival = fc.integer({ min: 0, max: 50 }).map((n) => n * 10);
  const departure = fc.integer({ min: 0, max: 170 }).map((n) => n * 10 + 3);
  const loss = fc.record({
    failure,
    afterMs: fc.oneof(
      fc.constantFrom(0, LIMIT_MS),
      fc.integer({ min: 0, max: 120 }).map((n) => n * 10 + 7),
    ),
  });
  const plan = fc.record({
    players: fc.array(fc.record({ at: arrival, leavesAt: maybe(departure, 2) }), {
      minLength: 1,
      maxLength: 10,
    }),
    // A lone player finds a free place. A group waits for one until its last player has come.
    alone: fc.boolean(),
    readMs: fc.integer({ min: 0, max: 60 }).map((n) => n * 10 + 5),
    losses: fc.array(loss, { maxLength: 3 }),
  });

  it("is read once more, exactly when a player still connected has time left, and only until the last such player's limit (#1010, #1157)", async () => {
    const seen = { again: 0, nobodyLeft: 0 };
    await fc.assert(
      fc.asyncProperty(plan, async ({ players: all, alone, readMs, losses }) => {
        const db = openPool();
        const start = performance.now();
        const now = () => performance.now() - start;
        const players = alone ? [{ ...all[0]!, at: 0 }] : all;
        const opensAt = alone ? 0 : Math.max(...players.map(({ at }) => at)) + 1;
        const attempts: Attempt[] = [];
        vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(
          async (_db, { text }, limitMs, beforePostgres) => {
            if (text !== "shared") {
              expect(beforePostgres?.()).toBeUndefined();
              await wait(opensAt - now());
              return FOUND;
            }
            const next = losses[attempts.length];
            attempts.push({ startedAt: now(), limitMs });
            const endsAfter = next ? next.afterMs : readMs;
            if (next ? endsAfter > limitMs : endsAfter >= limitMs) {
              await wait(limitMs);
              return TOO_SLOW;
            }
            await wait(endsAfter);
            if (next) throw next.failure.error;
            return FOUND;
          },
        );
        const others = alone ? [] : count(4).map((k) => answerSearch(db, search(`other ${k}`)));
        const replies = players.map(async ({ at, leavesAt }) => {
          await wait(at);
          const visit = new AbortController();
          if (leavesAt !== undefined) {
            if (leavesAt <= now()) visit.abort();
            else setTimeout(() => visit.abort(), leavesAt - now());
          }
          const answer = answerSearch(db, search("shared", visit.signal), LIMIT_MS);
          const lossesHere = losses.map((loss) => loss.failure.error);
          const { result, at: endedAt } = await outcome(answer, lossesHere);
          return { result, endedAt: endedAt - start, deadline: at + LIMIT_MS };
        });
        const ended = await finish(Promise.all(replies));
        await finish(Promise.all(others));

        const connectedAt = (time: number) =>
          players
            .filter(({ leavesAt }) => leavesAt === undefined || leavesAt > time)
            .map(({ at }) => at + LIMIT_MS);
        const waited = alone ? [LIMIT_MS] : connectedAt(opensAt);
        if (waited.length === 0) {
          expect(attempts).toEqual([]);
          return;
        }
        // The reads that should run, and how the last of them ends.
        const expected: Attempt[] = [
          { startedAt: opensAt, limitMs: Math.max(...waited) - opensAt },
        ];
        let end: { at: number; result: Outcome };
        for (;;) {
          const k = expected.length - 1;
          const { startedAt, limitMs } = expected[k]!;
          const next = losses[k];
          if (!next) {
            const slow = readMs >= limitMs;
            const at = startedAt + Math.min(readMs, limitMs);
            end = { at, result: slow ? "too slow" : "answered" };
            break;
          }
          if (next.afterMs > limitMs) {
            end = { at: startedAt + limitMs, result: "too slow" };
            break;
          }
          const at = startedAt + next.afterMs;
          const until = Math.max(0, ...connectedAt(at));
          end = { at, result: "failed" };
          if (!next.failure.lost || k > 0) break;
          if (until <= at) {
            seen.nobodyLeft++;
            break;
          }
          seen.again++;
          expected.push({ startedAt: at, limitMs: until - at });
        }
        expect(attempts).toEqual(expected);
        for (const [k, { result, endedAt, deadline }] of ended.entries()) {
          // Nobody reads the reply to a player who left.
          if (players[k]!.leavesAt !== undefined) continue;
          if (deadline < end.at) {
            expect({ result, endedAt }).toEqual({ result: "too slow", endedAt: deadline });
          } else if (deadline > end.at) {
            expect(result).toBe(end.result);
            expect(endedAt).toBe(end.at);
          }
        }
      }),
      runs(200),
    );
    expect(Math.min(seen.again, seen.nobodyLeft)).toBeGreaterThan(0);
  });
});

const CARD = "4457ed35-7c10-48c8-9776-456485fdf070";
const page = { ok: true } as unknown as Awaited<ReturnType<typeof cardPage.readCardPage>>;
const askForCard = (db: Db, printing: boolean, signal?: AbortSignal) =>
  answerCard(
    db,
    new Request("http://127.0.0.1/", { signal }),
    printing ? { printingId: CARD } : { cardKey: CARD },
  );

describe("the line for card details", () => {
  const PLACES = 4;
  const MOST_WAITING = 44;
  const MAX_WAIT_MS = 750;
  const MAX_STALL_MS = 200;
  const player = fc.record({
    readMs: fc.oneof(
      fc.integer({ min: 0, max: 190 }),
      fc.constantFrom(199, 201),
      fc.integer({ min: 0, max: 240 }),
    ),
    leavesAfterMs: maybe(fc.integer({ min: 1, max: 900 }), 6),
    printing: fc.boolean(),
  });
  const bursts = fc.array(
    fc.record({
      at: fc.integer({ min: 0, max: 1_500 }),
      players: fc.oneof(
        fc.array(player, { minLength: 1, maxLength: 12 }),
        fc.array(player, { minLength: 44, maxLength: 60 }),
      ),
    }),
    { minLength: 1, maxLength: 4 },
  );
  const together = (players: number, readMs: number) => [
    {
      at: 0,
      players: count(players).map(() => ({ readMs, leavesAfterMs: undefined, printing: false })),
    },
  ];

  it("reads 4 cards at once, in the order players came, and says busy only to a full line, a player gone or waiting 750 ms, or when no read ends for 200 ms (#1002)", async () => {
    await fc.assert(
      fc.asyncProperty(bursts, async (plan) => {
        const db = openPool();
        const broken = new Set<string>();
        const law = (holds: boolean, what: string) => holds || broken.add(what);
        const asking = new AsyncLocalStorage<{ id: number; readMs: number }>();
        let running = 0;
        // Ids in the order they came. The line moves when it forms and when a read ends.
        const waiting: number[] = [];
        let movedAt = 0;
        const read = new Set<number>();

        vi.spyOn(cardPage, "readCardPage").mockImplementation(async () => {
          const { id, readMs } = asking.getStore()!;
          law(++running <= PLACES, "at most 4 reads run at once");
          if (waiting.includes(id)) law(waiting.shift() === id, "players take their turn in order");
          read.add(id);
          await wait(readMs);
          running--;
          movedAt = performance.now();
          return page;
        });

        const ask = async (
          { leavesAfterMs, printing }: (typeof plan)[number]["players"][number],
          id: number,
        ) => {
          const visit = new AbortController();
          if (leavesAfterMs !== undefined) setTimeout(() => visit.abort(), leavesAfterMs);
          const arrived = performance.now();
          const free = running < PLACES;
          const lineFull = waiting.length >= MOST_WAITING;
          law(!free || waiting.length === 0, "nobody waits beside a free place");
          if (!free && !lineFull) {
            if (waiting.length === 0) movedAt = arrived;
            waiting.push(id);
          }
          const { result, at: endedAt } = await outcome(askForCard(db, printing, visit.signal));
          const waited = endedAt - arrived;
          if (result === "answered") {
            law(read.has(id), "a card shown was read");
            law(!lineFull || free, "a full line takes nobody");
          } else {
            law(result === "busy" || result === "left", "a player is refused or has left");
            law(!read.has(id) && !free, "only the line refuses a player");
            const left = leavesAfterMs !== undefined && waited >= leavesAfterMs;
            law(result !== "left" || left, "only a player who left is logged as gone");
            const reason =
              lineFull && waited === 0
                ? "full"
                : waited === MAX_WAIT_MS
                  ? "waited"
                  : endedAt - movedAt === MAX_STALL_MS
                    ? "stalled"
                    : result === "left" && waited === leavesAfterMs
                      ? "gone"
                      : "none";
            law(reason !== "none", "a player is refused only for a reason");
            if (waiting.includes(id)) waiting.splice(waiting.indexOf(id), 1);
          }
        };
        await arrive(plan, (player, id) =>
          asking.run({ id, readMs: player.readMs }, () => ask(player, id)),
        );
        expect([...broken]).toEqual([]);
        expect({ running, waiting }).toEqual({ running: 0, waiting: [] });
      }),
      {
        ...runs(40),
        examples: [
          ...[4, 5, 48, 49].map((players): [ReturnType<typeof together>] => [
            together(players, 50),
          ]),
          [together(5, 199)],
          [together(5, 201)],
          [together(17, 187)],
        ],
      },
    );
  }, 60_000);
});

describe("card details whose Postgres connection drops", () => {
  const LIMIT_MS = 1_000;
  const plan = fc.record({
    printing: fc.boolean(),
    readMs: fc.integer({ min: 0, max: 900 }),
    losses: fc.array(
      fc.record({
        failure,
        // At the start of its transaction, or while the card is read.
        at: fc.constantFrom("begin", "read"),
        afterMs: fc.integer({ min: 0, max: 900 }),
      }),
      { maxLength: 3 },
    ),
    leavesAt: maybe(fc.integer({ min: 0, max: 900 }), 3),
  });

  it("are read once more in the time left, unless the player has gone (#1162)", async () => {
    await fc.assert(
      fc.asyncProperty(plan, async ({ printing, readMs, losses, leavesAt }) => {
        const start = performance.now();
        const now = () => performance.now() - start;
        let begun = 0;
        const lose = async ({ failure: { error }, afterMs }: (typeof losses)[number]) => {
          await wait(afterMs);
          throw error;
        };
        // Postgres stops a statement at the time limit it was given.
        const byTheLimit = async (work: Promise<unknown>) => {
          const stop = wait(LIMIT_MS - now()).then(() => {
            throw Object.assign(new Error("canceled"), { code: "57014" });
          });
          await Promise.race([work, stop]);
        };
        const db = {
          transaction: async (work: (tx: unknown) => Promise<unknown>) => {
            const loss = losses[begun++];
            if (loss?.at === "begin") await lose(loss);
            return work({ execute: async () => [] });
          },
        } as unknown as Db;
        vi.spyOn(cardPage, "readCardPage").mockImplementation(async () => {
          const loss = losses[begun - 1];
          await byTheLimit(loss ? lose(loss) : wait(readMs));
          return page;
        });
        const visit = new AbortController();
        if (leavesAt !== undefined) setTimeout(() => visit.abort(), leavesAt);
        const [first, second] = losses;
        const again =
          first !== undefined &&
          first.failure.lost &&
          first.afterMs < LIMIT_MS &&
          !(leavesAt !== undefined && leavesAt <= first.afterMs);
        const failing = again ? second : first;
        const endsAt = (again ? first.afterMs : 0) + (failing ? failing.afterMs : readMs);
        const { result, at } = await finish(
          outcome(askForCard(db, printing, visit.signal), failing && [failing.failure.error]),
        );
        expect(begun).toBe(again ? 2 : 1);
        // A tie between a loss and the limit can go either way.
        if (endsAt === LIMIT_MS) return;
        const inTime = endsAt < LIMIT_MS;
        expect(result).toBe(!inTime ? "too slow" : failing ? "failed" : "answered");
        expect(at - start).toBe(Math.min(endsAt, LIMIT_MS));
        expect(now()).toBe(Math.min(endsAt, LIMIT_MS));
      }),
      runs(300),
    );
  });
});
