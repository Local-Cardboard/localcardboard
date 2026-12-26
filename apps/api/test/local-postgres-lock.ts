import { hash } from "node:crypto";
import { realpathSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { acquireMachineLock } from "./machine-lock.js";
import { LOCAL_SOCKET_DIRECTORY, type TestDatabaseChoice } from "./test-database.js";

// A test run on this machine's Postgres holds this lock from its global setup to its
// teardown, so two runs at once can't need more than the connections the server gives
// non-superusers (max_connections, less the reserved slots). A run waits in flock, with
// no connection open, and the kernel frees the lock when the run ends, killed included.
// Without flock (macOS has none) a run goes ahead unlocked.
// Under /tmp, not tmpdir(): a session with a TMPDIR of its own would wait in a queue apart.
const DEFAULT_LOCK_PATH = "/tmp/localcardboard-local-postgres-tests.lock";

// Strips trailing slashes and resolves symlinks (e.g. /var/run/postgresql -> /run/postgresql).
function normalizeSocketHost(host: string): string {
  const trimmed = host.replace(/\/+$/, "") || "/";
  if (!trimmed.startsWith("/")) return trimmed;
  try {
    return realpathSync(trimmed);
  } catch {
    return trimmed;
  }
}

export function needsLocalPostgresLock(
  choice: TestDatabaseChoice,
  env: Record<string, string | undefined>,
): boolean {
  if (choice.kind !== "given") return choice.kind === "local";
  // Where postgres.js connects: repeated or comma-separated ?host=, else URL host, else PGHOST.
  const { hostname, searchParams } = new URL(choice.url);
  const queryHosts = searchParams
    .getAll("host")
    .flatMap((value) => value.split(","))
    .filter(Boolean);
  const rawHosts =
    queryHosts.length > 0
      ? queryHosts
      : (decodeURIComponent(hostname) || env.PGHOST || "").split(",").filter(Boolean);
  const target = normalizeSocketHost(LOCAL_SOCKET_DIRECTORY);
  return rawHosts.some((host) => normalizeSocketHost(host) === target);
}

// Each PGlite worker holds a whole Postgres of its own, about 1 GB, so one run can take 8 GB or
// more. The dev machine ran out of memory on Dec 24, 2026 while several were going. It has a lock apart from
// the server's, as a run on Postgres takes little memory and needn't wait for one on PGlite.
const PGLITE_LOCK_PATH = "/tmp/localcardboard-pglite-tests.lock";

export function acquirePgliteLock() {
  return acquireMachineLock({
    lockPath: PGLITE_LOCK_PATH,
    onWait: (path) => {
      process.stderr.write(
        `Waiting for another test run on PGlite to finish (${path}). A run on local Postgres doesn't wait for it.\n`,
      );
    },
  });
}

export function acquireLocalPostgresLock({
  lockPath = DEFAULT_LOCK_PATH,
  onWait = (path: string) => {
    process.stderr.write(`Waiting for another test run on local Postgres to finish (${path})\n`);
  },
  ...options
}: Partial<Parameters<typeof acquireMachineLock>[0]> = {}) {
  return acquireMachineLock({ lockPath, onWait, ...options });
}

// How many test runs can share this machine's Postgres. One, unless the machine sets
// LCB_TEST_RUNS for every session on it.
export function parallelTestRuns(env: Record<string, string | undefined>): number {
  const value = env.LCB_TEST_RUNS || "1";
  if (!/^[1-9]\d?$/.test(value)) {
    throw new Error(`LCB_TEST_RUNS must be a whole number from 1 to 99, not ${value}`);
  }
  return Number(value);
}

// One of `runs` places on this machine's Postgres. A run first waits for any other on its own
// base database, as both would use the same names. It then shares the lock above, so a run
// that takes that lock alone (no LCB_TEST_RUNS, or an older checkout) never overlaps with it.
// whenAlone runs only if no other run is going, and holds the others off until it ends.
export async function acquireSharedPostgresLock({
  runs,
  base,
  whenAlone,
  lockPath = DEFAULT_LOCK_PATH,
  retryMs = 1_000,
}: {
  runs: number;
  base: string;
  whenAlone: () => Promise<void>;
  lockPath?: string;
  retryMs?: number;
}) {
  const held: Awaited<ReturnType<typeof acquireMachineLock>>[] = [];
  const release = async () => {
    for (const lock of held.splice(0).toReversed()) await lock.release();
  };
  const attempt = (path: string) =>
    acquireMachineLock({ lockPath: path, flags: ["--nonblock"], onWait: () => {} }).catch(
      (error: Error) => {
        // flock exits 1 when another run holds the lock.
        if (error.message.includes("ended (1)")) return undefined;
        throw error;
      },
    );
  try {
    const own = await acquireLocalPostgresLock({
      lockPath: `${lockPath}.${hash("sha256", base, "hex").slice(0, 16)}`,
    });
    held.push(own);
    if (!own.held) return { held: false, release };

    const alone = await attempt(lockPath);
    if (alone) {
      try {
        await whenAlone();
      } finally {
        await alone.release();
      }
    }
    held.push(await acquireLocalPostgresLock({ lockPath, flags: ["--shared"] }));

    for (let waited = false; ; waited = true) {
      for (let place = 1; place <= runs; place++) {
        const lock = await attempt(`${lockPath}.place-${place}`);
        if (!lock) continue;
        held.push(lock);
        return { held: true, release };
      }
      if (!waited) {
        process.stderr.write(`Waiting for one of ${runs} places for test runs on local Postgres\n`);
      }
      await setTimeout(retryMs);
    }
  } catch (error) {
    await release();
    throw error;
  }
}
