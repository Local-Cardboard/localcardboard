import { sql, type SQL } from "drizzle-orm";
import { PgDialect, type PgTransactionConfig } from "drizzle-orm/pg-core";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DeadlineExceeded, readsBefore, type Db } from "@/db/query";
import { searchWithTimeLimit } from "@/db/search/engine";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import { importSnapshot, suggestCardLines, suggestSetLines } from "../search-fixtures";
import { runs } from "./runs";

// The lookup for a "did you mean" has a second of its own, inside the search's five. It once
// had that second on top, so an answer could take six (#489). Nothing here waits: each
// statement moves a clock on by the time it is given.

const LOOKUP_LIMIT_MS = 1_000;

const dialect = new PgDialect();

let now = 0;

beforeEach(() => {
  vi.stubEnv("LCB_SEARCH_SOCKET", "");
  vi.spyOn(performance, "now").mockImplementation(() => now);
  // The wait for a connection ends by a timer, which would go by the real clock.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

// The statement timeout a statement sets, or undefined when it sets none.
function timeoutSet({ sql, params }: { sql: string; params: unknown[] }): number | undefined {
  return sql.includes("set_config('statement_timeout'") ? Number(params[0]) : undefined;
}

describe("a read with a limit of its own", () => {
  // In quarters of a millisecond, which add up exactly. Often next to nothing, or next to the
  // other limit.
  const span = fc
    .oneof(
      fc.integer({ min: 0, max: 12 }),
      fc.integer({ min: 3_992, max: 4_008 }),
      fc.integer({ min: 0, max: 8_000 }),
    )
    .map((quarters) => quarters / 4);

  it("stops at that limit or the caller's, whichever is sooner", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(span, fc.constant(-1)),
        fc.array(fc.record({ limit: fc.option(span), takes: span }), {
          minLength: 1,
          maxLength: 3,
        }),
        async (left, reads) => {
          now = 5_000;
          const deadline = now + left;
          const timeouts: (number | undefined)[] = [];
          const tx = {
            execute: async (query: SQL) =>
              void timeouts.push(timeoutSet(dialect.sqlToQuery(query))),
          };
          const db = { transaction: (work: (db: typeof tx) => Promise<unknown>) => work(tx) };
          const read = readsBefore(db as unknown as Db, deadline);
          for (const { limit, takes } of reads) {
            const allowed = Math.min(deadline - now, limit ?? Infinity);
            const until = now + allowed;
            timeouts.length = 0;
            const answer = await read(
              async () => {
                now += takes;
                return "read";
              },
              { maxMs: limit ?? undefined },
            ).catch((error: unknown) => error);
            // Postgres reads a timeout of 0 as none.
            expect(timeouts).toEqual(allowed < 1 ? [] : [Math.floor(allowed)]);
            if (allowed < 1 || now >= until) expect(answer).toBeInstanceOf(DeadlineExceeded);
            else expect(answer).toBe("read");
          }
        },
      ),
      runs(1_000),
    );
  });
});

describe("a search that finds nothing", () => {
  let database: TestDatabase | undefined;

  beforeAll(async () => {
    database = await openTestDatabase();
    await resetShops(database);
    await resetScryfall(database);
    const printings = suggestCardLines.filter((line) =>
      ["Lightning Bolt", "Sol Ring", "Brainstorm"].includes(JSON.parse(line).name),
    );
    await importSnapshot(database, { sets: suggestSetLines, printings });
  });

  afterAll(async () => {
    await database?.close();
  });

  // The test database, on which reading the cards and then the lookup take the time given.
  // One past its statement timeout is cancelled there, as Postgres would.
  function slowed(searchMs: number, lookupMs: number) {
    const lookups: number[] = [];
    let timeout = Infinity;
    const spend = (ms: number) => {
      now += Math.min(ms, timeout);
      if (ms > timeout) throw Object.assign(new Error("cancelled"), { code: "57014" });
    };
    const wrap = (real: Db): Db =>
      new Proxy(real, {
        get(on, key, receiver) {
          if (key === "transaction") {
            return (work: (tx: Db) => Promise<unknown>, config?: PgTransactionConfig) =>
              on.transaction((tx) => work(wrap(tx)), config);
          }
          if (key === "execute") {
            return async (query: SQL) => {
              const statement = dialect.sqlToQuery(query);
              const set = timeoutSet(statement);
              if (set !== undefined) {
                timeout = set;
                const result = await on.execute(query);
                // The clock here isn't Postgres's, so a busy machine mustn't cancel a statement.
                await on.execute(sql`SET LOCAL statement_timeout = 0`);
                return result;
              }
              if (statement.sql.includes("similarity(")) {
                lookups.push(timeout);
                spend(lookupMs);
              } else if (statement.sql.includes("coverage.counted_shops")) {
                spend(searchMs);
              }
              return on.execute(query);
            };
          }
          return Reflect.get(on, key, receiver);
        },
      });
    return { db: wrap(database!.db), lookups };
  }

  it("loses only its suggestion when the lookup runs out of time, within the search's limit", async () => {
    const text = fc
      .record({
        name: fc.constantFrom("lightnig bolt", "sol rign", "brainstorn"),
        others: fc.subarray(["foo:bar", "kw:nonsense", "t:instant", "order:nonsense", "usd>=0"]),
      })
      .map(({ name, others }) => [name, ...others].join(" "));
    const ms = fc.oneof(
      fc.integer({ min: LOOKUP_LIMIT_MS - 2, max: LOOKUP_LIMIT_MS + 2 }),
      fc.integer({ min: 100, max: 4_000 }),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          text,
          searchMs: fc.integer({ min: 1, max: 4_500 }),
          left: fc.oneof({ weight: 1, arbitrary: fc.constant(0.5) }, { weight: 5, arbitrary: ms }),
          lookup: fc.oneof(
            fc.record({ past: fc.constantFrom(-1, 0, 1) }),
            fc.record({ takes: fc.oneof(fc.constant(0), ms) }),
          ),
        }),
        async ({ text, searchMs, left, lookup }) => {
          const instant = await searchWithTimeLimit(database!.db, { text }, 5_000);
          expect(instant).toMatchObject({ ok: true, total: 0, didYouMean: {} });

          const allowed = Math.min(left, LOOKUP_LIMIT_MS);
          const lookupMs = "past" in lookup ? Math.floor(allowed) + lookup.past : lookup.takes;
          const { db, lookups } = slowed(searchMs, lookupMs);
          const start = now;
          const answer = await searchWithTimeLimit(db, { text }, searchMs + left);
          const inTime = lookupMs < allowed && allowed >= 1;
          expect(answer).toEqual(inTime ? instant : { ...instant, didYouMean: undefined });
          expect(lookups).toEqual(allowed < 1 ? [] : [allowed]);
          expect(now - start).toBeLessThanOrEqual(searchMs + left);
        },
      ),
      {
        ...runs(40),
        examples: [
          [{ text: "kw:haste lightnig bolt", searchMs: 4_500, left: 500, lookup: { takes: 900 } }],
        ],
      },
    );
  }, 60_000);
});
