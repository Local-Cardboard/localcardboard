import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join, resolve } from "node:path";

const DEFAULT_ROOT = resolve(import.meta.dirname, "..");
const CACHE_DIR_NAME = "lcb-check-cache";
const MAX_RECEIPTS = 500;
const KEEP_RECEIPTS = 250;
// Lint reads the design tokens in it (apps/web/scripts/ds-tokens.ts).
const DESIGN = "apps/web/DESIGN.md";
const TOOL_PACKAGES = [
  "oxlint",
  "oxfmt",
  "knip",
  "typescript",
  "tsrs",
  "next",
  "@shadcn/lint",
] as const;

export type CheckScope = "api" | "web" | "all";

export type CheckContext = {
  cacheDir: string;
  tree: string;
  bunLockHash: string;
  toolVersions: Record<string, string>;
};

export function isCodePath(path: string): boolean {
  return !path.endsWith(".md") || path === DESIGN;
}

export function isCacheDisabled(
  noCache = false,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return noCache || Boolean(env.CI) || env.LCB_CHECK_FRESH === "1";
}

function tryGit(rootDir: string, ...args: string[]): string | undefined {
  try {
    return execFileSync("git", args, {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
}

export function uncommittedCode(rootDir = DEFAULT_ROOT): string[] {
  const raw = tryGit(rootDir, "status", "--porcelain=v1", "-z", "--untracked-files=all");
  if (raw === undefined) return ["<git status unavailable>"];
  const fields = raw.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (!entry) continue;
    paths.push(entry.slice(3));
    // A rename or copy is followed by its old path.
    if (/^[RC]|^.[RC]/.test(entry)) paths.push(fields[++i] ?? "");
  }
  return paths.filter((path) => path !== "" && isCodePath(path));
}

function readPackageVersion(rootDir: string, pkg: string): string {
  const pkgPath = join(rootDir, "node_modules", pkg, "package.json");
  if (!existsSync(pkgPath)) return "";
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : "";
  } catch {
    return "";
  }
}

function bunBinaryFingerprint(env: Record<string, string | undefined>): string {
  const pathEnv = env.PATH ?? "";
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, "bun");
    try {
      const real = realpathSync(candidate);
      const stat = statSync(real);
      if (stat.isFile()) return `${real}:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
    } catch {
      // Try next PATH entry.
    }
  }
  return "";
}

function readToolVersions(
  rootDir: string,
  env: Record<string, string | undefined>,
): Record<string, string> {
  const versions: Record<string, string> = {
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    bun: bunBinaryFingerprint(env),
  };
  for (const pkg of TOOL_PACKAGES) {
    versions[pkg] = readPackageVersion(rootDir, pkg);
  }
  return versions;
}

function hashBunLock(rootDir: string): string {
  const lockPath = join(rootDir, "bun.lock");
  if (!existsSync(lockPath)) return "";
  try {
    return createHash("sha256").update(readFileSync(lockPath)).digest("hex");
  } catch {
    return "";
  }
}

/**
 * Returns the shared receipt context when caching is enabled and the working tree has
 * no uncommitted code changes; otherwise returns undefined.
 */
export function readCheckContext(
  rootDir = DEFAULT_ROOT,
  options?: { noCache?: boolean; env?: Record<string, string | undefined> },
): CheckContext | undefined {
  const env = options?.env ?? process.env;
  if (isCacheDisabled(options?.noCache ?? false, env)) return undefined;
  const rev = tryGit(
    rootDir,
    "-c",
    "core.useReplaceRefs=false",
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
    "HEAD^{tree}",
  );
  if (!rev) return undefined;
  const [commonDir, tree] = rev.trim().split("\n");
  if (!commonDir || !tree || !/^[0-9a-f]{40}$/.test(tree)) return undefined;
  if (uncommittedCode(rootDir).length > 0) return undefined;
  return {
    cacheDir: join(commonDir, CACHE_DIR_NAME),
    tree,
    bunLockHash: hashBunLock(rootDir),
    toolVersions: readToolVersions(rootDir, env),
  };
}

export function receiptKey(ctx: CheckContext, check: string): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        v: 1,
        check,
        tree: ctx.tree,
        bunLockHash: ctx.bunLockHash,
        toolVersions: ctx.toolVersions,
      }),
    )
    .digest("hex");
}

export function hasReceipt(ctx: CheckContext, check: string): boolean {
  const file = join(ctx.cacheDir, `${receiptKey(ctx, check)}.json`);
  if (!existsSync(file)) return false;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as {
      v?: unknown;
      check?: unknown;
      tree?: unknown;
      bunLockHash?: unknown;
    };
    return (
      parsed.v === 1 &&
      parsed.check === check &&
      parsed.tree === ctx.tree &&
      parsed.bunLockHash === ctx.bunLockHash
    );
  } catch {
    return false;
  }
}

function pruneReceipts(cacheDir: string): void {
  try {
    const names = readdirSync(cacheDir).filter((name) => name.endsWith(".json"));
    if (names.length <= MAX_RECEIPTS) return;
    const withMtime = names
      .map((name) => {
        const path = join(cacheDir, name);
        try {
          return { path, mtimeMs: statSync(path).mtimeMs };
        } catch {
          return undefined;
        }
      })
      .filter((entry): entry is { path: string; mtimeMs: number } => entry !== undefined)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const stale of withMtime.slice(KEEP_RECEIPTS)) {
      rmSync(stale.path, { force: true });
    }
  } catch {
    // Ignore concurrent pruning races across worktrees.
  }
}

export function writeReceipt(ctx: CheckContext, check: string): void {
  const dest = join(ctx.cacheDir, `${receiptKey(ctx, check)}.json`);
  const tmp = `${dest}.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    mkdirSync(ctx.cacheDir, { recursive: true });
    const record = {
      v: 1,
      check,
      tree: ctx.tree,
      bunLockHash: ctx.bunLockHash,
      toolVersions: ctx.toolVersions,
      recordedAt: new Date().toISOString(),
    };
    writeFileSync(tmp, `${JSON.stringify(record)}\n`);
    renameSync(tmp, dest);
    pruneReceipts(ctx.cacheDir);
  } catch {
    rmSync(tmp, { force: true });
  }
}

/**
 * Worktree-local Knip cache arguments, separated by dev vs production and scope so
 * hard-linked `node_modules` is never written to and concurrent runs never clobber each other.
 */
export function knipCacheArgs(
  scope: CheckScope,
  mode: "dev" | "prod",
  noCache = false,
  env: Record<string, string | undefined> = process.env,
): string[] {
  if (isCacheDisabled(noCache, env)) return [];
  const dir = `.cache/knip-${mode}/${scope}`;
  return ["--cache", "--cache-location", dir];
}
