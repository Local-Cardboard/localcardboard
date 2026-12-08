import { DrizzleQueryError } from "drizzle-orm";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { Client } from "pg";
import postgres, { type Sql } from "postgres";
import { getDatabasePoolMax, getDatabaseUrl } from "@/lib/env";
import { copyRows, type ImportDb } from "./staging";

type Db = PostgresJsDatabase & { $client: Sql };

let db: Db | undefined;
let suggestDb: Db | undefined;

const IDLE_TIMEOUT_SECONDS = 20;
// Fail a read that can't get a new connection in this time, instead of waiting 30 s.
const CONNECT_TIMEOUT_SECONDS = 5;
// Suggest gets a small pool of its own, so typing never waits behind slow searches.
const SUGGEST_POOL_MAX = 2;

function openPool(max: number): Db {
  const client = postgres(getDatabaseUrl(), {
    max,
    idle_timeout: IDLE_TIMEOUT_SECONDS,
    connect_timeout: CONNECT_TIMEOUT_SECONDS,
  });
  return drizzle({ client });
}

export function getDb(): Db {
  db ??= openPool(getDatabasePoolMax());
  return db;
}

export function getSuggestDb(): Db {
  suggestDb ??= openPool(SUGGEST_POOL_MAX);
  return suggestDb;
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
