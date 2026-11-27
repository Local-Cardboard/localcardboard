import { availableParallelism } from "node:os";
import postgres from "postgres";
import { needsLocalPostgresLock } from "./local-postgres-lock.js";
import type { TestDatabaseChoice } from "./test-database.js";
import { maintenanceUrl } from "./worker-databases.js";

// How many workers a run starts: one per CPU, at most 6. On this machine's Postgres, also
// no more than the connections other sessions leave free allow (LOC-104). It gives
// non-superusers 57 (max_connections 60, less 3 reserved), shared with dev servers,
// verify runs and psql, and the lock keeps out only other test runs. A worker peaks at
// 2 connections, as some tests open a second session, and a run leaves 5 free for
// sessions opened while it goes. The count is taken once, as the run starts.
const MAX_WORKERS = 6;
const CONNECTIONS_PER_WORKER = 2;
const LEFT_FREE = 5;

// Sessions in test runs' databases count as free: the lock makes this run wait for the
// run that holds them (local-postgres-lock.ts).
const TEST_DATABASE_PREFIX = "lcb_test_";

type Holder = { database: string; application: string; sessions: number };
type ConnectionCount = { slots: number; holders: Holder[] };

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
export async function maxWorkersFor(
  choice: TestDatabaseChoice,
  env: Record<string, string | undefined>,
): Promise<number> {
  const cap = Math.min(availableParallelism(), MAX_WORKERS);
  if (!env.VITEST || choice.kind === "pglite" || !needsLocalPostgresLock(choice, env)) return cap;
  let count: ConnectionCount;
  try {
    count = await countConnections(choice.url);
  } catch {
    // Postgres refused. The global setup says so, and names TEST_DATABASE=pglite.
    return cap;
  }
  const held = count.holders.reduce((sum, { sessions }) => sum + sessions, 0);
  const workers = workersFor(count.slots - held, cap);
  // Every counted run says how many workers it starts (LOC-146), and who holds the
  // connections when it starts fewer than its cap.
  if (workers < cap) {
    const who = count.holders
      .map(({ database, application, sessions }) => `${database} ${application || "-"} ${sessions}`)
      .join(", ");
    process.stderr.write(
      `Other sessions hold ${held} of the ${count.slots} Postgres connections (${who}), so this run starts ${workers} of ${cap} workers\n`,
    );
  } else {
    process.stderr.write(
      `This run starts ${workers} of ${cap} workers: other sessions hold ${held} of the ${count.slots} Postgres connections\n`,
    );
  }
  return workers;
}
