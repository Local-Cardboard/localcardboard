import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { getDatabaseUrl } from "@/lib/env";

let db: PostgresJsDatabase | undefined;

// Connects on the first call; importing this module does nothing.
export function getDb(): PostgresJsDatabase {
  db ??= drizzle({ client: postgres(getDatabaseUrl()) });
  return db;
}
