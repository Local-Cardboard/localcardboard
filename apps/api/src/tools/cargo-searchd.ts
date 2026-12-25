import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from "node:child_process";
import { hash } from "node:crypto";
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const MAX_LOCAL_JOBS = 8;
const API_ROOT = resolve(import.meta.dirname, "../..");
const PACKAGE_NAME = "lcb-search";
// About 6 MB each.
const MAX_SAVED_BUILDS = 20;

/** @internal Exported for tests. */
export interface CargoPlan {
  env: Record<string, string | undefined>;
  sharedTargetDir?: string;
  copyReleaseBinary: boolean;
}

function hasCustomOutputArg(extraArgs: readonly string[]): boolean {
  for (const arg of extraArgs) {
    if (arg === "--") break;
    if (
      arg === "--target-dir" ||
      arg.startsWith("--target-dir=") ||
      arg === "--profile" ||
      arg.startsWith("--profile=") ||
      arg === "--target" ||
      arg.startsWith("--target=")
    ) {
      return true;
    }
  }
  return false;
}

/** @internal Exported for tests. */
export function resolveCargoPlan(
  env: Record<string, string | undefined>,
  gitCommonDir: string | undefined,
  cpus: number,
  extraArgs: readonly string[] = [],
  subcommand: "build" | "test" = "build",
): CargoPlan {
  const next: Record<string, string | undefined> = { ...env };
  let sharedTargetDir: string | undefined;
  const isCi = Boolean(env.CI && env.CI !== "0" && env.CI !== "false");
  const customOutput = hasCustomOutputArg(extraArgs) || Boolean(env.CARGO_BUILD_TARGET);

  // Share compiled Cargo dependencies across linked worktrees for standard release builds,
  // avoiding repeated 1+ GB cold builds per worktree. Keep `test` and custom target/profile
  // builds on the worktree's own target so binaries never collide across worktrees, and leave
  // CI / explicit CARGO_TARGET_DIR untouched.
  if (subcommand === "build" && !isCi && !env.CARGO_TARGET_DIR && !customOutput && gitCommonDir) {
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
    copyReleaseBinary: Boolean(sharedTargetDir),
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
    copyFileSync(source, staged, constants.COPYFILE_FICLONE);
    renameSync(staged, destination);
  } catch (error) {
    rmSync(staged, { force: true });
    throw error;
  }
}

interface BuildInputs {
  key: string;
  /** The crate's files the key covers, as absolute paths. */
  files: Set<string>;
}

