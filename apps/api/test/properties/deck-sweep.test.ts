import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/query";
import {
  resetSubmissionSweep,
  submissionAttempt,
  type SubmissionAttempt,
} from "@/lib/deck/submission-claims";
import { openTestDatabase, type TestDatabase } from "../db";
import {
  now,
  query,
  runClock,
  settled,
  sleep,
  statementsOf,
  stopClock,
  TIME_TO_SHRINK,
} from "./deck-clock";
import { runs } from "./runs";

const MINUTE = 60_000;
const SWEEP_EVERY = 10 * MINUTE;
const BATCH = 1_000;
const ids = Array.from({ length: 3 }, (_, n) => `00000000-0000-4000-8000-00000000000${n}`);

type Run = Parameters<Db["transaction"]>[0];
const isClaim = (change: { text: string }) => change.text.startsWith("INSERT");

let database: TestDatabase;
let logged: string[];

beforeAll(async () => {
  database = await openTestDatabase();
  // Autovacuum could measure the table just after a sweep emptied it, and the sweep then stops a
  // row early. The test of that is in counterexamples/pr1167-submissions.test.ts.
  await database.rows(sql`TRUNCATE deck_submission`);
  await database.rows(sql`ALTER TABLE deck_submission SET (autovacuum_enabled = false)`);
});
beforeEach(() => {
  stopClock();
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...line) => void logged.push(line.join(" ")));
});
afterEach(async () => {
  resetSubmissionSweep();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await database.rows(sql`TRUNCATE deck_submission`);
});
afterAll(async () => {
  await database.rows(sql`ALTER TABLE deck_submission RESET (autovacuum_enabled)`);
  await database.close();
});

