import { DrizzleQueryError } from "drizzle-orm";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { Client } from "pg";
import postgres, { type Sql } from "postgres";
import { getDatabaseUrl } from "@/lib/env";
import { copyRows, type ImportDb } from "./staging";

type Db = PostgresJsDatabase & { $client: Sql };

let db: Db | undefined;

const IDLE_TIMEOUT_SECONDS = 20;

export function getDb(): Db {
  db ??= drizzle({ client: postgres(getDatabaseUrl(), { idle_timeout: IDLE_TIMEOUT_SECONDS }) });
  return db;
}

export function connectForImport(): ImportDb {
  const connectionString = getDatabaseUrl();
  return {
    async withSession(work) {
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
