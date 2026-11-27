import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";

// A lock every process this account runs shares, in every worktree: flock(1) on a file
// outside tmpdir(), as each Antigravity session has a TMPDIR of its own. A shell under
// flock holds it, reading a pipe from the process that took it, so the kernel frees the
// lock when that process ends, killed included: the pipe closes, the read returns, and
// the shell and flock exit. A process waiting for it waits in flock.

export function isFlockAvailable(flockBin = "flock"): boolean {
  return spawnSync(flockBin, ["--version"]).error === undefined;
}

interface MachineLock {
  // False where there is no flock (macOS has none): the caller goes ahead unlocked.
  held: boolean;
  release: () => Promise<void>;
  // Keeps the lock until this process exits, without keeping the process running for it.
  holdUntilExit: () => void;
}

const NO_LOCK: MachineLock = { held: false, release: async () => {}, holdUntilExit: () => {} };

export function acquireMachineLock({
  lockPath,
  flockBin = "flock",
  notifyAfterMs = 1500,
  onWait,
}: {
  lockPath: string;
  flockBin?: string;
  notifyAfterMs?: number;
  onWait: (lockPath: string) => void;
}): Promise<MachineLock> {
  // In a process group of its own: a Ctrl+C or a SIGTERM to the caller's group would end
  // flock at once, and Node closes the pipe when flock ends, so the lock would be free
  // while the caller may still be cleaning up.
  const holder = spawn(flockBin, [lockPath, "sh", "-c", "echo ready; read -r _"], {
    detached: true,
  });
  const notice = setTimeout(() => onWait(lockPath), notifyAfterMs).unref();
  const taken = new Promise<MachineLock>((resolve, reject) => {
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
function heldBy(holder: ChildProcessWithoutNullStreams): MachineLock {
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
  return {
    held: true,
    release: () => (released ??= release()),
    // The shell writes nothing after "ready", and Node never reads flock's stdin, so only
    // the process and the pipes it reads would keep this process running.
    holdUntilExit: () => {
      holder.unref();
      holder.stdout.destroy();
      holder.stderr.destroy();
    },
  };
}

// One heavy run at a time on this machine, such as a deep search text proof, a
// benchmark or a test run on PGlite (Ronny, Nov 27, 2026; decision 140): two deep proofs
// at once shared 8 cores, and one took over 17 minutes where one alone takes 7 to 9
// (LOC-175, LOC-176). HEAVY_RUN_LOCK_FILE names another lock file, for tests only.
const HEAVY_RUN_LOCK = join(userInfo().homedir, ".cache", "localcardboard", "heavy-run.lock");

// Waits for any other heavy run to end, saying on stderr which one it waits for, then
// holds the lock until this process exits.
export async function holdHeavyRunLock(run: string): Promise<void> {
  const lock = await takeHeavyRunLock(run);
  lock.holdUntilExit();
}

// Waits for any other heavy run to end, saying on stderr which one it waits for, and
// takes the lock. The holder writes what it is into the lock file, for the next run to
// name.
export async function takeHeavyRunLock(run: string): Promise<MachineLock> {
  const lockPath = process.env.HEAVY_RUN_LOCK_FILE || HEAVY_RUN_LOCK;
  mkdirSync(dirname(lockPath), { recursive: true });
  const asked = performance.now();
  let waited = false;
  const lock = await acquireMachineLock({
    lockPath,
    onWait: () => {
      waited = true;
      const holder = holderOf(lockPath);
      process.stderr.write(
        `${run} waits for another heavy run on this machine to finish${holder ? `: ${holder}` : ""} (${lockPath})\n`,
      );
    },
  });
  if (!lock.held) return lock;
  const since = new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  writeFileSync(lockPath, `${run} in ${process.cwd()}, since ${since}\n`);
  if (waited) {
    const seconds = (performance.now() - asked) / 1000;
    const wait = seconds < 60 ? `${Math.round(seconds)} s` : `${(seconds / 60).toFixed(1)} min`;
    process.stderr.write(`${run} starts, after ${wait} waiting\n`);
  }
  return lock;
}

// What the lock file says holds it, or nothing when it can't be read.
function holderOf(lockPath: string): string {
  try {
    return readFileSync(lockPath, "utf8").trim();
  } catch {
    return "";
  }
}
