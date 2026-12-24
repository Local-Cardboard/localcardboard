import { execFileSync, spawnSync } from "node:child_process";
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
}

/** @internal Exported for tests. */
export function resolveCargoPlan(
  env: Record<string, string | undefined>,
  gitCommonDir: string | undefined,
  cpus: number,
): CargoPlan {
  const next: Record<string, string | undefined> = { ...env };
  let sharedTargetDir: string | undefined;
  const isCi = Boolean(env.CI && env.CI !== "0" && env.CI !== "false");

  // Share compiled Cargo dependencies across linked worktrees of the same clone,
  // avoiding repeated 1+ GB cold builds per worktree while Cargo's own lock serializes
  // concurrent builds. Leave CI and explicit CARGO_TARGET_DIR untouched.
  if (!isCi && !env.CARGO_TARGET_DIR && gitCommonDir) {
    sharedTargetDir = join(gitCommonDir, "lcb-cargo-target");
    next.CARGO_TARGET_DIR = sharedTargetDir;
  }

  // Cap local Cargo parallelism so a Rust compile doesn't starve other agents or tests.
  if (!isCi && !env.CARGO_BUILD_JOBS) {
    next.CARGO_BUILD_JOBS = String(Math.min(MAX_LOCAL_JOBS, Math.max(1, cpus)));
  }

  return { env: next, sharedTargetDir };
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

function runCargo(subcommand: string, extraArgs: string[]): number {
  const baseArgs =
    subcommand === "build"
      ? ["build", "--manifest-path", "searchd/Cargo.toml", "--release", ...extraArgs]
      : ["test", "--manifest-path", "searchd/Cargo.toml", ...extraArgs];

  const plan = resolveCargoPlan(process.env, findGitCommonDir(API_ROOT), availableParallelism());
  const ran = spawnSync("cargo", baseArgs, {
    cwd: API_ROOT,
    env: { ...process.env, ...plan.env },
    stdio: "inherit",
  });
  if (ran.error) {
    console.error(`cargo-searchd: ${ran.error.message}`);
    return 1;
  }
  if (ran.status !== 0) return ran.status ?? 1;

  // Keep an isolated lcb-search binary inside this worktree's searchd/target/release so
  // concurrent worktrees never overwrite each other's test/serve binary.
  if (subcommand === "build" && plan.sharedTargetDir) {
    const built = join(plan.sharedTargetDir, "release", "lcb-search");
    const destination = join(LOCAL_TARGET, "release", "lcb-search");
    if (existsSync(built) && resolve(built) !== resolve(destination)) {
      installBinaryAtomically(built, destination);
    }
  }

  return 0;
}

if (import.meta.main) {
  const [subcommand, ...rest] = process.argv.slice(2);
  if (subcommand !== "build" && subcommand !== "test") {
    console.error("Usage: node src/tools/cargo-searchd.ts <build|test> [cargo args...]");
    process.exitCode = 2;
  } else {
    process.exitCode = runCargo(subcommand, rest);
  }
}
