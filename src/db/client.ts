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

// A connection idle this long closes, so a quiet site gives its Postgres connections
// back to the other sessions sharing the server. A reconnect adds tens of milliseconds
// to a search, so a player's pause between searches shouldn't reach it (decision 137).
const IDLE_TIMEOUT_SECONDS = 20;

// Connects on the first call; importing this module does nothing.
export function getDb(): Db {
  db ??= drizzle({ client: postgres(getDatabaseUrl(), { idle_timeout: IDLE_TIMEOUT_SECONDS }) });
  return db;
}

export function connectForImport(): ImportDb {
  const connectionString = getDatabaseUrl();
  return {
    async withSession(work) {
      // A paused save stays on the backend that took the source lock (decision 85).
      const client = new Client({ connectionString });
      // A disconnect between queries emits 'error', sometimes more than once.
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
