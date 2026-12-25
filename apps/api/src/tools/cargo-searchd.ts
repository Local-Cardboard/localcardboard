import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";

const MAX_LOCAL_JOBS = 8;
const API_ROOT = resolve(import.meta.dirname, "../..");
const LOCAL_TARGET = join(API_ROOT, "searchd", "target");

/** @internal Exported for tests. */
export interface CargoPlan {
  env: Record<string, string | undefined>;
  sharedTargetDir?: string;
  copyReleaseBinary: boolean;
}

function parseCargoOverrides(extraArgs: readonly string[]): {
  hasTargetDir: boolean;
  hasCustomOutput: boolean;
} {
  let hasTargetDir = false;
  let hasCustomOutput = false;
  for (const arg of extraArgs) {
    if (arg === "--") break;
    if (arg === "--target-dir" || arg.startsWith("--target-dir=")) {
      hasTargetDir = true;
      hasCustomOutput = true;
    } else if (
      arg === "--profile" ||
      arg.startsWith("--profile=") ||
      arg === "--target" ||
      arg.startsWith("--target=")
    ) {
      hasCustomOutput = true;
    }
  }
  return { hasTargetDir, hasCustomOutput };
}

/** @internal Exported for tests. */
export function resolveCargoPlan(
  env: Record<string, string | undefined>,
  gitCommonDir: string | undefined,
  cpus: number,
  extraArgs: readonly string[] = [],
): CargoPlan {
  const next: Record<string, string | undefined> = { ...env };
  let sharedTargetDir: string | undefined;
  const isCi = Boolean(env.CI && env.CI !== "0" && env.CI !== "false");
  const { hasTargetDir, hasCustomOutput } = parseCargoOverrides(extraArgs);

  // Share compiled Cargo dependencies across linked worktrees of the same clone,
  // avoiding repeated 1+ GB cold builds per worktree. Leave CI and explicit target
  // directory overrides (env or CLI) untouched.
  if (!isCi && !env.CARGO_TARGET_DIR && !hasTargetDir && gitCommonDir) {
    sharedTargetDir = join(gitCommonDir, "lcb-cargo-target");
    next.CARGO_TARGET_DIR = sharedTargetDir;
  }

  // Cap local Cargo parallelism so a Rust compile doesn't starve other agents or tests.
  if (!isCi && !env.CARGO_BUILD_JOBS) {
    next.CARGO_BUILD_JOBS = String(Math.min(MAX_LOCAL_JOBS, Math.max(1, cpus)));
  }

  return {
    env: next,
    sharedTargetDir,
    copyReleaseBinary: Boolean(sharedTargetDir) && !hasCustomOutput,
  };
}

function findGitCommonDir(cwd: string): string | undefined {
  try {
    const out = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out || undefined;
  } catch {
    return undefined;
  }
}

/** @internal Exported for tests. */
export function installBinaryAtomically(source: string, destination: string): void {
  mkdirSync(dirname(destination), { recursive: true });
  const staged = `${destination}.tmp.${process.pid}`;
  try {
    copyFileSync(source, staged);
    renameSync(staged, destination);
  } catch (error) {
    rmSync(staged, { force: true });
    throw error;
  }
}

interface BuildLock {
  held: boolean;
  release(): Promise<void>;
}

const NO_LOCK: BuildLock = { held: false, release: async () => {} };

/** @internal Exported for tests. */
export function acquireBuildLock(lockPath: string, flockBin = "flock"): Promise<BuildLock> {
  mkdirSync(dirname(lockPath), { recursive: true });
  // Detached so Ctrl+C on our process group does not drop the lock before cleanup finishes;
  // if this process dies (even SIGKILL), closing stdin ends the shell and frees the lock.
  const holder = spawn(flockBin, [lockPath, "sh", "-c", "echo ready; read -r _"], {
    detached: true,
  });
  return new Promise<BuildLock>((resolveLock, rejectLock) => {
    let stdout = "";
    let stderr = "";
    holder.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.startsWith("ready\n")) resolveLock(heldBy(holder));
    });
    holder.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    holder.on("error", (error: NodeJS.ErrnoException) =>
      error.code === "ENOENT" ? resolveLock(NO_LOCK) : rejectLock(error),
    );
    holder.on("close", (code, signal) =>
      rejectLock(new Error(`${flockBin} ${lockPath} ended (${signal ?? code}): ${stderr.trim()}`)),
    );
  });
}

