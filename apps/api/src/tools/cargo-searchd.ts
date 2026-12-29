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
import { basename, dirname, join, resolve } from "node:path";

const MAX_LOCAL_JOBS = 8;
const API_ROOT = resolve(import.meta.dirname, "../..");
const PACKAGE_NAME = "lcb-search";
// Local linked worktrees iterate on `lcb-search` far more often than they need thin LTO and a
// single codegen unit. Keeping opt-level=2 without cross-crate LTO and with incremental
// compilation cuts crate rebuilds ~4x and 1-file edit rebuilds >50x while staying isolated from
// plain-clone and CI full-release builds (override with LCB_SEARCHD_FULL_RELEASE=1 or
// CARGO_PROFILE_RELEASE_*).
const FAST_LOCAL_RELEASE_ENV: Readonly<Record<string, string>> = {
  CARGO_PROFILE_RELEASE_OPT_LEVEL: "2",
  CARGO_PROFILE_RELEASE_LTO: "false",
  CARGO_PROFILE_RELEASE_CODEGEN_UNITS: "16",
  CARGO_PROFILE_RELEASE_INCREMENTAL: "true",
};
// About 6 MB each.
const MAX_SAVED_BUILDS = 20;
const SAVED_BUILD_FILE = /^[0-9a-f]{64}-[0-9a-f]{64}$/;
const BUILD_ENV_VAR = /^(CARGO|RUST|CC|CXX|CFLAGS|CPPFLAGS|CXXFLAGS|LDFLAGS|LD|AR)/;
const NON_BUILD_ENV_VAR =
  /^(?:CARGO_BUILD_JOBS|CARGO_TARGET_DIR|CARGO_BUILD_TARGET_DIR|CARGO_LOG|CARGO_TERM_.*|CARGO_NET_.*|CARGO_HTTP_.*|RUST_BACKTRACE|RUST_LIB_BACKTRACE|RUST_LOG|RUST_LOG_STYLE|RUST_TEST_.*|RUSTDOC.*)$/;
const CACHEABLE_BUILD_ARGS = new Set(["--locked", "--quiet", "-q"]);
let stagedCounter = 0;

/** @internal Exported for tests. */
export function isBuildEnvVar(name: string): boolean {
  return BUILD_ENV_VAR.test(name) && !NON_BUILD_ENV_VAR.test(name);
}

/** @internal Exported for tests. */
export function isCacheableBuildArgs(extraArgs: readonly string[]): boolean {
  return extraArgs.every((arg) => CACHEABLE_BUILD_ARGS.has(arg));
}

/** @internal Exported for tests. */
export interface CargoPlan {
  env: Record<string, string | undefined>;
  sharedTargetDir?: string;
  copyReleaseBinary: boolean;
  fastLocalRelease: boolean;
}

function isTruthyEnv(value: string | undefined): boolean {
  return Boolean(value && value !== "0" && value !== "false");
}

function hasReleaseProfileOverride(env: Record<string, string | undefined>): boolean {
  return Object.entries(env).some(
    ([name, value]) =>
      value !== undefined &&
      (name.startsWith("CARGO_PROFILE_RELEASE_") ||
        name === "CARGO_INCREMENTAL" ||
        name === "CARGO_BUILD_INCREMENTAL"),
  );
}

function hasCustomTargetDir(env: Record<string, string | undefined>): boolean {
  return Boolean(env.CARGO_TARGET_DIR || env.CARGO_BUILD_TARGET_DIR);
}

function cargoConfigPaths(apiRoot: string, env: Record<string, string | undefined>): string[] {
  const paths: string[] = [];
  for (let folder = resolve(apiRoot); ; folder = dirname(folder)) {
    paths.push(join(folder, ".cargo/config.toml"), join(folder, ".cargo/config"));
    if (folder === dirname(folder)) break;
  }
  const cargoHome = env.CARGO_HOME ?? join(homedir(), ".cargo");
  paths.push(join(cargoHome, "config.toml"), join(cargoHome, "config"));
  return paths;
}

function decodeTomlBasicString(raw: string): string {
  // Handle TOML \xHH (2-hex) and \UXXXXXXXX (8-hex) escapes before JSON.parse handles \uXXXX and standard escapes.
  const normalized = raw
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) => `\\u00${hex}`)
    .replace(/\\U([0-9a-fA-F]{8})/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : "";
    });
  try {
    return JSON.parse(normalized) as string;
  } catch {
    return raw.slice(1, -1);
  }
}