// All that decides what a plain release build makes: the crate's files as they are now (committed
// or not), the compiler, and Cargo's settings. Paths are relative, so worktrees share a key.
function buildInputs(
  apiRoot: string,
  env: Record<string, string | undefined>,
): BuildInputs | undefined {
  const crate = join(realpathSync(apiRoot), "searchd");
  const read = (path: string) => (existsSync(path) ? hash("sha256", readFileSync(path)) : "none");
  const run = (command: string, args: string[], cwd: string) =>
    execFileSync(command, args, {
      cwd,
      env: env as NodeJS.ProcessEnv,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  try {
    const listed = run("git", ["ls-files", "-z", "-co", "--exclude-standard"], crate);
    const names = [...new Set(listed.split("\0"))]
      .filter((name) => name !== "" && !name.startsWith("target/"))
      .sort();
    const settings: string[] = [];
    for (let folder = resolve(apiRoot); ; folder = dirname(folder)) {
      settings.push(join(folder, ".cargo/config.toml"), join(folder, ".cargo/config"));
      if (folder === dirname(folder)) break;
    }
    const cargoHome = env.CARGO_HOME ?? join(homedir(), ".cargo");
    settings.push(join(cargoHome, "config.toml"), join(cargoHome, "config"));
    const variables = Object.entries(env)
      .filter(
        ([name]) =>
          /^(CARGO|RUST|CC|CXX|CFLAGS|CPPFLAGS|CXXFLAGS|LDFLAGS|LD|AR)/.test(name) &&
          name !== "CARGO_BUILD_JOBS" &&
          name !== "CARGO_TARGET_DIR",
      )
      .sort(([a], [b]) => (a < b ? -1 : 1));
    const inputs = [
      run("rustc", ["-vV"], apiRoot),
      variables,
      settings.map(read).filter((content) => content !== "none"),
      names.map((name) => [name, read(join(crate, name))]),
    ];
    return {
      key: hash("sha256", JSON.stringify(inputs)),
      files: new Set(names.map((name) => join(crate, name))),
    };
  } catch {
    return undefined;
  }
}

function touch(path: string): void {
  const now = new Date();
  utimesSync(path, now, now);
}

// A saved build is named <key>-<its own hash>, so one cut short by a crash is never used.
function savedBuild(folder: string, key: string): string | undefined {
  if (!existsSync(folder)) return undefined;
  const name = readdirSync(folder).find((entry) => entry.startsWith(`${key}-`));
  if (!name) return undefined;
  const path = join(folder, name);
  try {
    if (name !== `${key}-${hash("sha256", readFileSync(path))}`) {
      rmSync(path, { force: true });
      return undefined;
    }
    touch(path);
    return path;
  } catch {
    // Another worktree's build removed it as the oldest.
    return undefined;
  }
}

// Cargo's .d file: "<binary>: <source> <source>", with spaces in a path escaped.
function builtFrom(depFile: string): string[] {
  const [line = ""] = readFileSync(depFile, "utf8").split("\n");
  return line
    .slice(line.indexOf(": ") + 2)
    .split(/(?<!\\) /)
    .filter(Boolean)
    .map((path) => path.replaceAll("\\ ", " "));
}

function saveBuild(folder: string, built: string, inputs: BuildInputs, apiRoot: string): void {
  // A file from outside the crate, or the worktree's own path in the binary, isn't in the key.
  if (!builtFrom(`${built}.d`).every((path) => inputs.files.has(path))) return;
  const binary = readFileSync(built);
  if (binary.includes(realpathSync(apiRoot))) return;
  installBinaryAtomically(built, join(folder, `${inputs.key}-${hash("sha256", binary)}`));
  const byAge = readdirSync(folder)
    .map((name) => join(folder, name))
    .map((path) => ({ path, used: statSync(path).mtimeMs }))
    .sort((a, b) => b.used - a.used);
  for (const { path } of byAge.slice(MAX_SAVED_BUILDS)) rmSync(path, { force: true });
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

function spawnCargo(
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
): Promise<number> {
  return new Promise((resolveExit) => {
    const child = spawn("cargo", args, {
      cwd,
      env: env as NodeJS.ProcessEnv,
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

/** @internal Exported for tests. */
export async function runCargo(
  subcommand: "build" | "test",
  extraArgs: string[],
  options: { apiRoot?: string; env?: Record<string, string | undefined> } = {},
): Promise<number> {
  const apiRoot = options.apiRoot ?? API_ROOT;
  const baseEnv = options.env ?? process.env;
  const localTarget = join(apiRoot, "searchd", "target");
  const baseArgs =
    subcommand === "build"
      ? ["build", "--manifest-path", "searchd/Cargo.toml", "--release", ...extraArgs]
      : ["test", "--manifest-path", "searchd/Cargo.toml", ...extraArgs];

  const gitCommonDir = findGitCommonDir(apiRoot);
  const plan = resolveCargoPlan(
    baseEnv,
    gitCommonDir,
    availableParallelism(),
    extraArgs,
    subcommand,
  );

  // Most worktrees hold a crate some other worktree has built already. Only a plain build is
  // saved, as arguments such as --features make another binary.
  const builds = gitCommonDir && join(gitCommonDir, "lcb-search-builds");
  const reusable = plan.copyReleaseBinary && extraArgs.length === 0;
  const inputs = reusable ? buildInputs(apiRoot, baseEnv) : undefined;
  const saved = builds && inputs && savedBuild(builds, inputs.key);
  if (saved) {
    installBinaryAtomically(saved, join(localTarget, "release", PACKAGE_NAME));
    console.log(`cargo-searchd: this crate is already built. Copied ${PACKAGE_NAME} from ${saved}`);
    return 0;
  }

  // Hold a shared lock across clean, build, and copying `lcb-search` into this worktree so
  // another worktree cannot reuse stale artifacts or replace the shared binary before we copy it.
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

  let compiledAfresh = false;
  try {
    if (shouldCopy && plan.sharedTargetDir) {
      // Cargo judges crate freshness by mtime across worktrees sharing CARGO_TARGET_DIR.
      // Record which worktree last built in the shared target: skip `cargo clean` when the
      // same worktree rebuilds (avoiding ~40 s LTO rebuilds on unchanged sources), and clean
      // only `lcb-search` when switching worktrees so compiled dependencies stay cached.
      const markerPath = join(plan.sharedTargetDir, ".lcb-last-worktree");
      const currentWorktree = existsSync(apiRoot) ? realpathSync(apiRoot) : resolve(apiRoot);
      const lastWorktree = existsSync(markerPath)
        ? readFileSync(markerPath, "utf8").trim()
        : undefined;
      if (lastWorktree !== currentWorktree) {
        rmSync(markerPath, { force: true });
        const cleaned = await spawnCargo(
          ["clean", "--manifest-path", "searchd/Cargo.toml", "--release", "-p", PACKAGE_NAME],
          effectiveEnv,
          apiRoot,
        );
        if (cleaned !== 0) return cleaned;
        mkdirSync(plan.sharedTargetDir, { recursive: true });
        writeFileSync(markerPath, `${currentWorktree}\n`);
        compiledAfresh = true;
      }
    }

    const status = await spawnCargo(baseArgs, effectiveEnv, apiRoot);
    if (status !== 0) return status;

    if (shouldCopy && plan.sharedTargetDir) {
      const built = join(plan.sharedTargetDir, "release", PACKAGE_NAME);
      const destination = join(localTarget, "release", PACKAGE_NAME);
      if (!existsSync(built)) {
        console.error(`cargo-searchd: expected built binary at ${built}`);
        return 1;
      }
      if (resolve(built) !== resolve(destination)) {
        installBinaryAtomically(built, destination);
      }
      // Without the clean above, Cargo can take a file with an old date for one it has compiled,
      // and an outdated binary would reach every worktree. Nor is a build saved if a file changed
      // while Cargo was reading it.
      if (compiledAfresh && builds && inputs && buildInputs(apiRoot, baseEnv)?.key === inputs.key) {
        try {
          saveBuild(builds, built, inputs, apiRoot);
        } catch (error) {
          console.error(`cargo-searchd: built, but couldn't save the build: ${String(error)}`);
        }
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
