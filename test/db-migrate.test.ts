import { execFileSync } from "node:child_process";
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { CARD_NAME_INDEX_VERSION, cardName } from "@/db/card-names";
import { cardNameIndex } from "@/db/schema";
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
  }>(sql`
    SELECT relallvisible, pg_stat_get_analyze_count(oid)::int AS analyze_count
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

async function cardNameIndexState(database: TestDatabase) {
  const [state] = await database.rows<{ rows: number; version: number | null }>(
    sql`SELECT count(*)::int AS rows, min(${cardNameIndex.indexVersion})::int AS version
      FROM ${cardNameIndex}`,
  );
  return state!;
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
    }),
);

it.skipIf(!hasRealPostgres)(
  "db:migrate builds the card-name index when card_name has names it lacks",
  { timeout: 25_000 },
  () =>
    withPrinting(async (database) => {
      await database.rows(sql`REFRESH MATERIALIZED VIEW ${cardName}`);
      expect(await cardNameIndexState(database)).toMatchObject({ rows: 0, version: null });

      execFileSync("npm", ["run", "db:migrate"], { encoding: "utf8", timeout: 20_000 });

      expect(await cardNameIndexState(database)).toMatchObject({
        rows: 1,
        version: CARD_NAME_INDEX_VERSION,
      });
    }),
);
