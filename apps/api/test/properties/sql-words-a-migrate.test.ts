import { execFile } from "node:child_process";
import fc from "fast-check";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { rows } from "@/db/query";
import { hasRealPostgres, openTestDatabase, resetScryfall, type TestDatabase } from "../db";
import { loadPrintings } from "../search-fixtures";
import { runs } from "./runs";
import { madeUp } from "./sql-words-a-cards";

// db:migrate run for real after a migration that writes every printing again, beside other
// sessions' transactions. It must leave card_printing with all-visible pages, which
// index-only scans need, or say what stopped it.

const SECONDS = 1_000;

let database: TestDatabase;

const connect = () => postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
type Session = ReturnType<typeof connect>;

async function withSessions<T>(
  count: number,
  work: (...sessions: Session[]) => Promise<T>,
): Promise<T> {
  const sessions = Array.from({ length: count }, connect);
  try {
    return await work(...sessions);
  } finally {
    await Promise.all(sessions.map((session) => session.end()));
  }
}

function migrate(...args: string[]): Promise<{ exit: unknown; said: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", "tsx", "src/db/migrate.ts", ...args],
      { timeout: 20 * SECONDS },
      (error, _stdout, stderr) => resolve({ exit: error ? error.code : 0, said: stderr }),
    );
  });
}

// Writes every printing again, as a migration that adds a stored column does. Gives the ID of
// the transaction that did.
async function rewritePrintings(): Promise<number> {
  await database.rows(sql`ALTER TABLE card_printing DROP COLUMN IF EXISTS test_rewritten`);
  return database.db.transaction(async (tx) => {
    await tx.execute(sql`ALTER TABLE card_printing ADD COLUMN test_rewritten text
      GENERATED ALWAYS AS (lower(data->>'name')) STORED`);
    const [rewrite] = await rows<{ id: number }>(tx, sql`SELECT ${CURRENT_ID}::float8 AS id`);
    return rewrite!.id;
  });
}

// As a row's xmin gives it, without the count of times the IDs started over.
const CURRENT_ID = sql.raw("(pg_current_xact_id()::text::bigint % (2^32)::bigint)");

const storedData = () =>
  database.rows(sql`SELECT data, updated_at FROM card_printing ORDER BY scryfall_id`);
const writers = () =>
  database.rows(sql`SELECT DISTINCT xmin::text::float8 AS id FROM card_printing`);

async function allVisiblePages(): Promise<number> {
  const [printings] = await database.rows<{ pages: number }>(sql`
    SELECT relallvisible AS pages FROM pg_class WHERE oid = 'public.card_printing'::regclass`);
  return printings!.pages;
}

const loadSome = async (count: number) => {
  await resetScryfall(database);
  await loadPrintings(
    database,
    Array.from({ length: count }, (_, n) => JSON.stringify(madeUp(n, {}))),
  );
};

