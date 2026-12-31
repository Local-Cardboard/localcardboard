import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isTimedOut, readsBefore, readSnapshot, rows, writeBefore, type Db } from "@/db/query";
import { search, type SearchResult } from "@/db/search/engine";
import { hasRealPostgres, resetScryfall, resetTags } from "../db";
import { rolledBack } from "./shops-stock-helpers";
import {
  copyOf,
  emptyCatalogue,
  fill,
  madePrinting,
  pictureIdOf,
  printingIdOf,
} from "./sql-results-catalogue";
import { databaseRuns } from "./sql-results-model";

const here = emptyCatalogue();

const SETTINGS = ["statement_timeout", "jit", "pg_trgm.word_similarity_threshold"];
const settingsOf = async (tx: Db) => {
  const columns = SETTINGS.map((name, n) => sql`current_setting(${name}) AS ${sql.raw(`s${n}`)}`);
  const [row] = await rows<Record<string, string>>(tx, sql`SELECT ${sql.join(columns, sql`, `)}`);
  return Object.values(row!);
};

describe("a timed read or write in a caller's transaction", () => {
  const LIMIT_MS = 5_000;
  const CALLER_MS: Record<string, number> = {
    "0": Infinity,
    "3s": 3_000,
    "9s": 9_000,
    "1min": 60_000,
  };
  const step = fc.record({
    kind: fc.constantFrom("read", "read", "write", "snapshot"),
    maxMs: fc.constantFrom(undefined, undefined, 1_000),
    setting: fc.constantFrom(undefined, "0", "0.3", "0.9"),
    ends: fc.constantFrom("well", "well", "in a bad statement", "thrown", "expired"),
    nested: fc.boolean(),
  });
  type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;

  it("leaves the caller's settings as they were, runs under the stricter timeout, and keeps what a write stored (#489)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...Object.keys(CALLER_MS)),
        fc.constantFrom("on", "off"),
        fc.constantFrom("0.3", "0.6", "0.8", "1"),
        fc.array(step, { minLength: 1, maxLength: 6 }),
        async (timeout, jit, threshold, steps) => {
          await rolledBack(here.database.db, async (tx) => {
            await tx.execute(sql`CREATE TEMPORARY TABLE written (n int) ON COMMIT DROP`);
            await tx.execute(sql`SELECT set_config('statement_timeout', ${timeout}, true),
              set_config('jit', ${jit}, true),
              set_config('pg_trgm.word_similarity_threshold', ${threshold}, true)`);
            const caller = await settingsOf(tx);
            const stored: number[] = [];

            const within = (each: Step, n: number) => async (inner: Db) => {
              const [row] = await rows<{ ms: number; threshold: string }>(
                inner,
                sql`SELECT (extract(epoch FROM current_setting('statement_timeout')::interval) * 1000)::int
                    AS ms, current_setting('pg_trgm.word_similarity_threshold') AS threshold`,
              );
              const limit = each.kind === "read" ? (each.maxMs ?? LIMIT_MS) : LIMIT_MS;
              expect(row!.ms).toBeGreaterThan(0);
              expect(row!.ms).toBeLessThanOrEqual(Math.min(limit, CALLER_MS[timeout]!));
              const own = each.kind === "read" ? each.setting : undefined;
              expect(row!.threshold).toBe(own ?? threshold);
              if (each.kind === "write") {
                await inner.execute(sql`INSERT INTO written VALUES (${n})`);
              }
              if (each.nested) await readsBefore(inner, performance.now() + 500)(settingsOf);
              if (each.ends === "in a bad statement") await inner.execute(sql`SELECT 1 / 0`);
              if (each.ends === "thrown") throw new Error("thrown");
            };
            for (const [n, each] of steps.entries()) {
              const deadline = performance.now() + (each.ends === "expired" ? 0 : LIMIT_MS);
              const { maxMs, setting: value } = each;
              const setting = value && { name: "pg_trgm.word_similarity_threshold", value };
              const work = within(each, n);
              const running = {
                read: () => readsBefore(tx, deadline)(work, { maxMs, ...(setting && { setting }) }),
                write: () => writeBefore(tx, deadline, work),
                snapshot: () =>
                  readSnapshot(tx, deadline, async (read) => {
                    await read(work);
                    await read(work, { recoverable: true });
                  }),
              }[each.kind as "read" | "write" | "snapshot"]();
              const error: unknown = await running.then(
                () => undefined,
                (thrown: unknown) => thrown,
              );
              if (error instanceof Error && error.name === "AssertionError") throw error;
              expect(error === undefined, `step ${n}`).toBe(each.ends === "well");
              expect(isTimedOut(error), `step ${n}`).toBe(each.ends === "expired");
              if (each.kind === "write" && each.ends === "well") stored.push(n);
              expect(await settingsOf(tx), `after step ${n}`).toEqual(caller);
            }
            const kept = await rows<{ n: number }>(tx, sql`SELECT n FROM written ORDER BY n`);
            expect(kept.map(({ n }) => n)).toEqual(stored);
          });
        },
      ),
      databaseRuns(40),
    );
  });
});

