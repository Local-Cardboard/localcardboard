import postgres from "postgres";
import type { TestProject } from "vitest/node";

// With DATABASE_URL set, each vitest worker runs its test files on a database of its own,
// named for the base database and the worker's VITEST_POOL_ID (ci becomes ci_w1), so files
// run in parallel without emptying each other's tables. The base database only holds the
// connection that makes and drops them.

declare module "vitest" {
  export interface ProvidedContext {
    baseDatabaseUrl?: string;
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

// Makes the worker's database from template1, as createdb does, unless it is there.
export async function createWorkerDatabase(base: string, url: string): Promise<void> {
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

// Vitest's globalSetup: runs once before the workers start, and its return after they end.
export default async function setup(project: TestProject) {
  const base = process.env.DATABASE_URL;
  if (!base) return;
  await dropWorkerDatabases(base);
  project.provide("baseDatabaseUrl", base);
  return () => dropWorkerDatabases(base);
}