describe.skipIf(!hasRealPostgres)("db:migrate after every printing is written again", () => {
  beforeAll(async () => {
    database = await openTestDatabase();
    await database.rows(sql`ALTER TABLE card_printing SET (autovacuum_enabled = false)`);
  });

  afterAll(async () => {
    try {
      await database.rows(sql`ALTER TABLE card_printing DROP COLUMN IF EXISTS test_rewritten`);
      await database.rows(sql`ALTER TABLE card_printing RESET (autovacuum_enabled)`);
      await resetScryfall(database);
    } finally {
      await database.close();
    }
  });

  // Postgres knows whether a commit is on disk only for 32 transactions together, so one
  // that didn't wait for the disk holds back a rewrite among the same 32 (LCB-303). Leaves
  // the writer's transaction open. Nothing here reads the printings: a read marks each row
  // as committed, and VACUUM then doesn't ask.
  async function openBesideRewrite(writer: Session, other: Session): Promise<number> {
    const group = (id: number) => Math.floor(id / 32);
    const nextId = async (session: Session) => {
      const [own] = await session<{ id: number }[]>`
        SELECT (pg_current_xact_id()::text::bigint % (2^32)::bigint)::float8 AS id`;
      return own!.id;
    };
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const rewrite = await rewritePrintings();
      await writer`BEGIN`;
      await writer`SET LOCAL synchronous_commit = off`;
      await writer`LOCK TABLE card_printing IN ACCESS EXCLUSIVE MODE`;
      if (group(await nextId(writer)) === group(rewrite)) {
        // Use up the rest of the 32. A file testing on another database could commit one of
        // them without waiting for the disk just after db:migrate has waited for it.
        while (group(await nextId(other)) === group(rewrite));
        return rewrite;
      }
      await writer`ROLLBACK`;
    }
    throw new Error("no transaction came right after the rewrite's");
  }

  it(
    "marks pages all-visible and changes no row, while newer transactions are open and commits aren't on disk yet (#863, LCB-303)",
    { timeout: 60 * SECONDS },
    async () => {
      const situation = fc.record({
        printings: fc.integer({ min: 1, max: 40 }),
        newer: fc.constantFrom("REPEATABLE READ", "SERIALIZABLE"),
        retry: fc.boolean(),
      });
      await fc.assert(
        fc.asyncProperty(situation, ({ printings, newer, retry }) =>
          withSessions(2, async (writer, reader) => {
            await loadSome(printings);
            const before = await storedData();
            const rewrite = await openBesideRewrite(writer!, reader!);
            await reader!.unsafe(`BEGIN ISOLATION LEVEL ${newer}`);
            // A transaction open in another database can make even a new snapshot older
            // than the rewrite, and then this one would hold its pages back.
            const [snapshot] = await reader!<{ older: boolean }[]>`
              SELECT pg_snapshot_xmin(pg_current_snapshot())::text::bigint % (2^32)::bigint
                <= ${rewrite} AS older`;
            if (snapshot?.older) await reader!`ROLLBACK`;

            let ended = false;
            const migrating = migrate(...(retry ? ["--retry-vacuum"] : [])).finally(() => {
              ended = true;
            });
            // It waits for the writer's lock, so the commit comes right before its VACUUM.
            // Each worker's card_printing has the same ID, so look in this database alone.
            await vi.waitFor(
              async () => {
                const blocked = await reader!`SELECT FROM pg_locks WHERE NOT granted
                  AND relation = 'public.card_printing'::regclass
                  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
                expect(ended || blocked.length === 1).toBe(true);
              },
              { timeout: 15 * SECONDS, interval: 10 },
            );
            await writer!`COMMIT`;
            const { exit, said } = await migrating;
            expect({ exit, said }).toEqual({ exit: 0, said: "" });
            expect(await allVisiblePages()).toBeGreaterThan(0);
            expect(await storedData()).toEqual(before);
            expect(await writers()).toEqual([{ id: rewrite }]);
          }),
        ),
        { ...runs(1), endOnFailure: true },
      );
    },
  );

  it(
    "names an open older transaction when one holds the pages back, and passes on a retry once it ends (LCB-303)",
    { timeout: 60 * SECONDS },
    async () => {
      const older = {
        "REPEATABLE READ": "SELECT 1",
        SERIALIZABLE: "SELECT 1",
        "READ COMMITTED": "DECLARE open_cursor CURSOR FOR SELECT generate_series(1, 9)",
      };
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom(...Object.entries(older)),
          fc.integer({ min: 1, max: 40 }),
          async ([isolation, statement], printings) => {
            await loadSome(printings);
            await withSessions(1, async (reader) => {
              await reader!.unsafe(`BEGIN ISOLATION LEVEL ${isolation}`);
              await reader!.unsafe(statement);
              await rewritePrintings();
              const { exit, said } = await migrate();
              expect(exit).toBe(1);
              expect(said).toMatch(
                /transaction that started before the migration may still be open/,
              );
              expect(said).toContain("npm run db:migrate -- --retry-vacuum");
              expect(await allVisiblePages()).toBe(0);
            });
            expect(await migrate("--retry-vacuum")).toEqual({ exit: 0, said: "" });
            expect(await allVisiblePages()).toBeGreaterThan(0);
          },
        ),
        { ...runs(1), endOnFailure: true },
      );
    },
  );
});