describe("the sweep of deck submission IDs a day old", () => {
  type Step =
    | { does: "claim"; id: number; recovery: boolean; ends: "saved" | "fails" | "lost" }
    | { does: "give back"; id: number }
    | { does: "wait"; minutes: number }
    | { does: "wait a day" }
    | { does: "elsewhere"; rows: number };

  it(
    "comes within 10 minutes for every ID this process recorded, sure of it or not",
    async () => {
      const step: fc.Arbitrary<Step> = fc.oneof(
        {
          weight: 5,
          arbitrary: fc.record({
            does: fc.constant("claim" as const),
            id: fc.nat(2),
            recovery: fc.boolean(),
            ends: fc.constantFrom("saved" as const, "fails" as const, "lost" as const),
          }),
        },
        {
          weight: 2,
          arbitrary: fc.record({ does: fc.constant("give back" as const), id: fc.nat(2) }),
        },
        {
          weight: 3,
          arbitrary: fc.record({
            does: fc.constant("wait" as const),
            minutes: fc.constantFrom(1, 9, 10, 25),
          }),
        },
        { weight: 1, arbitrary: fc.constant({ does: "wait a day" as const }) },
        {
          weight: 1,
          arbitrary: fc.record({
            does: fc.constant("elsewhere" as const),
            rows: fc.constantFrom(1, BATCH - 1, BATCH, BATCH + 1),
          }),
        },
      );
      await fc.assert(
        fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 10 }), async (steps) => {
          resetSubmissionSweep();
          await query(database.rows(sql`DELETE FROM deck_submission`));
          let shown = now();
          const letPass = (ms: number) =>
            query(
              database.rows(
                sql`UPDATE deck_submission SET claimed_at = claimed_at - ${ms}::float8 * interval '1 ms'`,
              ),
            );
          // Postgres's clock moves with this one.
          const keepTime = async () => {
            const passed = now() - shown;
            shown = now();
            if (passed > 0) await letPass(passed);
          };
          const young = async () =>
            (
              await query(
                database.rows<{ id: string }>(
                  sql`SELECT id FROM deck_submission WHERE claimed_at > now() - interval '24 hours' ORDER BY id`,
                ),
              )
            ).length;
          let youngLost = 0;
          let ends: "saved" | "fails" | "lost" = "saved";
          const db = {
            // Claims and sweeps share one connection, as they do in production.
            $client: { options: { max: 1 } },
            async transaction(run: Run) {
              await keepTime();
              const [, change] = await statementsOf(run);
              if (!isClaim(change!)) {
                const before = await young();
                const result = await query(database.db.transaction(run));
                if (change!.text.startsWith("WITH")) youngLost += before - (await young());
                return result;
              }
              if (ends === "fails") throw new Error("closed");
              const result = await query(database.db.transaction(run));
              if (ends === "lost") throw new Error("closed");
              return result;
            },
          } as unknown as Db;

          const attempts = new Map<number, SubmissionAttempt>();
          for (const step of steps) {
            if (step.does === "claim") {
              ends = step.ends;
              const attempt = submissionAttempt(() => db, ids[step.id]!, step);
              void attempt.claim();
              attempts.set(step.id, attempt);
            }
            if (step.does === "give back") void attempts.get(step.id)?.release();
            if (step.does === "wait a day") await letPass(24 * 60 * MINUTE);
            if (step.does === "elsewhere") {
              await query(
                database.rows(
                  sql`INSERT INTO deck_submission (id) SELECT gen_random_uuid() FROM generate_series(1, ${step.rows})`,
                ),
              );
            }
            await settled();
            await runClock(now() + (step.does === "wait" ? step.minutes * MINUTE : 2_000));
          }

          expect(youngLost).toBe(0);

          // Every ID is a day old now, and one more sweep's time passes.
          await letPass(24 * 60 * MINUTE);
          await runClock(now() + SWEEP_EVERY);
          const own = sql.join(
            ids.map((id) => sql`${id}::uuid`),
            sql`, `,
          );
          expect(
            await query(database.rows(sql`SELECT id FROM deck_submission WHERE id IN (${own})`)),
          ).toEqual([]);
          // With no ID left to sweep, no timer stays behind.
          await runClock(now() + SWEEP_EVERY);
          expect(vi.getTimerCount()).toBe(0);
        }),
        {
          ...runs(12),
          examples: [[[{ does: "claim", id: 0, recovery: false, ends: "lost" }]]],
        },
      );
    },
    TIME_TO_SHRINK,
  );

  it(
    "logs each failure once, with Postgres's code and no ID, and comes again",
    async () => {
      const thrown = fc.record({
        // What each error in the chain of causes carries, from the outermost.
        codes: fc.array(fc.constantFrom("42501", "42P01", "CONNECTION_CLOSED", 7, undefined), {
          minLength: 1,
          maxLength: 4,
        }),
        isError: fc.constantFrom(true, true, true, false),
      });
      const sweep = fc.record({
        // Full batches deleted before the last one.
        full: fc.nat(2),
        // Which of its transactions fails: a batch, or the look for IDs left.
        failsAt: fc.option(fc.nat(3), { nil: undefined, freq: 2 }),
        left: fc.constantFrom(true, true, false),
        thrown,
      });
      await fc.assert(
        fc.asyncProperty(fc.array(sweep, { minLength: 1, maxLength: 6 }), async (sweeps) => {
          resetSubmissionSweep();
          logged.length = 0;
          const quoted = `duplicate key (id)=(${ids[0]})`;
          const errorOf = ({ codes, isError }: (typeof sweeps)[number]["thrown"]) => {
            if (!isError) return { code: "42501", message: quoted };
            return codes.reduceRight<Error | undefined>(
              (cause, code) => Object.assign(new Error(quoted, { cause }), { code }),
              undefined,
            );
          };
          let current: (typeof sweeps)[number] | undefined;
          let transactions = 0;
          const db = {
            async transaction(run: Run) {
              const [, change] = await statementsOf(run);
              await sleep(1);
              if (isClaim(change!)) return [{}];
              const place = transactions++;
              const { full, failsAt, left, thrown } = current!;
              if (place === failsAt) throw errorOf(thrown);
              if (change!.text.startsWith("WITH")) return place < full ? BATCH : 3;
              return left ? [{}] : [];
            },
          } as unknown as Db;
          void submissionAttempt(() => db, ids[0]!, { recovery: false }).claim();
          await runClock(now() + 100);
          expect(logged).toEqual([]);

          for (const sweep of sweeps) {
            current = sweep;
            transactions = 0;
            logged.length = 0;
            await runClock(now() + SWEEP_EVERY);
            const { full, failsAt, left, thrown } = sweep;
            const fails = failsAt !== undefined && failsAt <= full + 1;
            const code = thrown.isError
              ? thrown.codes.find((code) => typeof code === "string")
              : undefined;
            expect(logged).toEqual(
              fails ? [`Expired deck submissions can't be deleted (${code ?? "failed"})`] : [],
            );
            expect(transactions).toBe(fails ? failsAt + 1 : full + 2);
            expect(vi.getTimerCount()).toBe(fails || left ? 1 : 0);
            if (!fails && !left) break;
          }
        }),
        {
          ...runs(100),
          examples: [
            [
              [
                {
                  full: 0,
                  failsAt: 0,
                  left: true,
                  thrown: { codes: [undefined, "42501"], isError: true },
                },
                { full: 0, failsAt: undefined, left: false, thrown: { codes: [7], isError: true } },
              ],
            ],
          ],
        },
      );
    },
    TIME_TO_SHRINK,
  );
});
