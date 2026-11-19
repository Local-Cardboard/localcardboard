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
      // postgres.js 3 can reject begin() on disconnect while its callback is still
      // running. The callback must never send a statement on a replacement connection.
      onclose: () => void discard(),
    });
    function discard(): Promise<void> {
      if (session?.$client === client) session = undefined;
      return client.end({ timeout: 0 });
    }
    session = withStager(drizzle({ client }), copyRows(client), discard);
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
