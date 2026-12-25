import { availableParallelism } from "node:os";
import postgres from "postgres";
import { needsLocalPostgresLock, parallelTestRuns } from "./local-postgres-lock.js";
import type { TestDatabaseChoice } from "./test-database.js";
import { maintenanceUrl } from "./worker-databases.js";

// How many workers a run starts: one per CPU, at most 8. On a local Postgres, also no
// more than the connections other sessions leave free allow (LOC-104). It gives
// non-superusers max_connections less the reserved slots, shared with dev servers,
// verify runs and psql, and the lock keeps out only other test runs. A worker peaks at
// 2 connections, as some tests open a second session, and a run leaves 5 free for
// sessions opened while it goes. The count is taken once, as the run starts.
const MAX_WORKERS = 8;
// Each PGlite + PostGIS WASM worker holds ~1 GB RSS; capping at 4 halves peak memory on
// multi-core dev machines while keeping 4-CPU CI runners saturated.
const MAX_PGLITE_WORKERS = 4;
const CONNECTIONS_PER_WORKER = 2;
const LEFT_FREE = 5;

// Sessions in test runs' databases count as free: the lock makes this run wait for the
// run that holds them (local-postgres-lock.ts).
const TEST_DATABASE_PREFIX = "lcb_test_";

type Holder = { database: string; application: string; sessions: number };
type ConnectionCount = { slots: number; holders: Holder[] };

export type LocalWorkerCapacity = { cap: number; summary: string };
type WorkerBudget = { limit: number; capacity?: LocalWorkerCapacity };

export function workersFor(freeConnections: number, cap: number): number {
  const fit = Math.floor((freeConnections - LEFT_FREE) / CONNECTIONS_PER_WORKER);
  return Math.max(1, Math.min(cap, fit));
}

// The connections the server gives this role, and the sessions other than test runs'
// that hold them, by database and application.
export async function countConnections(url: string): Promise<ConnectionCount> {
  const sql = postgres(maintenanceUrl(url), { max: 1, onnotice: () => {} });
  try {
    const [{ slots }] = await sql<[{ slots: number }]>`
      SELECT current_setting('max_connections')::int
        - current_setting('superuser_reserved_connections')::int
        - current_setting('reserved_connections')::int AS slots`;
    const holders = await sql<Holder[]>`
      SELECT datname AS database, application_name AS application, count(*)::int AS sessions
      FROM pg_stat_activity
      WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()
        AND NOT starts_with(datname, ${TEST_DATABASE_PREFIX})
      GROUP BY datname, application_name
      ORDER BY sessions DESC, datname, application_name`;
    return { slots, holders };
  } finally {
    await sql.end();
  }
}

// Counts only when Vitest starts a run (it sets VITEST first): knip loads this config too.
export async function workerBudgetFor(
  choice: TestDatabaseChoice,
  env: Record<string, string | undefined>,
): Promise<WorkerBudget> {
  const cap = Math.min(
    availableParallelism(),
    choice.kind === "pglite" ? MAX_PGLITE_WORKERS : MAX_WORKERS,
  );
  const fallback = { limit: cap };
  if (!env.VITEST || choice.kind === "pglite" || !needsLocalPostgresLock(choice, env)) {
    return fallback;
  }
  let count: ConnectionCount;
  try {
    count = await countConnections(choice.url);
  } catch {
    // Postgres refused. The global setup says so, and names TEST_DATABASE=pglite.
    return fallback;
  }
  const held = count.holders.reduce((sum, { sessions }) => sum + sessions, 0);
  // Runs going at the same time each get an equal share of the free connections.
  const limit = workersFor(Math.floor((count.slots - held) / parallelTestRuns(env)), cap);
  const holders =
    limit < cap
      ? count.holders
          .map(
            ({ database, application, sessions }) =>
              `${database} ${application || "-"} ${sessions}`,
          )
          .join(", ")
      : "";
  const summary = `Other sessions hold ${held} of the ${count.slots} Postgres connections`;
  return { limit, capacity: { cap, summary: holders ? `${summary} (${holders})` : summary } };
}
