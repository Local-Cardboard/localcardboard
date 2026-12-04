import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";

// A lock every process this account runs shares, in every worktree: flock(1) on a file
// outside tmpdir(), as each Antigravity session has a TMPDIR of its own. A shell under
// flock holds it, reading a pipe from the process that took it, so the kernel frees the
// lock when that process ends, killed included: the pipe closes, the read returns, and
// the shell and flock exit. A process waiting for it waits in flock.

/** @internal Only lock tests use this probe to skip on hosts without flock (LCB-219). */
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

export function heavyRunLockPath(): string {
  return process.env.HEAVY_RUN_LOCK_FILE || HEAVY_RUN_LOCK;
}

// Adds how far the run holding the lock is, and when it should end, to what the lock
// file says of it (progressNote), for a run waiting for it to print, and for a thread
// that reads the file (LOC-178).
type NoteProgress = (progress: string) => void;

interface HeavyRunLock extends MachineLock {
  note: NoteProgress;
}

// Waits for any other heavy run to end, saying on stderr which one it waits for, then
// holds the lock until this process exits.
export async function holdHeavyRunLock(run: string): Promise<NoteProgress> {
  const lock = await takeHeavyRunLock(run);
  lock.holdUntilExit();
  return lock.note;
}

// Waits for any other heavy run to end, saying on stderr which one it waits for, and
// takes the lock. The holder writes what it is into the lock file, for the next run to
// name. Holding it, a run also waits for any heavy run of older code, which takes no
// lock (LOC-186): `olderRuns` finds them, among this account's processes for the
// machine's lock, and none for a lock file a test names, so a test's run never waits
// for a real one.
export async function takeHeavyRunLock(
  run: string,
  { olderRuns, pollMs = 5_000 }: { olderRuns?: () => RunningProcess[]; pollMs?: number } = {},
): Promise<HeavyRunLock> {
  const lockPath = heavyRunLockPath();
  olderRuns ??=
    lockPath === HEAVY_RUN_LOCK ? () => unlockedHeavyRuns(runningProcesses()) : () => [];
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
  if (!lock.held) return { ...lock, note: () => {} };
  const holder = `${run} in ${process.cwd()}, since ${clockTime(new Date())}`;
  const named = new Set<number>();
  for (let older = olderRuns(); older.length > 0; older = olderRuns()) {
    for (const { pid, command } of older) {
      if (named.has(pid)) continue;
      named.add(pid);
      waited = true;
      process.stderr.write(
        `${run} waits for a heavy run of older code, which takes no heavy-run lock, to finish: pid ${pid}, ${command}${folderOf(pid)}\n`,
      );
    }
    const pids = older.map(({ pid }) => pid).join(", ");
    writeFileSync(lockPath, `${holder}, waiting for older code's heavy run, pid ${pids}\n`);
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  writeFileSync(lockPath, `${holder}\n`);
  if (waited) {
    const seconds = (performance.now() - asked) / 1000;
    const wait = seconds < 60 ? `${Math.round(seconds)} s` : `${(seconds / 60).toFixed(1)} min`;
    process.stderr.write(`${run} starts, after ${wait} waiting\n`);
  }
  let held = true;
  return {
    ...lock,
    release: () => {
      held = false;
      return lock.release();
    },
    // Once the lock is let go, the file is the next holder's.
    note: (progress) => {
      if (held) writeFileSync(lockPath, `${holder}, ${progress}\n`);
    },
  };
}

// "640 of 1,682 units of work done, ends about 3:14 PM": the end at the pace since
// `startedAt`.
export function progressNote(
  done: number,
  total: number,
  unit: string,
  startedAt: number,
  now = Date.now(),
): string {
  const count = `${done.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} ${unit} done`;
  if (done === 0) return count;
  const ends = now + ((now - startedAt) / done) * (total - done);
  return `${count}, ends about ${clockTime(new Date(ends))}`;
}

function clockTime(date: Date): string {
  return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

// A process of this account, as /proc shows it.
export interface RunningProcess {
  pid: number;
  ppid: number;
  // Its arguments, joined with spaces.
  command: string;
}

// This account's processes; none where there is no /proc (macOS).
export function runningProcesses(): RunningProcess[] {
  let entries: string[];
  try {
    entries = readdirSync("/proc");
  } catch {
    return [];
  }
  const uid = process.getuid?.();
  const found: RunningProcess[] = [];
  for (const entry of entries.filter((name) => /^\d+$/.test(name))) {
    try {
      if (statSync(`/proc/${entry}`).uid !== uid) continue;
      const args = readFileSync(`/proc/${entry}/cmdline`, "utf8").split("\0");
      // After the name in brackets come the state, then the parent's pid.
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[1]);
      found.push({ pid: Number(entry), ppid, command: args.filter(Boolean).join(" ") });
    } catch (error) {
      // The process ended while being read.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "EACCES" && code !== "EPERM" && code !== "ESRCH") {
        throw error;
      }
    }
  }
  return found;
}

// A deep proof or bench:suggest, as its command line reads in any checkout: the launcher,
// or the .ts tsx ran before there was one, with --deep, and suggest-bench.ts. A proof
// with --check-record, --inputs-hash or --text takes no lock and ends in a moment.
const DEEP_PROOF = /prove-search-text\.(mjs|ts)\b.*\s--deep\b/;
const QUICK_PROOF = /\s--(check-record|inputs-hash|text)\b/;
const BENCH = /suggest-bench\.ts\b/;
// acquireMachineLock's flock on a heavy-run lock, held or waited in.
const LOCK_HOLDER = /^flock \S*heavy-run\.lock sh -c /;

function isHeavyRun(command: string): boolean {
  return BENCH.test(command) || (DEEP_PROOF.test(command) && !QUICK_PROOF.test(command));
}

// The heavy runs among the processes that take no heavy-run lock, as code from before
// decision 140 doesn't: those with no flock on a heavy-run lock below them. A run of
// newer code is listed only until it asks for the lock, a moment after it starts. Of a
// run's processes (its shell, tsx, node) the first is listed; `self` and the processes
// above it never are.
export function unlockedHeavyRuns(
  processes: readonly RunningProcess[],
  self = process.pid,
): RunningProcess[] {
  const parentOf = new Map(processes.map(({ pid, ppid }) => [pid, ppid]));
  const takesTheLock = new Set<number>();
  const withParents = (pid: number) => {
    for (let at: number | undefined = pid; at !== undefined && !takesTheLock.has(at);) {
      takesTheLock.add(at);
      at = parentOf.get(at);
    }
  };
  withParents(self);
  for (const { pid, command } of processes) if (LOCK_HOLDER.test(command)) withParents(pid);
  const unlocked = processes.filter(
    ({ pid, command }) => !takesTheLock.has(pid) && isHeavyRun(command),
  );
  const listed = new Set(unlocked.map(({ pid }) => pid));
  return unlocked.filter(({ ppid }) => !listed.has(ppid));
}

// " in <the folder the process runs in>", or nothing when it can't be read.
export function folderOf(pid: number): string {
  try {
    return ` in ${readlinkSync(`/proc/${pid}/cwd`)}`;
  } catch {
    return "";
  }
}

// What the lock file says holds it, or nothing when it can't be read.
export function holderOf(lockPath: string): string {
  try {
    return readFileSync(lockPath, "utf8").trim();
  } catch {
    return "";
  }
}
