import { readFileSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { posix } from "node:path";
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
// Each PGlite + PostGIS WASM worker peaks near ~1.2–1.35 GB RSS; capping at 4 limits memory
// on multi-core dev machines while keeping 4-CPU CI runners saturated, and sizing against
// cgroup memory prevents OOM kills inside memory-capped sandboxes (e.g. 5 GB agent-evals).
const MAX_PGLITE_WORKERS = 4;
const GIB = 1024 ** 3;
const PGLITE_OVERHEAD_BYTES = Math.round(1.2 * GIB);
const PGLITE_WORKER_BYTES = Math.round(1.5 * GIB);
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

export function pgliteWorkersForMemory(memoryBytes: number, cap: number): number {
  const fit = Math.floor((memoryBytes - PGLITE_OVERHEAD_BYTES) / PGLITE_WORKER_BYTES);
  return Math.max(1, Math.min(cap, fit));
}

// Walks the process's Linux cgroup v2 hierarchy up to /sys/fs/cgroup and returns the tightest
// finite memory.max limit, or undefined when unconfined or not on Linux cgroup v2.
export function cgroupMemoryLimitBytes(
  readText: (path: string) => string = (path) => readFileSync(path, "utf8"),
): number | undefined {
  let cgroupFile: string;
  try {
    cgroupFile = readText("/proc/self/cgroup");
  } catch {
    return undefined;
  }
  const v2Line = cgroupFile.split("\n").find((line) => line.startsWith("0::"));
  if (!v2Line) return undefined;
  let current = posix.normalize(v2Line.slice(3).trim() || "/");
  let tightest: number | undefined;
  for (;;) {
    const limitPath =
      current === "/" ? "/sys/fs/cgroup/memory.max" : `/sys/fs/cgroup${current}/memory.max`;
    try {
      const raw = readText(limitPath).trim();
      if (/^\d+$/.test(raw)) {
        const bytes = Number(raw);
        if (Number.isFinite(bytes) && bytes > 0) {
          tightest = tightest === undefined ? bytes : Math.min(tightest, bytes);
        }
      }
    } catch {
      // Unreadable ancestor (e.g. restricted mount): continue walking up.
    }
    if (current === "/" || current === ".") break;
    const parent = posix.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return tightest;
}

function effectiveMemoryBytes(): number {
  const host = totalmem();
  const cgroup = process.platform === "linux" ? cgroupMemoryLimitBytes() : undefined;
  return cgroup === undefined ? host : Math.min(host, cgroup);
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
  machine?: { cpus: number; memoryBytes: number },
): Promise<WorkerBudget> {
  const cpus = machine?.cpus ?? availableParallelism();
  if (choice.kind === "pglite") {
    const override = env.LCB_PGLITE_WORKERS?.trim();
    if (override && /^\d+$/.test(override)) {
      const requested = Number(override);
      if (requested >= 1) {
        return { limit: Math.min(requested, cpus, MAX_WORKERS) };
      }
    }
    const cpuCap = Math.min(cpus, MAX_PGLITE_WORKERS);
    return {
      limit: pgliteWorkersForMemory(machine?.memoryBytes ?? effectiveMemoryBytes(), cpuCap),
    };
  }
  const cap = Math.min(cpus, MAX_WORKERS);
  const fallback = { limit: cap };
  if (!env.VITEST || !needsLocalPostgresLock(choice, env)) {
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
