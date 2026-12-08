import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";

// A lock every process this account runs shares, in every worktree: flock(1) on a path
// the caller names. A shell under flock holds it, reading a pipe from the process that
// took it, so the kernel frees the lock when that process ends, killed included: the pipe
// closes, the read returns, and the shell and flock exit. A process waiting for it waits
// in flock.

/** @internal */
export function isFlockAvailable(flockBin = "flock"): boolean {
  return spawnSync(flockBin, ["--version"]).error === undefined;
}

interface MachineLock {
  // False where there is no flock (macOS has none): the caller goes ahead unlocked.
  held: boolean;
  release: () => Promise<void>;
}

const NO_LOCK: MachineLock = { held: false, release: async () => {} };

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
    holder.on("close", (code, signal) =>
      reject(new Error(`${flockBin} ${lockPath} ended (${signal ?? code}): ${stderr.trim()}`)),
    );
  });
  return taken.finally(() => clearTimeout(notice));
}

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
  return { held: true, release: () => (released ??= release()) };
}
