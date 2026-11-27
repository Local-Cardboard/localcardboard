import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { LOCAL_SOCKET_DIRECTORY, type TestDatabaseChoice } from "./test-database.js";

// A test run on this machine's Postgres holds this lock from its global setup to its
// teardown, so two runs at once can't need more than the 57 connections the server gives
// non-superusers (max_connections 60, less superuser_reserved_connections 3). A run
// waits in flock, with no connection open, and the kernel frees the lock when the run
// ends, killed included: the shell under flock reads the run's pipe until it closes.
// Not under tmpdir(): each Antigravity session has a TMPDIR of its own.
const DEFAULT_LOCK_PATH = "/tmp/localcardboard-local-postgres-tests.lock";
const DEFAULT_FLOCK_BIN = "flock";

export function isFlockAvailable(flockBin = DEFAULT_FLOCK_BIN): boolean {
  return spawnSync(flockBin, ["--version"]).error === undefined;
}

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

type LockHandle = { held: boolean; release: () => Promise<void> };

// Without flock (macOS has none) a run goes ahead unlocked.
const NO_LOCK: LockHandle = { held: false, release: async () => {} };

export function acquireLocalPostgresLock({
  lockPath = DEFAULT_LOCK_PATH,
  flockBin = "flock",
  notifyAfterMs = 1500,
  onWait = (path: string) => {
    process.stderr.write(`Waiting for another test run on local Postgres to finish (${path})\n`);
  },
}: {
  lockPath?: string;
  flockBin?: string;
  notifyAfterMs?: number;
  onWait?: (lockPath: string) => void;
} = {}): Promise<LockHandle> {
  const holder = spawn(flockBin, [lockPath, "sh", "-c", "echo ready; read -r _"]);
  const notice = setTimeout(() => onWait(lockPath), notifyAfterMs).unref();
  const taken = new Promise<LockHandle>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    holder.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.startsWith("ready\n")) resolve(heldBy(holder));
    });
    holder.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    holder.on("error", (error: NodeJS.ErrnoException) =>
      error.code === "ENOENT" ? resolve(NO_LOCK) : reject(error),
    );
    // After the lock is taken this rejects a settled promise, which does nothing.
    holder.on("close", (code, signal) =>
      reject(new Error(`${flockBin} ${lockPath} ended (${signal ?? code}): ${stderr.trim()}`)),
    );
  });
  return taken.finally(() => clearTimeout(notice));
}

// Closing flock's stdin ends the shell's read, so both exit and the lock is free.
function heldBy(holder: ChildProcessWithoutNullStreams): LockHandle {
  let released: Promise<void> | undefined;
  const release = () =>
    new Promise<void>((resolve) => {
      if (holder.exitCode !== null || holder.signalCode !== null) return resolve();
      const stuck = setTimeout(() => holder.kill("SIGKILL"), 5_000);
      holder.once("close", () => {
        clearTimeout(stuck);
        resolve();
      });
      holder.stdin.end();
    });
  return { held: true, release: () => (released ??= release()) };
}
