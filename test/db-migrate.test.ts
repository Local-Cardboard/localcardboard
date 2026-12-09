import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { expect, it, vi } from "vitest";
import { CARD_NAME_INDEX_VERSION, cardName, rebuildCardNameIndex } from "@/db/card-names";
import { importRunLock } from "@/db/import-run";
import { rows } from "@/db/query";
import { cardNameIndex } from "@/db/schema";
import { SCRYFALL_SOURCE } from "@/db/scryfall";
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

const CLOG_GROUP_SIZE = 32n;

async function endClogGroup(database: TestDatabase) {
  for (;;) {
    const [taken] = await database.rows<{ xid: string }>(
      sql`SELECT pg_current_xact_id()::text AS xid`,
    );
    if (BigInt(taken!.xid) % CLOG_GROUP_SIZE === CLOG_GROUP_SIZE - 1n) return;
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

it.skipIf(!hasRealPostgres)(
  "db:migrate restores visibility beside an asynchronous commit in the rewrite's clog group",
  { timeout: 25_000 },
  () =>
    withPrinting(async (database) => {
      const writer = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      let migration: Promise<unknown> | undefined;
      try {
        let writing: { pid: number; xid: string } | undefined;
        let rewriteXid: string | undefined;
        for (let attempt = 0; attempt < 5; attempt++) {
          await endClogGroup(database);
          await writer`BEGIN`;
          await writer`SET LOCAL synchronous_commit = off`;
          const [candidate] = await writer<{ pid: number; xid: string }[]>`
            SELECT pg_backend_pid() AS pid, pg_current_xact_id()::xid::text AS xid`;
          const [committed] = await database.db.transaction(async (tx) => {
            await tx.execute(rewritePrintings);
            return rows<{ xid: string }>(tx, sql`SELECT pg_current_xact_id()::xid::text AS xid`);
          });
          if (
            BigInt(committed!.xid) / CLOG_GROUP_SIZE ===
            BigInt(candidate!.xid) / CLOG_GROUP_SIZE
          ) {
            writing = candidate;
            rewriteXid = committed!.xid;
            break;
          }
          await writer`ROLLBACK`;
          await database.rows(
            sql`ALTER TABLE card_printing DROP COLUMN IF EXISTS test_folded_name`,
          );
        }
        expect(writing).toBeDefined();
        expect(rewriteXid).toBeDefined();
        // db:migrate waits for this lock before it vacuums. Nothing reads the rewritten row
        // until then: a read would note on the row that its transaction committed, and VACUUM
        // would not look at the group.
        await writer`LOCK TABLE card_printing IN ACCESS EXCLUSIVE MODE`;

        migration = promisify(execFile)("npm", ["run", "db:migrate"], { timeout: 20_000 });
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
        expect(rewritten!.xid).toBe(rewriteXid);
        expect(BigInt(rewritten!.xid) / CLOG_GROUP_SIZE).toBe(
          BigInt(writing!.xid) / CLOG_GROUP_SIZE,
        );
        expect((await printingStats(database))?.relallvisible).toBeGreaterThan(0);
      } finally {
        await writer.end();
        await migration?.catch(() => {});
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

// xmin names the transaction that wrote a row.
async function cardNameIndexState(database: TestDatabase) {
  const [state] = await database.rows<{ rows: number; version: number | null; writer: string }>(
    sql`SELECT count(*)::int AS rows, min(${cardNameIndex.indexVersion})::int AS version,
      min(xmin::text) AS writer FROM ${cardNameIndex}`,
  );
  return state!;
}

const refreshCardName = sql`REFRESH MATERIALIZED VIEW ${cardName}`;

it.skipIf(!hasRealPostgres)(
  "db:migrate builds the card-name index when card_name has names it lacks",
  { timeout: 25_000 },
  () =>
    withPrinting(async (database) => {
      await database.rows(refreshCardName);
      expect(await cardNameIndexState(database)).toMatchObject({ rows: 0, version: null });

      execFileSync("npm", ["run", "db:migrate"], { encoding: "utf8", timeout: 20_000 });

      expect(await cardNameIndexState(database)).toMatchObject({
        rows: 1,
        version: CARD_NAME_INDEX_VERSION,
      });
    }),
);

it.skipIf(!hasRealPostgres)(
  "db:migrate builds the card-name index again when an older version built it, and leaves a current one alone",
  { timeout: 45_000 },
  () =>
    withPrinting(async (database) => {
      await database.rows(refreshCardName);
      await rebuildCardNameIndex(database.db);
      const built = await cardNameIndexState(database);

      execFileSync("npm", ["run", "db:migrate"], { encoding: "utf8", timeout: 20_000 });
      expect(await cardNameIndexState(database)).toEqual(built);

      await database.rows(
        sql`UPDATE ${cardNameIndex} SET ${sql.identifier(cardNameIndex.indexVersion.name)} = ${CARD_NAME_INDEX_VERSION - 1}`,
      );
      execFileSync("npm", ["run", "db:migrate"], { encoding: "utf8", timeout: 20_000 });
      const rebuilt = await cardNameIndexState(database);
      expect(rebuilt).toMatchObject({ rows: 1, version: CARD_NAME_INDEX_VERSION });
      expect(rebuilt.writer).not.toBe(built.writer);
    }),
);

it.skipIf(!hasRealPostgres)(
  "db:migrate builds the card-name index once a Scryfall import running now ends",
  { timeout: 25_000 },
  () =>
    withPrinting(async (database) => {
      await database.rows(refreshCardName);
      const importing = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      const lock = importRunLock(SCRYFALL_SOURCE);
      let migration: Promise<unknown> | undefined;
      try {
        await drizzle({ client: importing }).execute(sql`SELECT pg_advisory_lock(${lock})`);
        migration = promisify(execFile)("npm", ["run", "db:migrate"], { timeout: 20_000 });
        await vi.waitFor(
          async () =>
            expect(
              await database.rows(
                sql`SELECT FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`,
              ),
            ).toHaveLength(1),
          { timeout: 15_000, interval: 20 },
        );
        expect(await cardNameIndexState(database)).toMatchObject({ rows: 0 });

        await drizzle({ client: importing }).execute(sql`SELECT pg_advisory_unlock(${lock})`);
        await migration;
        expect(await cardNameIndexState(database)).toMatchObject({ rows: 1 });
      } finally {
        await importing.end();
        await migration?.catch(() => {});
      }
    }),
);
