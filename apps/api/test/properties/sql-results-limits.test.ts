import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isTimedOut, readsBefore, type Db } from "@/db/query";
import { searchWithTimeLimit } from "@/db/search/engine";
import { runs } from "./runs";

// A database whose statements take as long as they are told to, on a clock of its own, and
// which stops one past its statement_timeout as Postgres does.

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const canceled = () => Object.assign(new Error("canceling statement"), { code: "57014" });

const dialect = new PgDialect();
const SETS_TIMEOUT = "set_config('statement_timeout', LEAST($1::int";

interface Session {
  timeout: number;
}
async function statementOf(session: Session, ms: number): Promise<void> {
  const limit = session.timeout || Infinity;
  await wait(Math.min(ms, limit));
  if (ms > limit) throw canceled();
}

// Runs the work with the clock moving on by itself, then gives how long it took.
async function timed<T>(work: () => Promise<T>): Promise<{ value: T; took: number }> {
  const start = performance.now();
  let took = 0;
  const running = work().then((value) => {
    took = performance.now() - start;
    return value;
  });
  await vi.runAllTimersAsync();
  return { value: await running, took };
}

describe("a search's time limit", () => {
  // A term with the reads it makes before the cards.
  const TERMS = ["kw:flying", "kw:haste", "art:squirrel", 'shop:"No Such Shop"', "o:/x+/", "bolt"];

  interface Read {
    ofShop: boolean;
    doneAt: number;
  }
  // Answers every read, each after its own delay, and lists them.
  function slowDatabase(delays: number[]) {
    const reads: Read[] = [];
    const execute = (session: Session) => async (statement: SQL) => {
      const { sql: text, params } = dialect.sqlToQuery(statement);
      if (text.includes(SETS_TIMEOUT)) {
        session.timeout = Number(params[0]);
        return [];
      }
      const read = { ofShop: params.includes("no such shop"), doneAt: Infinity };
      reads.push(read);
      await statementOf(session, delays[reads.length - 1] ?? 0);
      read.doneAt = performance.now();
      if (text.includes("AS known")) return [{ known: true }];
      if (!text.includes("left_out")) return [];
      const counts = { counted_shops: 1, shops_with_arrivals: 1, total: "1", left_out: "0" };
      return [{ ...counts, display: null, in_stock: false, shops: "[]" }];
    };
    const transaction = async <T>(work: (tx: Db) => Promise<T>): Promise<T> => {
      const session = { timeout: 0 };
      const tx = {
        execute: execute(session),
        transaction: (inner: (tx: Db) => Promise<unknown>) => inner(tx as unknown as Db),
      };
      return work(tx as unknown as Db);
    };
    return { db: { transaction, execute: execute({ timeout: 0 }) } as unknown as Db, reads };
  }

  it("covers all its reads together: past it the search is refused there and then, with the warnings it had (#489)", async () => {
    const seen = { refused: 0, answered: 0 };
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.constantFrom(...TERMS), { minLength: 1, maxLength: 5 }),
        fc.constantFrom(0, 1, 100, 5_000),
        // Each read's share of the limit. Just under half of it, twice, is under the limit
        // for each read and past it with a third.
        fc.array(fc.constantFrom(0, 0, 0.1, 0.3, 0.49, 0.99, 1.01, 1.5), {
          minLength: 7,
          maxLength: 7,
        }),
        async (terms, limitMs, shares) => {
          const request = { text: terms.join(" "), hiddenTags: [] };
          const run = async (delays: number[], limit: number) => {
            const { db, reads } = slowDatabase(delays);
            const until = performance.now() + limit;
            const answer = await timed(() => searchWithTimeLimit(db, request, limit));
            const shopRead = reads.some(({ ofShop, doneAt }) => ofShop && doneAt < until);
            return { reads, shopRead, ...answer };
          };
          const whole = await run([], 5_000);
          expect(whole.value.ok).toBe(true);
          const delays = whole.reads.map((_, n) => Math.floor((shares[n] ?? 0) * limitMs));
          const total = delays.reduce((sum, delay) => sum + delay, 0);
          const limited = await run(delays, limitMs);

          expect(limited.took).toBeLessThanOrEqual(limitMs);
          if (total < limitMs) {
            seen.answered++;
            expect(limited.value).toEqual(whole.value);
          } else {
            seen.refused++;
            expect(limited.value).toMatchObject({ ok: false, refusal: "timed-out" });
            expect(limited.value.warnings).toEqual(limited.shopRead ? whole.value.warnings : []);
          }
        },
      ),
      runs(150),
    );
    expect(seen.refused).toBeGreaterThan(0);
    expect(seen.answered).toBeGreaterThan(0);
  });
});

