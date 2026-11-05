import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres, { type Sql } from "postgres";
import { getDatabaseUrl } from "@/lib/env";
import { copyRows, withStager, type ImportDb } from "./staging";

// $client lets a one-off job close the connection when it's done.
type Db = PostgresJsDatabase & { $client: Sql };

let db: Db | undefined;

// Connects on the first call; importing this module does nothing.
export function getDb(): Db {
  db ??= drizzle({ client: postgres(getDatabaseUrl()) });
  return db;
}

// For import jobs: their one connection, staging rows with COPY.
export function connectForImport(): Db & ImportDb {
  const client = postgres(getDatabaseUrl(), { max: 1, onnotice: () => {} });
  return withStager(drizzle({ client }), copyRows(client));
}
