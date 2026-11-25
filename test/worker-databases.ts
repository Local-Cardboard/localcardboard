import postgres from "postgres";
import type { TestProject } from "vitest/node";
import { acquireLocalPostgresLock, needsLocalPostgresLock } from "./local-postgres-lock";
import { LOCAL_SOCKET_DIRECTORY, type TestDatabaseChoice } from "./test-database";

// On Postgres, each vitest worker runs its test files on a database of its own, named for
// the base database and the worker's VITEST_POOL_ID (ci becomes ci_w1), so files run in
// parallel without emptying each other's tables. The base database only holds the
// connection that makes and drops them. A "local" run makes its base too, and drops it.
// A run on this machine's Postgres waits for any other to finish (local-postgres-lock.ts).

declare module "vitest" {
  export interface ProvidedContext {
    testDatabase: TestDatabaseChoice;
  }
}

function databaseName(url: string): string {
  return decodeURIComponent(new URL(url).pathname.slice(1));
}

export function workerDatabaseUrl(base: string, poolId: string): string {
  const url = new URL(base);
  url.pathname = `/${encodeURIComponent(`${databaseName(base)}_w${poolId}`)}`;
  return url.href;
}

async function onBase(base: string, work: (sql: postgres.Sql) => Promise<unknown>) {
  const sql = postgres(base, { max: 1, onnotice: () => {} });
  try {
    await work(sql);
  } finally {
    await sql.end();
  }
}

// Makes the database at url from template1, as createdb does, unless it is there.
export async function createDatabase(base: string, url: string): Promise<void> {
  const name = databaseName(url);
  await onBase(base, async (sql) => {
    const [found] = await sql`SELECT 1 FROM pg_database WHERE datname = ${name}`;
    if (found) return;
    const database = sql(name);
    await sql`CREATE DATABASE ${database}`;
  });
}

// Drops this base's worker databases, an earlier run's that was killed midway too.
async function dropWorkerDatabases(base: string): Promise<void> {
  const prefix = `${databaseName(base)}_w`;
  await onBase(base, async (sql) => {
    const named = await sql<{ datname: string }[]>`
      SELECT datname FROM pg_database WHERE starts_with(datname, ${prefix})`;
    const stale = named.filter(({ datname }) => /^\d+$/.test(datname.slice(prefix.length)));
    for (const { datname } of stale) {
      const database = sql(datname);
      await sql`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`;
    }
  });
}

// The maintenance database, where a "local" run makes and drops its base.
function maintenanceUrl(base: string): string {
  const url = new URL(base);
  url.pathname = "/postgres";
  return url.href;
}

async function createLocalBase(base: string): Promise<void> {
  try {
    await createDatabase(maintenanceUrl(base), base);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const failure = new Error(
      `Local Postgres at ${LOCAL_SOCKET_DIRECTORY} failed (${reason}); run with TEST_DATABASE=pglite to use PGlite`,
    );
    // One line, and Vitest 5 crashes mapping this module's stack frames.
    failure.stack = failure.message;
    throw failure;
  }
}

async function dropLocalBase(base: string): Promise<void> {
  const database = databaseName(base);
  await onBase(
    maintenanceUrl(base),
    (sql) => sql`DROP DATABASE IF EXISTS ${sql(database)} WITH (FORCE)`,
  );
}

// Vitest's globalSetup: runs once before the workers start, and its return after they end.
export default async function setup(project: TestProject) {
  const testDatabase = project.getProvidedContext().testDatabase;
  if (testDatabase.kind === "pglite") return;
  const base = testDatabase.url;
  const lock = needsLocalPostgresLock(testDatabase, process.env)
    ? await acquireLocalPostgresLock()
    : undefined;
  try {
    if (testDatabase.kind === "local") await createLocalBase(base);
    await dropWorkerDatabases(base);
  } catch (error) {
    await lock?.release();
    throw error;
  }
  return async () => {
    try {
      await dropWorkerDatabases(base);
      if (testDatabase.kind === "local") await dropLocalBase(base);
    } finally {
      await lock?.release();
    }
  };
}
