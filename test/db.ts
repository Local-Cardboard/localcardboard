import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { postgis } from "@electric-sql/pglite-postgis";
import { sql, type SQL } from "drizzle-orm";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { copyRows, insertRows, withStager, type ImportDb } from "@/db/staging";
import { TAG_FILES } from "@/lib/scryfall/tags";

const migrationsFolder = "./drizzle";

export interface TestDatabase {
  backend: "postgres" | "pglite";
  // Stages rows as the imports do: COPY on real Postgres, inserts on PGlite.
  db: ImportDb;
  rows<T>(query: SQL): Promise<T[]>;
  close(): Promise<void>;
}

// Real Postgres when DATABASE_URL is set (CI, the source of truth);
// otherwise an in-process PGlite with the same extensions.
export async function openTestDatabase(): Promise<TestDatabase> {
  const url = process.env.DATABASE_URL;

  if (url) {
    // One connection, like the import jobs, so temporary staging tables stay visible.
    const client = postgres(url, { onnotice: () => {}, max: 1 });
    const db = withStager(drizzlePostgres({ client }), copyRows(client));
    await migratePostgres(db, { migrationsFolder });
    return {
      backend: "postgres",
      db,
      rows: async <T>(query: SQL) => (await db.execute(query)) as unknown as T[],
      close: () => client.end(),
    };
  }

  const client = new PGlite({ extensions: { postgis, pg_trgm } });
  // PGlite has no COPY from a stream.
  const plain = drizzlePglite({ client });
  const db = withStager(plain, (table, rows) => insertRows(plain, table, rows));
  await migratePglite(db, { migrationsFolder });
  return {
    backend: "pglite",
    db,
    rows: async <T>(query: SQL) => (await db.execute(query)).rows as T[],
    close: () => client.close(),
  };
}

// For tests that need postgres.js-only features such as COPY.
export const hasRealPostgres = Boolean(process.env.DATABASE_URL);

// Empties the shop tables, for tests that load their own shops.
export async function resetShops(database: TestDatabase): Promise<void> {
  await database.rows(sql`TRUNCATE stock_line, shop_weekly_event, shop RESTART IDENTITY`);
}

// Empties the stock table.
export async function resetStock(database: TestDatabase): Promise<void> {
  await database.rows(sql`TRUNCATE stock_line`);
}

// Empties the Scryfall tables, the prices and stock that point at them, and the run log.
export async function resetScryfall(database: TestDatabase): Promise<void> {
  await database.rows(
    sql`TRUNCATE stock_line, card_price, card_printing, card_set, card_symbol, card_keyword, digital_printing, card_type, import_run RESTART IDENTITY`,
  );
}

// Empties the tag tables and the tag imports' runs.
export async function resetTags(database: TestDatabase): Promise<void> {
  const sources = sql.join(
    Object.values(TAG_FILES).map(({ source }) => sql`${source}`),
    sql`, `,
  );
  await database.rows(sql`TRUNCATE tagging, tag`);
  await database.rows(sql`DELETE FROM import_run WHERE source IN (${sources})`);
}
