import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ensureTypegen } from "./ensure-typegen.ts";

const LINTABLE = /\.(?:[cm]?[jt]sx?)$/;
const ROUTE_OR_CONFIG = /^(?:(?:src\/)?(?:app|pages)\/|next\.config\.(?:ts|mts|mjs|js|cjs)$)/;
const GUIDE_FILE = /(?:^|\/)\.agents\/skills\/|\.md$/i;
// Unstaged changes to these config files could make direct disk reads disagree with the index.
const CONFIG_FILES = new Set([
  ".gitignore",
  ".oxfmtrc.jsonc",
  "oxlint.config.ts",
  "apps/web/oxlint.config.ts",
  "tools/lint/oxlint-local-rules.mjs",
  "tools/lint/oxlint-shared.ts",
  "apps/web/scripts/ds-rules.ts",
  "apps/web/DESIGN.md",
  "tsconfig.json",
  "apps/api/tsconfig.json",
  "apps/web/tsconfig.json",
  "package.json",
]);

type RunResult = { name: string; ok: boolean; output: string };

function tryGit(...args: string[]): string | undefined {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
}

function gitPaths(...args: string[]): string[] {
  const out = tryGit(...args);
  if (!out) return [];
  return out.split("\0").filter(Boolean);
}

function runProcess(name: string, command: string, args: string[]): Promise<RunResult> {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk));
    const finish = (ok: boolean) => resolvePromise({ name, ok, output });
    child.on("error", (error) => {
      output += String(error);
      finish(false);
    });
    child.on("close", (code) => finish(code === 0));
  });
}

function runGuides(guidesPath: string): Promise<RunResult> {
  return runProcess("check-guides", process.execPath, [guidesPath]);
}

function reportGuides(result: RunResult): void {
  if (result.ok) return;
  if (result.output.trim()) console.error(result.output.trimEnd());
  console.error("Guide check failed. Run npm run check:guides to see the warnings.");
}

function oxfmtIgnoresMarkdown(): boolean {
  if (!existsSync(".oxfmtrc.jsonc")) return false;
  try {
    return readFileSync(".oxfmtrc.jsonc", "utf8").includes('"*.md"');
  } catch {
    return false;
  }
}

function appRelative(path: string, appDir: string): string | undefined {
  if (appDir === ".") return path.startsWith("apps/web/") ? undefined : path;
  const prefix = `${appDir}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
}

const api = process.argv[2] ?? (existsSync("apps/api/src/tools/pre-push.ts") ? "apps/api" : ".");
const hasWeb = existsSync("apps/web/package.json");
const guidesPath = existsSync("tools/check-guides.ts")
  ? "tools/check-guides.ts"
  : join(api, "src/tools/check-guides.ts");

const insideGit = tryGit("rev-parse", "--is-inside-work-tree")?.trim() === "true";

// Outside a Git worktree (e.g. synthetic hook tests), preserve the full fallback sequence.
if (!insideGit) {
  const targets = hasWeb ? [api, "apps/web"] : [api];
  const typegenResults = await ensureTypegen(targets, { rootDir: process.cwd() });
  for (const result of typegenResults) {
    if (!result.ok) {
      if (result.output.trim()) console.error(result.output.trimEnd());
      process.exit(1);
    }
  }
  const staged = await runProcess("lint-staged", "node_modules/.bin/lint-staged", []);
  if (!staged.ok) {
    if (staged.output.trim()) console.error(staged.output.trimEnd());
    process.exit(1);
  }
  if (existsSync(guidesPath)) reportGuides(await runGuides(guidesPath));
  process.exit(0);
}

const stagedPresent = gitPaths(
  "diff",
  "--cached",
  "--name-only",
  "--no-renames",
  "--diff-filter=ACMR",
  "-z",
);
const stagedDeleted = gitPaths(
  "diff",
  "--cached",
  "--name-only",
  "--no-renames",
  "--diff-filter=D",
  "-z",
);
const unstaged = gitPaths("diff", "--name-only", "-z");

if (stagedPresent.length === 0 && stagedDeleted.length === 0) {
  process.exit(0);
}

const stagedAll = [...stagedPresent, ...stagedDeleted];

// Only generate route types for apps with staged lintable files, route changes, or next.config changes.
const typegenTargets: string[] = [];
const needsAppTypegen = (appDir: string): boolean => {
  for (const path of stagedPresent) {
    const rel = appRelative(path, appDir);
    if (rel !== undefined && (LINTABLE.test(rel) || ROUTE_OR_CONFIG.test(rel))) return true;
  }
  for (const path of stagedDeleted) {
    const rel = appRelative(path, appDir);
    if (rel !== undefined && ROUTE_OR_CONFIG.test(rel)) return true;
  }
  return false;
};
if (needsAppTypegen(api)) typegenTargets.push(api);
if (hasWeb && needsAppTypegen("apps/web")) typegenTargets.push("apps/web");

if (typegenTargets.length > 0) {
  const typegenResults = await ensureTypegen(typegenTargets, { rootDir: process.cwd() });
  const failed = typegenResults.filter((result) => !result.ok);
  if (failed.length > 0) {
    for (const result of failed) {
      if (result.output.trim()) console.error(result.output.trimEnd());
    }
    process.exit(1);
  }
}

// Run check-guides whenever docs, skills, check-guides itself, or any deletion/rename is staged
// (deleting or renaming a code file can break a link inside an untouched Markdown guide).
const needsGuides =
  existsSync(guidesPath) &&
  (stagedDeleted.length > 0 ||
    stagedAll.some((path) => GUIDE_FILE.test(path) || path === "tools/check-guides.ts"));
const guidesPromise = needsGuides ? runGuides(guidesPath) : undefined;

const unstagedSet = new Set(unstaged);
const hasOverlap = stagedPresent.some((path) => unstagedSet.has(path));
const hasUnstagedConfig = unstaged.some((path) => CONFIG_FILES.has(path));
const canRunDirect =
  existsSync("node_modules/.bin/oxfmt") && existsSync("node_modules/.bin/oxlint");

const checkPromises: Promise<RunResult>[] = [];
if (stagedPresent.length > 0) {
  if (hasOverlap || hasUnstagedConfig || !canRunDirect) {
    checkPromises.push(runProcess("lint-staged", "node_modules/.bin/lint-staged", []));
  } else {
    const skipMarkdownFormat = oxfmtIgnoresMarkdown();
    const formatFiles = stagedPresent.filter(
      (path) => existsSync(path) && (!skipMarkdownFormat || !path.endsWith(".md")),
    );
    const lintFiles = stagedPresent.filter((path) => LINTABLE.test(path) && existsSync(path));
    if (formatFiles.length > 0) {
      checkPromises.push(
        runProcess("oxfmt", "node_modules/.bin/oxfmt", [
          "--check",
          "--no-error-on-unmatched-pattern",
          ...formatFiles,
        ]),
      );
    }
    if (lintFiles.length > 0) {
      checkPromises.push(
        runProcess("oxlint", "node_modules/.bin/oxlint", [
          "--type-aware",
          "--max-warnings",
          "0",
          "--no-error-on-unmatched-pattern",
          ...lintFiles,
        ]),
      );
    }
  }
}

const [checkResults, guidesResult] = await Promise.all([
  Promise.all(checkPromises),
  guidesPromise ?? Promise.resolve(undefined),
]);

const failedChecks = checkResults.filter((result) => !result.ok);
if (failedChecks.length > 0) {
  for (const result of failedChecks) {
    if (result.output.trim()) console.error(result.output.trimEnd());
  }
  process.exit(1);
}

if (guidesResult) reportGuides(guidesResult);
