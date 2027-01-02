import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { expect, it, onTestFinished, vi } from "vitest";
import { CARD_NAME_INDEX_VERSION, cardName, rebuildCardNameIndex } from "@/db/card-names";
import { importRunLock } from "@/db/import-run";
import { cardNameIndex, cardPrintingImage } from "@/db/schema";
import { SCRYFALL_SOURCE } from "@/db/scryfall";
import { API_ROOT } from "@/tools/api-paths";
import { hasRealPostgres, openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import { fixtureSetList } from "./scryfall-fixtures";
import { loadPrintings, loadSets, searchLine } from "./search-fixtures";
import { databaseName } from "./test-database";
import { dropDatabase } from "./worker-databases";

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

// xmin names the transaction that wrote a row.
async function cardNameIndexState(database: TestDatabase) {
  const [state] = await database.rows<{ rows: number; version: number | null; writer: string }>(
    sql`SELECT count(*)::int AS rows, min(${cardNameIndex.indexVersion})::int AS version,
      min(xmin::text) AS writer FROM ${cardNameIndex}`,
  );
  return state!;
}

const refreshCardName = sql`REFRESH MATERIALIZED VIEW ${cardName}`;

// Run src/db/migrate.ts directly through tsx (skipping npm+sh wrapper overhead) for repeated
// invocations; the first test below still exercises `npm run db:migrate` end-to-end.
function runMigrate(
  args: string[] = [],
  options: { stdio?: "pipe"; env?: NodeJS.ProcessEnv } = {},
) {
  return execFileSync(process.execPath, ["--import", "tsx", "src/db/migrate.ts", ...args], {
    encoding: "utf8",
    timeout: 20_000,
    ...options,
  });
}

it.skipIf(!hasRealPostgres)(
  "db:migrate restores visibility after a committed printing rewrite and on --retry-vacuum",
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

      runMigrate(["--retry-vacuum"]);
      const retried = await printingStats(database);
      expect(retried?.vacuum_count).toBe((repaired?.vacuum_count ?? 0) + 1);
      expect(retried?.analyze_count).toBe(repaired?.analyze_count);
    }),
);

it.skipIf(!hasRealPostgres)(
  "db:migrate builds the card-name index when missing, leaves a current one alone, and rebuilds older versions",
  { timeout: 45_000 },
  () =>
    withPrinting(async (database) => {
      await database.rows(refreshCardName);
      expect(await cardNameIndexState(database)).toMatchObject({ rows: 0, version: null });

      runMigrate();
      const built = await cardNameIndexState(database);
      expect(built).toMatchObject({ rows: 1, version: CARD_NAME_INDEX_VERSION });

      // Leaves a current version alone without rewriting.
      runMigrate();
      expect(await cardNameIndexState(database)).toEqual(built);

      // Rebuilds when an older index_version built it.
      await rebuildCardNameIndex(database.db);
      const beforeDowngrade = await cardNameIndexState(database);
      await database.rows(
        sql`UPDATE ${cardNameIndex} SET ${sql.identifier(cardNameIndex.indexVersion.name)} = ${CARD_NAME_INDEX_VERSION - 1}`,
      );
      runMigrate();
      const rebuilt = await cardNameIndexState(database);
      expect(rebuilt).toMatchObject({ rows: 1, version: CARD_NAME_INDEX_VERSION });
      expect(rebuilt.writer).not.toBe(beforeDowngrade.writer);
    }),
);

