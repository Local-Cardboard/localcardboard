import { realpathSync } from "node:fs";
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
