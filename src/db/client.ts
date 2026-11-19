import { DrizzleQueryError } from "drizzle-orm";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { Client } from "pg";
import postgres, { type Sql } from "postgres";
import { getDatabaseUrl } from "@/lib/env";
import { copyRows, type ImportDb } from "./staging";

// $client lets a one-off job close the connection when it's done.
type Db = PostgresJsDatabase & { $client: Sql };

let db: Db | undefined;

// Connects on the first call; importing this module does nothing.
export function getDb(): Db {
  db ??= drizzle({ client: postgres(getDatabaseUrl()) });
  return db;
}

export function connectForImport(): ImportDb {
  const connectionString = getDatabaseUrl();
  return {
    async withSession(work) {
      // A paused save stays on the backend that took the source lock (decision 85).
      const client = new Client({ connectionString });
      // A disconnect between queries emits 'error', sometimes more than once.
      // Keep the cause for the next failed query, including after a paused read.
      let disconnect: Error | undefined;
      client.on("error", (error) => {
        disconnect ??= error;
      });
      try {
        await client.connect();
        return await work(drizzlePg({ client }), copyRows(client));
      } catch (error) {
        if (disconnect && error instanceof DrizzleQueryError) throw disconnect;
        throw error;
      } finally {
        await client.end();
      }
    },
  };
}
