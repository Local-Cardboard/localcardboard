import { spawnSync } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { folderOf, heavyRunLockPath, runningProcesses, unlockedHeavyRuns } from "./machine-lock";

const IDLE = "Heavy-run lock idle.";
const LOCK_CONFLICT = 200;

function lockStatus(lockPath: string): string {
  let fd: number;
  try {
    fd = openSync(lockPath, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return IDLE;
    throw error;
  }

  try {
    if (!fstatSync(fd).isFile()) throw new Error("expected a regular lock file");
    // An open descriptor avoids creating the file. Shared probes can overlap while
    // a heavy run's exclusive lock still produces a distinct conflict exit code.
    const probe = spawnSync("flock", ["-sn", "-E", String(LOCK_CONFLICT), "3"], {
      stdio: ["ignore", "ignore", "pipe", fd],
      encoding: "utf8",
    });
    if (probe.error) throw probe.error;
    if (probe.status === 0) return IDLE;
    if (probe.status === LOCK_CONFLICT) {
      const holder = readFileSync(fd, "utf8").trim();
      return `Heavy-run lock held: ${holder || "holder has not reported its status"}`;
    }
    throw new Error(probe.stderr.trim() || `flock ended (${probe.signal ?? probe.status})`);
  } finally {
    closeSync(fd);
  }
}

const lockPath = heavyRunLockPath();
try {
  process.stdout.write(`${lockStatus(lockPath)}\n`);
} catch (error) {
  process.stderr.write(`heavy-run: could not check ${lockPath}: ${error}\n`);
  process.exitCode = 1;
}

if (!process.env.HEAVY_RUN_LOCK_FILE) {
  for (const { pid, command } of unlockedHeavyRuns(runningProcesses())) {
    process.stdout.write(
      `Legacy heavy run without the lock: pid ${pid}, ${command}${folderOf(pid)}\n`,
    );
  }
}
