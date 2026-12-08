import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { expect, it, vi } from "vitest";
import { hasRealPostgres, openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import { loadPrintings, searchLine } from "./search-fixtures";

const rewritePrintings = sql`
  ALTER TABLE card_printing ADD COLUMN test_folded_name text
  GENERATED ALWAYS AS (lower(data->>'name')) STORED
`;

async function printingStats(database: TestDatabase) {
  const [printing] = await database.rows<{
    relallvisible: number;
    analyze_count: number;
    vacuum_count: number;
  }>(sql`
    SELECT relallvisible, pg_stat_get_analyze_count(oid)::int AS analyze_count,
      pg_stat_get_vacuum_count(oid)::int AS vacuum_count
    FROM pg_class WHERE oid = 'public.card_printing'::regclass
  `);
  return printing;
}

// Loads one printing with autovacuum off, runs work, then puts the table back.
async function withPrinting(work: (database: TestDatabase) => Promise<void>) {
  const database = await openTestDatabase();
  try {
    await resetScryfall(database);
    await loadPrintings(database, [searchLine("Lightning Bolt", "m11")]);
    await database.rows(sql`ALTER TABLE card_printing SET (autovacuum_enabled = false)`);
    await work(database);
  } finally {
    try {
      await database.rows(sql`ALTER TABLE card_printing DROP COLUMN IF EXISTS test_folded_name`);
      await database.rows(sql`ALTER TABLE card_printing RESET (autovacuum_enabled)`);
      await resetScryfall(database);
    } finally {
      await database.close();
    }
  }
}

// Takes transaction IDs, one a query, up to the last of a clog group.
async function endClogGroup(database: TestDatabase) {
  for (;;) {
    const [taken] = await database.rows<{ xid: string }>(
      sql`SELECT pg_current_xact_id()::text AS xid`,
    );
    if (BigInt(taken!.xid) % 32n === 31n) return;
  }
}

it.skipIf(!hasRealPostgres)(
  "db:migrate restores visibility after a committed printing rewrite",
  { timeout: 25_000 },
  () =>
    withPrinting(async (database) => {
      await database.rows(sql`VACUUM card_printing`);
      expect((await printingStats(database))?.relallvisible).toBeGreaterThan(0);

      await database.rows(rewritePrintings);
      const rewritten = await printingStats(database);
      expect(rewritten?.relallvisible).toBe(0);

      execFileSync("npm", ["run", "db:migrate"], { encoding: "utf8", timeout: 20_000 });

      const repaired = await printingStats(database);
      expect(repaired?.relallvisible).toBeGreaterThan(0);
      expect(repaired?.analyze_count).toBe(rewritten?.analyze_count);
      expect(await database.rows(sql`SELECT test_folded_name FROM card_printing`)).toEqual([
        { test_folded_name: "lightning bolt" },
      ]);

      execFileSync("npm", ["run", "db:migrate", "--", "--retry-vacuum"], {
        encoding: "utf8",
        timeout: 20_000,
      });
      const retried = await printingStats(database);
      expect(retried?.vacuum_count).toBe((repaired?.vacuum_count ?? 0) + 1);
      expect(retried?.analyze_count).toBe(repaired?.analyze_count);
    }),
);

// Postgres keeps one commit position for each group of 32 transaction IDs. VACUUM can't mark
// the rewritten rows all-visible while a commit in their group is not on disk yet, as another
// session's with synchronous_commit = off can be (LCB-303).
it.skipIf(!hasRealPostgres)(
  "db:migrate restores visibility beside an asynchronous commit in the rewrite's clog group",
  { timeout: 25_000 },
  () =>
    withPrinting(async (database) => {
      const writer = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      try {
        // The writer takes the first transaction ID of a clog group, and the rewrite the next.
        await endClogGroup(database);
        await writer`BEGIN`;
        await writer`SET LOCAL synchronous_commit = off`;
        const [writing] = await writer<{ pid: number; xid: string }[]>`
          SELECT pg_backend_pid() AS pid, pg_current_xact_id()::xid::text AS xid`;
        await database.rows(rewritePrintings);
        // db:migrate waits for this lock before it vacuums. Nothing reads the rewritten row
        // until then: a read would note on the row that its transaction committed, and VACUUM
        // would not look at the group.
        await writer`LOCK TABLE card_printing IN ACCESS EXCLUSIVE MODE`;

        const migration = promisify(execFile)("npm", ["run", "db:migrate"], { timeout: 20_000 });
        await vi.waitFor(
          async () =>
            expect(
              await database.rows(sql`
                SELECT FROM pg_locks WHERE NOT granted AND ${writing!.pid} = ANY(pg_blocking_pids(pid))
              `),
            ).toHaveLength(1),
          { timeout: 15_000, interval: 20 },
        );
        await writer`COMMIT`;
        await migration;

        const [rewritten] = await database.rows<{ xid: string }>(
          sql`SELECT xmin::text AS xid FROM card_printing`,
        );
        expect(BigInt(rewritten!.xid) / 32n).toBe(BigInt(writing!.xid) / 32n);
        expect((await printingStats(database))?.relallvisible).toBeGreaterThan(0);
      } finally {
        await writer.end();
      }
    }),
);

it.skipIf(!hasRealPostgres)(
  "db:migrate names an open transaction older than the rewrite when VACUUM can't help",
  { timeout: 25_000 },
  () =>
    withPrinting(async (database) => {
      const reader = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      try {
        await reader`BEGIN ISOLATION LEVEL REPEATABLE READ`;
        // The first query takes the snapshot the transaction keeps until it ends.
        await reader`SELECT 1`;
        await database.rows(rewritePrintings);

        expect(() =>
          execFileSync("npm", ["run", "db:migrate"], {
            encoding: "utf8",
            stdio: "pipe",
            timeout: 20_000,
          }),
        ).toThrow(/A transaction that started before the migration may still be open/);
        expect((await printingStats(database))?.relallvisible).toBe(0);
      } finally {
        await reader.end();
      }
    }),
);
