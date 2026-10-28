import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres, { type Sql } from "postgres";
import { getDatabaseUrl } from "@/lib/env";

// $client lets a one-off job close the connection when it's done.
type Db = PostgresJsDatabase & { $client: Sql };

let db: Db | undefined;

// Connects on the first call; importing this module does nothing.
export function getDb(): Db {
  db ??= drizzle({ client: postgres(getDatabaseUrl()) });
  return db;
}

// For import jobs: a client with exactly one connection, so temporary staging
// tables, COPY and the final transaction all happen on the same session.
export function connectForImport(): Db {
  return drizzle({ client: postgres(getDatabaseUrl(), { max: 1, onnotice: () => {} }) });
}
