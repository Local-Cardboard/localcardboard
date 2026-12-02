import { execFileSync } from "node:child_process";
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { hasRealPostgres, openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import { loadPrintings, searchLine } from "./search-fixtures";

async function visiblePages(database: TestDatabase) {
  const [printing] = await database.rows<{ relallvisible: number }>(sql`
    SELECT relallvisible FROM pg_class WHERE oid = 'public.card_printing'::regclass
  `);
  return printing?.relallvisible;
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
      await database.rows(sql`VACUUM (ANALYZE) card_printing`);
      expect(await visiblePages(database)).toBeGreaterThan(0);

      await database.rows(sql`
      ALTER TABLE card_printing ADD COLUMN test_folded_name text
      GENERATED ALWAYS AS (lower(data->>'name')) STORED
    `);
      expect(await visiblePages(database)).toBe(0);

      execFileSync("npm", ["run", "db:migrate"], { encoding: "utf8", timeout: 20_000 });

      expect(await visiblePages(database)).toBeGreaterThan(0);
      expect(await database.rows(sql`SELECT test_folded_name FROM card_printing`)).toEqual([
        { test_folded_name: "lightning bolt" },
      ]);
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