function heldBy(holder: ChildProcessWithoutNullStreams): BuildLock {
  let released: Promise<void> | undefined;
  const release = () =>
    new Promise<void>((resolveRelease) => {
      if (holder.exitCode !== null || holder.signalCode !== null) return resolveRelease();
      const stuck = setTimeout(() => holder.kill("SIGKILL"), 5_000);
      holder.once("close", () => {
        clearTimeout(stuck);
        resolveRelease();
      });
      holder.stdin.end();
    });
  return { held: true, release: () => (released ??= release()) };
}

function spawnCargo(args: string[], env: Record<string, string | undefined>): Promise<number> {
  return new Promise((resolveExit) => {
    const child = spawn("cargo", args, {
      cwd: API_ROOT,
      env: { ...process.env, ...env },
      stdio: "inherit",
    });
    const forward = (signal: NodeJS.Signals) => {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    };
    const onInt = () => forward("SIGINT");
    const onTerm = () => forward("SIGTERM");
    process.on("SIGINT", onInt);
    process.on("SIGTERM", onTerm);
    const cleanup = () => {
      process.off("SIGINT", onInt);
      process.off("SIGTERM", onTerm);
    };
    child.on("error", (error) => {
      cleanup();
      console.error(`cargo-searchd: ${error.message}`);
      resolveExit(1);
    });
    child.on("close", (code, signal) => {
      cleanup();
      if (signal) resolveExit(128);
      else resolveExit(code ?? 1);
    });
  });
}

async function runCargo(subcommand: string, extraArgs: string[]): Promise<number> {
  const baseArgs =
    subcommand === "build"
      ? ["build", "--manifest-path", "searchd/Cargo.toml", "--release", ...extraArgs]
      : ["test", "--manifest-path", "searchd/Cargo.toml", ...extraArgs];

  const gitCommonDir = findGitCommonDir(API_ROOT);
  const plan = resolveCargoPlan(process.env, gitCommonDir, availableParallelism(), extraArgs);

  // Hold a shared lock across BOTH `cargo build` and copying `lcb-search` into this
  // worktree so another worktree's build cannot replace the shared binary before we copy it.
  let lock: BuildLock = NO_LOCK;
  let effectiveEnv = plan.env;
  let shouldCopy =
    subcommand === "build" && plan.copyReleaseBinary && Boolean(plan.sharedTargetDir);
  if (shouldCopy && plan.sharedTargetDir) {
    lock = await acquireBuildLock(`${plan.sharedTargetDir}.lock`);
    if (!lock.held) {
      // Without flock (e.g. macOS), build directly in this worktree's target dir so
      // concurrent builds can never race on a shared output binary.
      const { CARGO_TARGET_DIR: _ignored, ...localEnv } = plan.env;
      effectiveEnv = localEnv;
      shouldCopy = false;
    }
  }

  try {
    const status = await spawnCargo(baseArgs, effectiveEnv);
    if (status !== 0) return status;

    if (shouldCopy && plan.sharedTargetDir) {
      const built = join(plan.sharedTargetDir, "release", "lcb-search");
      const destination = join(LOCAL_TARGET, "release", "lcb-search");
      if (existsSync(built) && resolve(built) !== resolve(destination)) {
        installBinaryAtomically(built, destination);
      }
    }
    return 0;
  } finally {
    await lock.release();
  }
}

if (import.meta.main) {
  const [subcommand, ...rest] = process.argv.slice(2);
  if (subcommand !== "build" && subcommand !== "test") {
    console.error("Usage: node src/tools/cargo-searchd.ts <build|test> [cargo args...]");
    process.exitCode = 2;
  } else {
    process.exitCode = await runCargo(subcommand, rest);
  }
}
