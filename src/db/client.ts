import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres, { type Sql } from "postgres";
import { getDatabaseUrl } from "@/lib/env";
import { copyRows, withStager, type ImportSession } from "./staging";

// $client lets a one-off job close the connection when it's done.
type Db = PostgresJsDatabase & { $client: Sql };

let db: Db | undefined;

// Connects on the first call; importing this module does nothing.
export function getDb(): Db {
  db ??= drizzle({ client: postgres(getDatabaseUrl()) });
  return db;
}

export function connectForImport() {
  const url = getDatabaseUrl();
  let session: (Db & ImportSession) | undefined;
  let closed = false;

  function getSession(): Db & ImportSession {
    if (closed) throw new Error("the import connection is closed");
    if (session) return session;
    const client = postgres(url, {
      max: 1,
      max_lifetime: 0,
      onnotice: () => {},
      onclose: () => {
        // postgres.js 3 rejects begin() on disconnect while its callback can still
        // be running. Give the failure row and later runs a fresh client, so the
        // old callback can never send a statement on their connection.
        void client.end({ timeout: 0 });
        if (session?.$client === client) session = undefined;
      },
    });
    session = withStager(drizzle({ client }), copyRows(client));
    return session;
  }

  return {
    getSession,
    async close() {
      closed = true;
      await session?.$client.end();
    },
  };
}