function normalizeTomlKey(segment: string): string {
  const trimmed = segment.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return decodeTomlBasicString(trimmed);
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitDottedKey(key: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < key.length; i++) {
    const ch = key[i]!;
    if (quote) {
      current += ch;
      if (ch === "\\" && quote === '"' && i + 1 < key.length) {
        current += key[++i]!;
      } else if (ch === quote) {
        quote = undefined;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === ".") {
      parts.push(normalizeTomlKey(current));
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(normalizeTomlKey(current));
  return parts;
}

/** @internal Exported for tests. */
export interface CargoConfigFlags {
  hasInclude: boolean;
  hasReleaseProfile: boolean;
  hasCustomOutput: boolean;
}

/** @internal Exported for tests. */
export function inspectCargoConfig(content: string): CargoConfigFlags {
  let hasInclude = false;
  let hasReleaseProfile = false;
  let hasCustomOutput = false;
  let currentTable: string[] = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const header = /^\[{1,2}\s*([^\]]+?)\s*\]{1,2}/.exec(line);
    if (header) {
      currentTable = splitDottedKey(header[1]!);
      if (currentTable.length === 1 && currentTable[0] === "include") hasInclude = true;
      if (currentTable[0] === "profile" && currentTable[1] === "release") hasReleaseProfile = true;
      if (
        currentTable[0] === "build" &&
        (currentTable[1] === "target" || currentTable[1] === "target-dir")
      ) {
        hasCustomOutput = true;
      }
      continue;
    }
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const parts = splitDottedKey(line.slice(0, eq));
    if (parts.length === 0) continue;
    const full = [...currentTable, ...parts];
    if (currentTable.length === 0 && parts.length === 1 && parts[0] === "include") {
      hasInclude = true;
    }
    if (full[0] === "profile" && (full.length === 1 || full[1] === "release")) {
      hasReleaseProfile = true;
    }
    if (
      full[0] === "build" &&
      (full.length === 1 || full[1] === "target" || full[1] === "target-dir")
    ) {
      hasCustomOutput = true;
    }
  }

  return { hasInclude, hasReleaseProfile, hasCustomOutput };
}

/** @internal Exported for tests. */
export function configHasInclude(content: string): boolean {
  return inspectCargoConfig(content).hasInclude;
}

/** @internal Exported for tests. */
export function configDefinesReleaseProfile(content: string): boolean {
  return inspectCargoConfig(content).hasReleaseProfile;
}

function inspectCargoConfigFiles(
  apiRoot: string,
  env: Record<string, string | undefined>,
): CargoConfigFlags {
  const combined: CargoConfigFlags = {
    hasInclude: false,
    hasReleaseProfile: false,
    hasCustomOutput: false,
  };
  for (const path of cargoConfigPaths(apiRoot, env)) {
    if (!existsSync(path)) continue;
    try {
      const flags = inspectCargoConfig(readFileSync(path, "utf8"));
      if (flags.hasInclude) {
        // Included files can override any Cargo setting; fail safe across all flags.
        return { hasInclude: true, hasReleaseProfile: true, hasCustomOutput: true };
      }
      if (flags.hasReleaseProfile) combined.hasReleaseProfile = true;
      if (flags.hasCustomOutput) combined.hasCustomOutput = true;
    } catch {
      return { hasInclude: true, hasReleaseProfile: true, hasCustomOutput: true };
    }
  }
  return combined;
}

function inspectCliConfigArgs(extraArgs: readonly string[]): CargoConfigFlags {
  const combined: CargoConfigFlags = {
    hasInclude: false,
    hasReleaseProfile: false,
    hasCustomOutput: false,
  };
  for (let i = 0; i < extraArgs.length; i++) {
    const arg = extraArgs[i]!;
    if (arg === "--") break;
    let value: string | undefined;
    if (arg === "--config") value = extraArgs[++i];
    else if (arg.startsWith("--config=")) value = arg.slice("--config=".length);
    if (!value) continue;
    // `--config <path>` (without `=`) loads an external TOML file; conservatively disable overrides.
    if (!value.includes("=")) {
      return { hasInclude: true, hasReleaseProfile: true, hasCustomOutput: true };
    }
    const flags = inspectCargoConfig(value);
    if (flags.hasInclude) {
      return { hasInclude: true, hasReleaseProfile: true, hasCustomOutput: true };
    }
    if (flags.hasReleaseProfile) combined.hasReleaseProfile = true;
    if (flags.hasCustomOutput) combined.hasCustomOutput = true;
  }
  return combined;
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
  linked = false,
  configFlags: Partial<CargoConfigFlags> = {},
): CargoPlan {
  const next: Record<string, string | undefined> = { ...env };
  let sharedTargetDir: string | undefined;
  const isCi = isTruthyEnv(env.CI);
  const cliConfig = inspectCliConfigArgs(extraArgs);
  const customOutput =
    hasCustomOutputArg(extraArgs) ||
    Boolean(env.CARGO_BUILD_TARGET) ||
    Boolean(configFlags.hasCustomOutput) ||
    cliConfig.hasCustomOutput;
  const customTargetDir = hasCustomTargetDir(env);
  const fastLocalRelease =
    subcommand === "build" &&
    linked &&
    !isCi &&
    !customOutput &&
    !customTargetDir &&
    !isTruthyEnv(env.LCB_SEARCHD_FULL_RELEASE) &&
    !hasReleaseProfileOverride(env) &&
    !configFlags.hasReleaseProfile &&
    !configFlags.hasInclude &&
    !cliConfig.hasReleaseProfile &&
    !cliConfig.hasInclude;

  if (fastLocalRelease) {
    Object.assign(next, FAST_LOCAL_RELEASE_ENV);
  }

  // Share compiled Cargo dependencies across worktrees for standard builds and tests, avoiding
  // repeated cold dependency compiles per worktree. Fast local release, full release, and test
  // use separate shared target directories so locks and profiles stay independent; custom
  // target/profile builds, CI, and explicit CARGO_TARGET_DIR/CARGO_BUILD_TARGET_DIR stay untouched.
  if (!isCi && !customTargetDir && !customOutput && gitCommonDir) {
    const targetName =
      subcommand === "test"
        ? "lcb-cargo-test-target"
        : fastLocalRelease
          ? "lcb-cargo-fast-release-target"
          : "lcb-cargo-target";
    sharedTargetDir = join(gitCommonDir, targetName);
    next.CARGO_TARGET_DIR = sharedTargetDir;
  }

  // Cap local Cargo parallelism so a Rust compile doesn't starve other agents or tests.
  if (!isCi && !env.CARGO_BUILD_JOBS) {
    next.CARGO_BUILD_JOBS = String(Math.min(MAX_LOCAL_JOBS, Math.max(1, cpus)));
  }

  return {
    env: next,
    sharedTargetDir,
    copyReleaseBinary: subcommand === "build" && Boolean(sharedTargetDir),
    fastLocalRelease,
  };
}

/** The .git folder all worktrees share, and whether this checkout is a linked worktree. */
function findGitFolder(cwd: string): { common?: string; linked: boolean } {
  try {
    const [common, own] = execFileSync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir", "--git-dir"],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).split("\n");
    return { common: common || undefined, linked: Boolean(common && own && common !== own) };
  } catch {
    return { linked: false };
  }
}

/** @internal Exported for tests. */
export function installBinaryAtomically(source: string, destination: string): void {
  mkdirSync(dirname(destination), { recursive: true });
  const staged = `${destination}.tmp.${process.pid}.${++stagedCounter}`;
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
  /** When each file last changed, which also shows an edit that was undone again. */
  changed: string;
}

// All that decides what a plain release build makes: the crate's files as they are now (committed
// or not), the compiler, and Cargo's settings. Paths are relative, so worktrees share a key.
// It doesn't cover the system's linker and libraries: after upgrading those, delete the saved builds.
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
    const settings = cargoConfigPaths(apiRoot, env);
    // Cargo's `include` directive pulls in external config files outside our hash; skip saving or
    // reusing builds when any applicable Cargo config file uses `include`.
    for (const path of settings) {
      if (existsSync(path) && configHasInclude(readFileSync(path, "utf8"))) return undefined;
    }
    const paths = [...settings, ...names.map((name) => join(crate, name))];
    // Read before the contents, so an edit between the two shows up as a change later.
    const changed = paths.map((path) =>
      String(statSync(path, { bigint: true, throwIfNoEntry: false })?.ctimeNs),
    );
    const variables = Object.entries(env)
      .filter(([name, value]) => value !== undefined && isBuildEnvVar(name))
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
      changed: changed.join(" "),
    };
  } catch {
    return undefined;
  }
}

