import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { postgis } from "@electric-sql/pglite-postgis";
import { sql, type SQL } from "drizzle-orm";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { connectForImport } from "@/db/client";
import { rows, type Db } from "@/db/query";
import { insertRows, type ImportDb } from "@/db/staging";
import { TAG_FILES } from "@/lib/scryfall/tags";

const migrationsFolder = "./drizzle";

export interface TestDatabase {
  backend: "postgres" | "pglite";
  // Stages rows as the imports do: COPY on real Postgres, inserts on PGlite.
  db: Db & ImportDb;
  rows<T>(query: SQL): Promise<T[]>;
  close(): Promise<void>;
}

// Real Postgres when DATABASE_URL is set (CI, the source of truth);
// otherwise an in-process PGlite with the same extensions.
export async function openTestDatabase(): Promise<TestDatabase> {
  const url = process.env.DATABASE_URL;

  if (url) {
    const client = postgres(url, { max: 1, max_lifetime: 0, onnotice: () => {} });
    const db = drizzlePostgres({ client });
    await migratePostgres(db, { migrationsFolder });
    return {
      backend: "postgres",
      db: Object.assign(db, connectForImport()),
      rows: (query) => rows(db, query),
      close: () => client.end(),
    };
  }

  const client = new PGlite({ extensions: { postgis, pg_trgm } });
  const db = drizzlePglite({ client });
  // PGlite has one physical session. Reset its locks and temporary tables
  // where a real import would close its connection.
  const connection: ImportDb = {
    async withSession(work) {
      try {
        return await work(db, (table, rows) => insertRows(db, table, rows));
      } finally {
        await db.execute(sql`DISCARD ALL`);
      }
    },
  };
  await migratePglite(db, { migrationsFolder });
  return {
    backend: "pglite",
    db: Object.assign(db, connection),
    rows: (query) => rows(db, query),
    close: () => client.close(),
  };
}

export const hasRealPostgres = Boolean(process.env.DATABASE_URL);

// Empties the shop tables, for tests that load their own shops.
export async function resetShops(database: TestDatabase): Promise<void> {
  await database.rows(sql`TRUNCATE stock_line, shop_weekly_event, shop RESTART IDENTITY`);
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

// Empties the Moxfield call slot: no lease, no pause, no wait.
export async function resetMoxfieldPace(database: TestDatabase): Promise<void> {
  await database.rows(sql`TRUNCATE moxfield_pace`);
}