it.skipIf(!hasRealPostgres)(
  "db:migrate builds the card-name index once a Scryfall import running now ends",
  { timeout: 25_000 },
  () =>
    withPrinting(async (database) => {
      await database.rows(refreshCardName);
      // Leaves db:migrate no VACUUM to do. The polling below would make it fail whenever another
      // database has an older transaction open.
      await database.rows(sql`VACUUM card_printing`);
      const importing = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      const lock = importRunLock(SCRYFALL_SOURCE);
      let migration: Promise<unknown> | undefined;
      try {
        await drizzle({ client: importing }).execute(sql`SELECT pg_advisory_lock(${lock})`);
        migration = promisify(execFile)(
          process.execPath,
          ["--import", "tsx", "src/db/migrate.ts"],
          { timeout: 20_000 },
        );
        await vi.waitFor(
          async () =>
            expect(
              await database.rows(
                sql`SELECT FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
                  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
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

it.skipIf(!hasRealPostgres)(
  "db:migrate backfills missing card_printing_image rows and leaves populated ones alone",
  { timeout: 25_000 },
  () =>
    withPrinting(async (database) => {
      await database.rows(sql`VACUUM card_printing`);
      await database.rows(sql`DELETE FROM ${cardPrintingImage}`);
      expect(await database.rows(sql`SELECT * FROM ${cardPrintingImage}`)).toEqual([]);

      runMigrate();
      const [filled] = await database.rows<{
        image_spec: string | null;
        set_name: string | null;
        writer: string;
      }>(
        sql`SELECT ${cardPrintingImage.imageSpec} AS image_spec,
              ${cardPrintingImage.setName} AS set_name,
              xmin::text AS writer
            FROM ${cardPrintingImage}`,
      );
      expect(filled?.image_spec).toMatch(/^c:\d+$/);
      expect(filled?.set_name).toBe("Magic 2011");

      // Rerunning db:migrate leaves already-populated rows untouched.
      runMigrate();
      const [rerun] = await database.rows<{
        image_spec: string | null;
        set_name: string | null;
        writer: string;
      }>(
        sql`SELECT ${cardPrintingImage.imageSpec} AS image_spec,
              ${cardPrintingImage.setName} AS set_name,
              xmin::text AS writer
            FROM ${cardPrintingImage}`,
      );
      expect(rerun).toEqual(filled);
    }),
);

// Reproduces lcb-search build's exact REPEATABLE READ sequence: open snapshot, read
// card_printing (holding ACCESS SHARE), commit the migration on a second connection, then
// read card_set. Any table rewrite of card_set would make the older snapshot see 0 rows.
it.skipIf(!hasRealPostgres)(
  "zero-toast migration is MVCC-safe for an in-flight REPEATABLE READ snapshot reading card_printing then card_set",
  { timeout: 25_000 },
  () =>
    withPrinting(async (database) => {
      const m11 = fixtureSetList.data.find((set) => set.code === "m11")!;
      await loadSets(database, [JSON.stringify(m11)]);

      const migrationPath = join(
        API_ROOT,
        "drizzle/20270102062438_zero_toast_printing_images_and_set_symbols/migration.sql",
      );
      const statements = readFileSync(migrationPath, "utf8")
        .split("--> statement-breakpoint")
        .map((statement) => statement.trim())
        .filter(Boolean);

      const rollbackMigration = async (client: postgres.Sql) => {
        await client.unsafe(`
          DROP TRIGGER IF EXISTS sync_card_printing_image_update ON card_printing;
          DROP TRIGGER IF EXISTS sync_card_printing_image_insert ON card_printing;
          DROP FUNCTION IF EXISTS sync_card_printing_image();
          DROP TABLE IF EXISTS card_printing_image;
          DROP INDEX IF EXISTS card_set_masterpiece_idx;
          DROP FUNCTION IF EXISTS printing_image_spec(jsonb);
        `);
      };
      const applyMigration = async (client: postgres.Sql) => {
        await client.begin(async (tx) => {
          for (const statement of statements) {
            await tx.unsafe(statement);
          }
        });
      };

      const reader = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      const migrator = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      let migrated = false;
      try {
        await rollbackMigration(migrator);

        // Connection 1 opens a REPEATABLE READ snapshot and reads card_printing first.
        await reader.unsafe("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        const printings = await reader<{ scryfall_id: string }[]>`
          SELECT scryfall_id::text FROM card_printing
        `;
        expect(printings).toHaveLength(1);

        // Connection 2 runs and commits the full migration while Connection 1 holds its snapshot.
        await applyMigration(migrator);
        migrated = true;

        // Connection 1 then reads card_set under its pre-migration snapshot (Sets::read).
        const sets = await reader<{ code: string; name: string }[]>`
          SELECT code, name FROM card_set
        `;
        expect(sets).toEqual([{ code: "m11", name: m11.name }]);
        await reader.unsafe("COMMIT");
      } finally {
        await reader.unsafe("ROLLBACK").catch(() => {});
        await reader.end();
        if (!migrated) {
          await applyMigration(migrator).catch(() => {});
        }
        await migrator.end();
      }
    }),
);

// There lower() changes only A to Z, so "Ωmega" would be stored as it is and looked for as "ωmega".
it.skipIf(!hasRealPostgres)(
  "db:migrate refuses a database whose locale is C, and changes nothing in it",
  { timeout: 25_000 },
  async () => {
    const url = new URL(process.env.DATABASE_URL!);
    const name = `${databaseName(url)}_c`;
    const own = postgres(url.href, { max: 1, onnotice: () => {} });
    onTestFinished(async () => {
      await dropDatabase(own, name);
      await own.end();
    });
    await dropDatabase(own, name);
    await own`CREATE DATABASE ${own.identifier(name)} TEMPLATE template0 ENCODING 'UTF8'
      LOCALE_PROVIDER libc LOCALE 'C'`;
    url.pathname = `/${name}`;
    const env = { ...process.env, DATABASE_URL: url.href };
    const migrate = () => runMigrate([], { stdio: "pipe", env });
    expect(migrate).toThrow(/lowers only A to Z.*--locale=C\.UTF-8\. Nothing was migrated\./);

    const other = postgres(url.href, { max: 1 });
    const tables = await other`SELECT FROM pg_class WHERE relnamespace = 'public'::regnamespace`;
    await other.end();
    expect(tables).toHaveLength(0);
  },
);