function isEnoent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

function touch(path: string): void {
  const now = new Date();
  utimesSync(path, now, now);
}

// A saved build is named <key>-<its own hash>, so one cut short by a crash is never used. The .tmp
// file such a crash leaves is never deleted.
function savedBuild(folder: string, key: string): string | undefined {
  let entries: string[];
  try {
    entries = readdirSync(folder);
  } catch (error) {
    if (isEnoent(error)) return undefined;
    throw error;
  }
  const prefix = `${key}-`;
  for (const name of entries) {
    if (!name.startsWith(prefix) || !SAVED_BUILD_FILE.test(name)) continue;
    const path = join(folder, name);
    try {
      if (name !== `${key}-${hash("sha256", readFileSync(path))}`) {
        rmSync(path, { force: true });
        continue;
      }
      touch(path);
      return path;
    } catch {
      // Another worktree's build removed it as the oldest.
    }
  }
  return undefined;
}

function installSavedBuild(
  folder: string,
  key: string,
  destination: string,
  install: (source: string, dest: string) => void,
): string | undefined {
  const saved = savedBuild(folder, key);
  if (!saved) return undefined;
  try {
    install(saved, destination);
    return saved;
  } catch (error) {
    // Another worktree's build may have evicted the file between selection and copy.
    if (isEnoent(error)) return undefined;
    throw error;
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

/** @internal Exported for tests. */
export function evictOldSavedBuilds(
  folder: string,
  keepPath?: string,
  maxSavedBuilds = MAX_SAVED_BUILDS,
  stat: (path: string) => { mtimeMs: number } | undefined = (path) =>
    statSync(path, { throwIfNoEntry: false }),
): void {
  const byAge = readdirSync(folder)
    .filter((name) => SAVED_BUILD_FILE.test(name))
    .map((name) => join(folder, name))
    .flatMap((path) => {
      const entry = stat(path);
      return entry ? [{ path, used: entry.mtimeMs }] : [];
    })
    .sort((a, b) => {
      if (a.path === keepPath) return -1;
      if (b.path === keepPath) return 1;
      return b.used - a.used;
    });
  for (const { path } of byAge.slice(maxSavedBuilds)) rmSync(path, { force: true });
}

function saveBuild(folder: string, built: string, inputs: BuildInputs, apiRoot: string): void {
  // A file from outside the crate, or the worktree's own path in the binary, isn't in the key.
  if (!builtFrom(`${built}.d`).every((path) => inputs.files.has(path))) return;
  const binary = readFileSync(built);
  if (binary.includes(realpathSync(apiRoot))) return;
  const savedPath = join(folder, `${inputs.key}-${hash("sha256", binary)}`);
  installBinaryAtomically(built, savedPath);
  evictOldSavedBuilds(folder, savedPath);
}

/** @internal Exported for tests. */
export interface BuildLock {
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

function hasMessageFormatArg(extraArgs: readonly string[]): boolean {
  for (const arg of extraArgs) {
    if (arg === "--") break;
    if (arg === "--message-format" || arg.startsWith("--message-format=")) return true;
  }
  return false;
}

function isNativeReleaseExecutable(executable: string): boolean {
  const profileDir = dirname(executable);
  if (basename(profileDir) !== "release") return false;
  // Native builds live directly at <target-dir>/release/<bin>, whereas cross-target builds live at
  // <target-dir>/<triple>/release/<bin> (one directory below <target-dir>/.rustc_info.json).
  const targetDir = dirname(profileDir);
  return existsSync(join(targetDir, ".rustc_info.json"));
}

function spawnCargoForExecutable(
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
): Promise<{ status: number; executable?: string }> {
  return new Promise((resolveExit) => {
    const child = spawn("cargo", [...args, "--message-format=json-render-diagnostics"], {
      cwd,
      env: env as NodeJS.ProcessEnv,
      stdio: ["inherit", "pipe", "inherit"],
    });
    let stdout = "";
    let executable: string | undefined;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      let newline = stdout.indexOf("\n");
      while (newline !== -1) {
        const line = stdout.slice(0, newline).trim();
        stdout = stdout.slice(newline + 1);
        newline = stdout.indexOf("\n");
        if (!line.startsWith("{")) continue;
        try {
          const message = JSON.parse(line) as {
            reason?: string;
            executable?: string | null;
            target?: { name?: string; kind?: string[] };
          };
          if (
            message.reason === "compiler-artifact" &&
            message.target?.name === PACKAGE_NAME &&
            message.target.kind?.includes("bin") &&
            typeof message.executable === "string"
          ) {
            executable = message.executable;
          }
        } catch {
          // Ignore non-JSON lines.
        }
      }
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
      resolveExit({ status: 1 });
    });
    child.on("close", (code, signal) => {
      cleanup();
      const tail = stdout.trim();
      if (tail.startsWith("{")) {
        try {
          const message = JSON.parse(tail) as {
            reason?: string;
            executable?: string | null;
            target?: { name?: string; kind?: string[] };
          };
          if (
            message.reason === "compiler-artifact" &&
            message.target?.name === PACKAGE_NAME &&
            message.target.kind?.includes("bin") &&
            typeof message.executable === "string"
          ) {
            executable = message.executable;
          }
        } catch {
          // Ignore trailing non-JSON text.
        }
      }
      resolveExit({ status: signal ? 128 : (code ?? 1), executable });
    });
  });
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
  options: {
    apiRoot?: string;
    env?: Record<string, string | undefined>;
    installBinary?: (source: string, destination: string) => void;
    acquireLock?: (lockPath: string) => Promise<BuildLock>;
  } = {},
): Promise<number> {
  const apiRoot = options.apiRoot ?? API_ROOT;
  const baseEnv = options.env ?? process.env;
  const installBinary = options.installBinary ?? installBinaryAtomically;
  const acquireLock = options.acquireLock ?? acquireBuildLock;
  const localTarget = join(apiRoot, "searchd", "target");
  const destination = join(localTarget, "release", PACKAGE_NAME);
  const baseArgs =
    subcommand === "build"
      ? ["build", "--manifest-path", "searchd/Cargo.toml", "--release", ...extraArgs]
      : ["test", "--manifest-path", "searchd/Cargo.toml", ...extraArgs];

  const { common: gitCommonDir, linked } = findGitFolder(apiRoot);
  const configFlags = inspectCargoConfigFiles(apiRoot, baseEnv);
  const plan = resolveCargoPlan(
    baseEnv,
    gitCommonDir,
    availableParallelism(),
    extraArgs,
    subcommand,
    linked,
    configFlags,
  );

  // Most worktrees hold a crate some other worktree has built already. Only linked worktrees save
  // builds or use saved ones, as a server runs what a plain clone builds. Only a plain build (with
  // optional flags like --locked or --quiet that cannot change the binary) is saved, as arguments
  // such as --features make another binary.
  const builds = gitCommonDir && join(gitCommonDir, "lcb-search-builds");
  const reusable = linked && plan.copyReleaseBinary && isCacheableBuildArgs(extraArgs);
  const quiet = extraArgs.includes("--quiet") || extraArgs.includes("-q");
  const copySaved = (key: string): boolean => {
    if (!builds) return false;
    const saved = installSavedBuild(builds, key, destination, installBinary);
    if (!saved) return false;
    if (!quiet) {
      console.log(
        `cargo-searchd: this crate is already built. Copied ${PACKAGE_NAME} from ${saved}`,
      );
    }
    return true;
  };
  let inputs = reusable ? buildInputs(apiRoot, plan.env) : undefined;
  if (inputs && copySaved(inputs.key)) return 0;

  // Hold a shared lock across clean, build/test, and copying `lcb-search` into this worktree so
  // another worktree cannot reuse stale artifacts or race on the shared Cargo target directory.
  let lock: BuildLock = NO_LOCK;
  let effectiveEnv = plan.env;
  let usingSharedTarget = Boolean(plan.sharedTargetDir);
  let shouldCopy = subcommand === "build" && plan.copyReleaseBinary && usingSharedTarget;
  if (usingSharedTarget && plan.sharedTargetDir) {
    lock = await acquireLock(`${plan.sharedTargetDir}.lock`);
    if (!lock.held) {
      // Without flock (e.g. macOS), run directly in this worktree's target dir so
      // concurrent worktrees can never race on shared artifacts.
      const { CARGO_TARGET_DIR: _ignored, ...localEnv } = plan.env;
      effectiveEnv = localEnv;
      usingSharedTarget = false;
      shouldCopy = false;
    }
  }

  let compiledAfresh = false;
  try {
    if (lock.held && builds && reusable) {
      // Re-check under the lock: another worktree may have just finished building and saving
      // this exact crate while we waited.
      inputs = buildInputs(apiRoot, plan.env);
      if (inputs && copySaved(inputs.key)) return 0;
    }

    const built =
      shouldCopy && plan.sharedTargetDir
        ? join(plan.sharedTargetDir, "release", PACKAGE_NAME)
        : undefined;
    const markerPath =
      usingSharedTarget && plan.sharedTargetDir
        ? join(plan.sharedTargetDir, ".lcb-last-worktree")
        : undefined;
    const currentWorktree = realpathSync(apiRoot);

    if (usingSharedTarget && plan.sharedTargetDir && markerPath) {
      // Cargo judges crate freshness by mtime across worktrees sharing CARGO_TARGET_DIR.
      // Record which worktree last built in the shared target: skip `cargo clean` when the
      // same worktree rebuilds/retests (avoiding unnecessary rebuilds on unchanged sources),
      // and clean only `lcb-search` when switching worktrees (or when a release build's binary
      // is missing) so compiled dependencies stay cached.
      const lastWorktree = existsSync(markerPath)
        ? readFileSync(markerPath, "utf8").trim()
        : undefined;
      const missingReleaseBinary = Boolean(built && !existsSync(built));
      if (lastWorktree !== currentWorktree || missingReleaseBinary) {
        rmSync(markerPath, { force: true });
        const cleanProfile =
          subcommand === "build" || extraArgs.includes("--release") ? ["--release"] : [];
        const cleaned = await spawnCargo(
          ["clean", "--manifest-path", "searchd/Cargo.toml", ...cleanProfile, "-p", PACKAGE_NAME],
          effectiveEnv,
          apiRoot,
        );
        if (cleaned !== 0) return cleaned;
        compiledAfresh = true;
      }
    }

    const inspectConfiguredBinary =
      subcommand === "build" &&
      !shouldCopy &&
      !isTruthyEnv(baseEnv.CI) &&
      !hasCustomOutputArg(extraArgs) &&
      !hasMessageFormatArg(extraArgs) &&
      !hasCustomTargetDir(baseEnv) &&
      !baseEnv.CARGO_BUILD_TARGET &&
      (configFlags.hasCustomOutput || inspectCliConfigArgs(extraArgs).hasCustomOutput);

    let status: number;
    let configuredExecutable: string | undefined;
    if (inspectConfiguredBinary) {
      const result = await spawnCargoForExecutable(baseArgs, effectiveEnv, apiRoot);
      status = result.status;
      configuredExecutable = result.executable;
    } else {
      status = await spawnCargo(baseArgs, effectiveEnv, apiRoot);
    }
    if (status !== 0) return status;

    if (
      configuredExecutable &&
      existsSync(configuredExecutable) &&
      isNativeReleaseExecutable(configuredExecutable) &&
      (!existsSync(destination) || realpathSync(configuredExecutable) !== realpathSync(destination))
    ) {
      installBinary(configuredExecutable, destination);
    }

    if (usingSharedTarget && markerPath && compiledAfresh) {
      writeFileSync(markerPath, `${currentWorktree}\n`);
    }

    if (shouldCopy && plan.sharedTargetDir && built) {
      if (!existsSync(built)) {
        console.error(`cargo-searchd: expected built binary at ${built}`);
        return 1;
      }
      installBinary(built, destination);
      // Without the clean above, Cargo can take a file with an old date for one it has compiled,
      // and an outdated binary would reach every worktree. Nor is a build saved if a file changed
      // while Cargo was reading it, even if it was changed back.
      const after = compiledAfresh && inputs ? buildInputs(apiRoot, plan.env) : undefined;
      if (builds && inputs && after?.key === inputs.key && after.changed === inputs.changed) {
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