// A second session is needed, which PGlite hasn't got.
describe.skipIf(!hasRealPostgres)("a search while an import commits", () => {
  const TAG = "7a900000-0000-4000-8000-000000000001";
  const LATE = [printingIdOf(2), printingIdOf(3)];

  beforeAll(async () => {
    const printings = [1, 2, 3].map((n) =>
      madePrinting(printingIdOf(n), n, { illustration_id: pictureIdOf(n) }),
    );
    await fill(here.database.db, { printings, stock: [copyOf(LATE[0]!, "test-midtown")] });
  });
  afterAll(async () => {
    await resetTags(here.database);
    await resetScryfall(here.database);
  });

  // Everything a search checks before it looks for cards, there or not there. Each state
  // holds what the terms below name, or none of it.
  const change = (there: boolean) => async (tx: Db) => {
    const late = sql`${sql.param(LATE)}::text[]::uuid[]`;
    await tx.execute(sql`UPDATE shop SET listed = ${there} WHERE slug = 'test-midtown'`);
    await tx.execute(sql`DELETE FROM card_keyword`);
    await tx.execute(sql`DELETE FROM tag WHERE id = ${TAG}`);
    if (!there) return;
    await tx.execute(sql`INSERT INTO card_keyword (keyword) VALUES ('Latecoming')`);
    await tx.execute(sql`INSERT INTO tag (id, kind, slug, label, aliases, parent_ids, child_ids)
      VALUES (${TAG}, 'art', 'late', 'late', '{}', '{}', '{}')`);
    await tx.execute(sql`INSERT INTO tagging (tag_id, illustration_id)
      SELECT ${TAG}, illustration_ids[1] FROM card_printing WHERE scryfall_id = ANY(${late})`);
  };

  // The database, with `commit` run by another session before its nth statement.
  function interrupted(db: Db, before: number, commit: () => Promise<void>) {
    const seen = { statements: 0 };
    const wrap = (target: Db): Db =>
      new Proxy(target, {
        get(from, key) {
          const value: unknown = Reflect.get(from, key, from);
          if (key === "execute") {
            return async (statement: never) => {
              if (seen.statements++ === before) await commit();
              return from.execute(statement);
            };
          }
          if (key === "transaction") {
            return (work: (tx: Db) => Promise<unknown>, config?: never) =>
              from.transaction((tx) => work(wrap(tx as unknown as Db)), config);
          }
          return typeof value === "function" ? value.bind(from) : value;
        },
      });
    return { db: wrap(db), seen };
  }

  it("answers as wholly before it or wholly after it, whichever statement it lands on (#1154)", async () => {
    const terms = ['shop:"Test Midtown Cards"', "art:late", "game:paper", "-art:late"];
    const seen = { between: 0 };
    await here.database.db.withSession(async (other) => {
      const commit = (there: boolean) => other.transaction((tx) => change(there)(tx as Db));
      await fc.assert(
        fc.asyncProperty(
          fc.uniqueArray(fc.constantFrom(...terms), { minLength: 1, maxLength: 3 }),
          fc.constantFrom(" ", " or "),
          fc.boolean(),
          async (words, join, there) => {
            const { db } = here.database;
            const text = `(${words.join(join)}) include:unstocked`;
            const answer = (from: Db): Promise<SearchResult> => search(from, { text });
            await commit(!there);
            const counted = interrupted(db, -1, async () => {});
            const before = await answer(counted.db);
            await commit(there);
            const after = await answer(db);
            for (let at = 0; at < counted.seen.statements; at++) {
              await commit(!there);
              const { db: watched, seen: during } = interrupted(db, at, () => commit(there));
              const reply = await answer(watched);
              if (during.statements > at) seen.between++;
              const whole = [before, after].some((each) => {
                return JSON.stringify(each) === JSON.stringify(reply);
              });
              expect(whole ? "whole" : reply, `${text} at statement ${at}`).toBe("whole");
            }
          },
        ),
        databaseRuns(12),
      );
    });
    expect(seen.between).toBeGreaterThan(0);
  });
});