describe("reads that share a pool's connections", () => {
  const spec = fc.record({
    // How long after the read before it.
    after: fc.constantFrom(0, 0, 1, 5, 20),
    limit: fc.constantFrom(0, 1, 5, 10, 20, 60),
    hold: fc.constantFrom(0, 1, 5, 10, 30, 100),
    ends: fc.constantFrom("value", "value", "error", "no connection"),
  });

  it("each settle by their deadline: the oldest in time gets the next free connection, and one that waited too long never opens a transaction (#489)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 4 }),
        fc.array(spec, { minLength: 1, maxLength: 12 }),
        async (size, specs) => {
          const opened: number[] = [];
          const open = { now: 0, most: 0 };
          const db = {
            $client: { options: { max: size } },
            async transaction<T>(work: (tx: Db) => Promise<T>): Promise<T> {
              const session = { timeout: 0 };
              open.most = Math.max(open.most, ++open.now);
              const execute = async (statement: SQL) => {
                session.timeout = Number(dialect.sqlToQuery(statement).params[0]);
                return [];
              };
              try {
                return await work({ execute, session } as unknown as Db);
              } finally {
                open.now--;
              }
            },
          };
          const start = performance.now();
          let at = 0;
          const arrivals = specs.map(({ after }) => (at += after));

          const settled = await timed(() =>
            Promise.all(
              specs.map(async ({ limit, hold, ends }, n) => {
                await wait(arrivals[n]!);
                const read = readsBefore(db as unknown as Db, performance.now() + limit);
                const outcome = await read(async (tx) => {
                  opened.push(n);
                  const { session } = tx as unknown as { session: Session };
                  if (ends === "no connection") throw new Error(ends);
                  await statementOf(session, hold);
                  if (ends === "error") throw new Error(ends);
                  return n;
                }).then(
                  () => "value",
                  (error: unknown) => (isTimedOut(error) ? "timed out" : (error as Error).message),
                );
                return { outcome, at: performance.now() - start };
              }),
            ),
          );

          // The same by hand: each in the order they came takes the connection that is
          // free first, unless its deadline passes before.
          const free = Array.from({ length: size }, () => 0);
          const started: number[] = [];
          const expected = specs.map(({ limit, hold, ends }, n) => {
            const deadline = arrivals[n]! + limit;
            const connection = free.indexOf(Math.min(...free));
            const begins = Math.max(arrivals[n]!, free[connection]!);
            if (begins >= deadline) return { outcome: "timed out", at: deadline };
            started.push(n);
            const lasts = ends === "no connection" ? 0 : hold;
            const until = Math.min(begins + lasts, deadline);
            free[connection] = until;
            const late = ends === "value" ? begins + lasts >= deadline : begins + lasts > deadline;
            const outcome = late ? "timed out" : ends;
            return { outcome, at: until };
          });
          expect(settled.value).toEqual(expected);
          expect(opened).toEqual(started);
          expect(open.most).toBeLessThanOrEqual(size);
          expect(open.now).toBe(0);
        },
      ),
      runs(300),
    );
  });
});
