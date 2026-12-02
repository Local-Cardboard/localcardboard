import { execFileSync } from "node:child_process";
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { hasRealPostgres, openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import { loadPrintings, searchLine } from "./search-fixtures";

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

it.skipIf(!hasRealPostgres)(
  "db:migrate restores visibility after a committed printing rewrite",
  { timeout: 25_000 },
  async () => {
    const database = await openTestDatabase();
    try {
      await resetScryfall(database);
      await loadPrintings(database, [searchLine("Lightning Bolt", "m11")]);
      await database.rows(sql`ALTER TABLE card_printing SET (autovacuum_enabled = false)`);
      await database.rows(sql`VACUUM card_printing`);
      expect((await printingStats(database))?.relallvisible).toBeGreaterThan(0);

      await database.rows(sql`
      ALTER TABLE card_printing ADD COLUMN test_folded_name text
      GENERATED ALWAYS AS (lower(data->>'name')) STORED
    `);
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
    } finally {
      try {
        await database.rows(sql`ALTER TABLE card_printing DROP COLUMN IF EXISTS test_folded_name`);
        await database.rows(sql`ALTER TABLE card_printing RESET (autovacuum_enabled)`);
        await resetScryfall(database);
      } finally {
        await database.close();
      }
    }
  },
);
