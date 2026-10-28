import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { postgis } from "@electric-sql/pglite-postgis";
import { sql, type SQL } from "drizzle-orm";
import type { PgAsyncDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

const migrationsFolder = "./drizzle";

export interface TestDatabase {
  backend: "postgres" | "pglite";
  db: PgAsyncDatabase<PgQueryResultHKT>;
  rows<T>(query: SQL): Promise<T[]>;
  close(): Promise<void>;
}

// Real Postgres when DATABASE_URL is set (CI, the source of truth);
// otherwise an in-process PGlite with the same extensions.
export async function openTestDatabase(): Promise<TestDatabase> {
  const url = process.env.DATABASE_URL;

  if (url) {
    const client = postgres(url, { onnotice: () => {} });
    const db = drizzlePostgres({ client });
    await migratePostgres(db, { migrationsFolder });
    return {
      backend: "postgres",
      db,
      rows: async <T>(query: SQL) => (await db.execute(query)) as unknown as T[],
      close: () => client.end(),
    };
  }

  const client = new PGlite({ extensions: { postgis, pg_trgm } });
  const db = drizzlePglite({ client });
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
  await database.rows(sql`TRUNCATE shop_weekly_event, shop RESTART IDENTITY`);
}
