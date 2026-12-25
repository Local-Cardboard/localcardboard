import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  hasReceipt,
  isCodePath,
  knipCacheArgs,
  readCheckContext,
  uncommittedCode,
  writeReceipt,
  type CheckScope,
} from "../../../../tools/check-cache.ts";
import { ensureTypegen } from "../../../../tools/ensure-typegen.ts";

type PushedRef = { localRef: string; localSha: string; remoteSha: string };
type Check = { name: string; command: string; args: string[]; env?: Record<string, string> };

const NO_COMMIT = /^0+$/;
const TYPESCRIPT = /\.(ts|tsx|mts|cts)$/;
const JAVASCRIPT = /\.(js|jsx|mjs|cjs)$/;
const FORMAT_SETTINGS = new Set([".gitignore", ".oxfmtrc.jsonc", "package.json", "bun.lock"]);
// Lint reads the design tokens in it (apps/web/scripts/ds-tokens.ts).
const DESIGN = "DESIGN.md";
const LINT_SETTINGS = new Set([
  DESIGN,
  ".gitignore",
  "oxlint.config.ts",
  "tools/lint/oxlint-local-rules.mjs",
  "tools/lint/oxlint-shared.ts",
  "tsconfig.json",
  "package.json",
  "bun.lock",
]);

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function tryGit(...args: string[]): string | undefined {
  try {
    return git(...args).trim();
  } catch {
    return undefined;
  }
}

function stop(message: string): never {
  console.error(`pre-push: ${message}`);
  process.exit(1);
}

function parsePushedRefs(input: string): PushedRef[] {
  return input
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const [localRef, localSha, , remoteSha] = line.trim().split(" ");
      if (!localRef || !localSha || !remoteSha) stop(`git sent a ref line it can't read: ${line}`);
      return { localRef, localSha, remoteSha };
    });
}

function defaultBranch(remote: string): string | undefined {
  return (
    tryGit("symbolic-ref", "-q", `refs/remotes/${remote}/HEAD`) ??
    tryGit("rev-parse", "-q", "--verify", `refs/remotes/${remote}/main`)
  );
}

function diffBase(ref: PushedRef, commit: string, remote: string): string | undefined {
  if (!NO_COMMIT.test(ref.remoteSha)) {
    return tryGit("rev-parse", "--verify", `${ref.remoteSha}^{commit}`);
  }
  const trunk = defaultBranch(remote);
  return trunk === undefined ? undefined : tryGit("merge-base", commit, trunk);
}

function changedPaths(refs: PushedRef[], remote: string): Set<string> | "all" {
  const head = git("rev-parse", "HEAD").trim();
  const paths = new Set<string>();
  let all = false;
  for (const ref of refs) {
    if (NO_COMMIT.test(ref.localSha)) continue;
    const commit = git("rev-parse", `${ref.localSha}^{commit}`).trim();
    if (commit !== head) {
      stop(
        `${ref.localRef} is ${commit.slice(0, 9)}, but HEAD is ${head.slice(0, 9)}. The checks read the ` +
          "working tree, so push it from a checkout of its own (git worktree add <folder> <ref>).",
      );
    }
    const base = diffBase(ref, commit, remote);
    all ||= base === undefined;
    if (all || base === undefined) continue;
    const out = git("diff", "--name-only", "--no-renames", "-z", base, commit);
    for (const path of out.split("\0")) if (path) paths.add(path);
  }
  return all ? "all" : paths;
}

function bin(name: string): string {
  const path = join("node_modules", ".bin", name);
  if (!existsSync(path)) stop(`${path} is missing: run bun install --frozen-lockfile.`);
  return path;
}

// Changes confined to one app check only that app, matching .github/workflows/ci.yml.
const SHARED_CONTRACT = new Set([
  "apps/api/src/lib/contract.ts",
  "apps/api/src/tools/contract-types.ts",
]);

function checkTargets(
  changed: Set<string> | "all",
  apiDir: string,
  webDir: string,
): { checkApi: boolean; checkWeb: boolean } {
  if (!webDir) return { checkApi: true, checkWeb: false };
  if (changed === "all" || apiDir !== "apps/api") return { checkApi: true, checkWeb: true };
  let checkApi = false;
  let checkWeb = false;
  for (const path of changed) {
    if (!isCodePath(path)) continue;
    if (SHARED_CONTRACT.has(path)) return { checkApi: true, checkWeb: true };
    if (path.startsWith("apps/web/")) checkWeb = true;
    else if (path.startsWith("apps/api/")) checkApi = true;
    else return { checkApi: true, checkWeb: true };
  }
  return { checkApi, checkWeb };
}

type Plan = {
  code: boolean;
  checkApi: boolean;
  checkWeb: boolean;
  apiOnly: boolean;
  webOnly: boolean;
  typegen: string[];
  checks: Check[];
};

function chooseChecks(changed: Set<string> | "all", apiDir: string, webDir: string): Plan {
  const all = changed === "all";
  const paths = all ? [] : [...changed];
  const settings = paths.map((path) => path.replace(/^(?:apps|packages)\/[^/]+\//, ""));
  const present = paths.filter((path) => existsSync(path));
  const code = all || paths.some(isCodePath);
  const { checkApi, checkWeb } = code
    ? checkTargets(changed, apiDir, webDir)
    : { checkApi: false, checkWeb: false };
  const apiOnly = Boolean(webDir) && checkApi && !checkWeb;
  const webOnly = checkWeb && !checkApi;
  const checks: Check[] = [];

  if (all || settings.some((path) => FORMAT_SETTINGS.has(path))) {
    checks.push({ name: "format", command: bin("oxfmt"), args: ["--check", "."] });
  } else if (present.length > 0) {
    checks.push({
      name: "format",
      command: bin("oxfmt"),
      args: ["--check", "--no-error-on-unmatched-pattern", ...present],
    });
  }

  const lint = ["--type-aware", "--max-warnings", "0"];
  if (all || settings.some((path) => TYPESCRIPT.test(path) || LINT_SETTINGS.has(path))) {
    const scopeArgs = apiOnly ? ["--ignore-pattern", "apps/web"] : webOnly ? ["apps/web"] : [];
    checks.push({ name: "lint", command: bin("oxlint"), args: [...lint, ...scopeArgs] });
  } else {
    const scripts = present.filter((path) => JAVASCRIPT.test(path));
    if (scripts.length > 0) {
      checks.push({
        name: "lint",
        command: bin("oxlint"),
        args: [...lint, "--no-error-on-unmatched-pattern", ...scripts],
      });
    }
  }

  const typegen: string[] = [];
  if (code) {
    const args = ["check", "--no-script"];
    // API proof tests import website modules (e.g. loadCard, listingsOf), so web-only pushes
    // still run API typegen and typecheck (~0.3 s) while lint and knip stay scoped to apps/web.
    if (checkApi || checkWeb) {
      typegen.push(apiDir || ".");
      checks.push({ name: "typecheck", command: "bun", args });
      if (apiDir) {
        checks.push({
          name: `typecheck ${apiDir}`,
          command: "bun",
          args: [...args, "--project", apiDir],
        });
      }
    }
    if (checkWeb) {
      typegen.push(webDir);
      checks.push({
        name: `typecheck ${webDir}`,
        command: "bun",
        args: [...args, "--project", webDir],
      });
    }
    const workspace = apiOnly
      ? ["--workspace", "!apps/web"]
      : webOnly
        ? ["--workspace", "apps/web"]
        : [];
    const knipScope: CheckScope = apiOnly ? "api" : webOnly ? "web" : "all";
    checks.push({
      name: "knip",
      command: bin("knip"),
      args: ["--no-progress", ...workspace, ...knipCacheArgs(knipScope, "dev")],
    });
    checks.push({
      name: "knip:production",
      command: bin("knip"),
      args: ["--production", "--no-progress", ...workspace, ...knipCacheArgs(knipScope, "prod")],
    });
  }
  return { code, checkApi, checkWeb, apiOnly, webOnly, typegen, checks };
}

function run(
  check: Check,
): Promise<{ check: Check; ok: boolean; output: string; seconds: number }> {
  const started = performance.now();
  return new Promise((resolve) => {
    const child = spawn(check.command, check.args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...check.env },
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk));
    const finish = (ok: boolean) =>
      resolve({ check, ok, output, seconds: (performance.now() - started) / 1000 });
    child.on("error", (error) => {
      output += String(error);
      finish(false);
    });
    child.on("close", (code) => finish(code === 0));
  });
}

function planReceiptName(plan: Plan): string {
  const digest = createHash("sha256")
    .update(
      JSON.stringify({
        typegen: plan.typegen,
        checks: plan.checks.map((check) => [check.name, check.args]),
      }),
    )
    .digest("hex")
    .slice(0, 16);
  return `pre-push:${digest}`;
}

const remote = process.argv[2] ?? "origin";
process.chdir(git("rev-parse", "--show-toplevel").trim());
// Git paths and checks for the whole repository stay rooted here. This script
// lives in the API's src/tools, so the API may have its own TypeScript project.
const api = relative(process.cwd(), join(import.meta.dirname, "../.."));
// By any tracked file, so deleting only the website's package.json fails its checks.
const web = tryGit("ls-files", "--", "apps/web") ? "apps/web" : "";
const changed = changedPaths(parsePushedRefs(readFileSync(0, "utf8")), remote);
const plan = chooseChecks(changed, api, web);
if (plan.checks.length === 0) {
  console.log("pre-push: nothing to check.");
  process.exit(0);
}
const dirty = uncommittedCode(process.cwd());
if (dirty.length > 0) {
  const list = dirty.join("\n  ");
  stop(
    `these files differ from HEAD, so the checks wouldn't read what is pushed:\n  ${list}\n` +
      "Commit them, then push again.",
  );
}

const started = performance.now();
const scope = changed === "all" ? "every file" : `${changed.size} changed path(s)`;
const names = plan.checks.map((check) => check.name).join(", ");

// Reuse verified Tree-SHA pass receipts when HEAD is clean and caching is enabled.
const ctx = plan.code ? readCheckContext(process.cwd()) : undefined;
const pushReceipt = plan.code ? planReceiptName(plan) : "";

if (ctx && hasReceipt(ctx, pushReceipt)) {
  const elapsed = ((performance.now() - started) / 1000).toFixed(2);
  console.log(`pre-push: cached pass (${ctx.tree.slice(0, 9)}) for ${names} (${elapsed} s)`);
  process.exit(0);
}

let remainingChecks = plan.checks;
let remainingTypegen = plan.typegen;
const cachedNames: string[] = [];

if (ctx && api === "apps/api") {
  const hasLintApi = hasReceipt(ctx, "lint:api");
  const hasLintWeb = hasReceipt(ctx, "lint:web");
  const hasTypecheckApi = hasReceipt(ctx, "typecheck:api");
  const hasTypecheckWeb = hasReceipt(ctx, "typecheck:web");
  const lintCovered = plan.apiOnly
    ? hasLintApi
    : plan.webOnly
      ? hasLintWeb
      : plan.checkApi && plan.checkWeb
        ? hasLintApi && hasLintWeb
        : false;
  const apiTypecheckCovered = hasTypecheckApi;
  const webTypecheckCovered = hasTypecheckWeb;

  remainingChecks = plan.checks.filter((check) => {
    const covered =
      (["format", "lint", "knip", "knip:production"].includes(check.name) && lintCovered) ||
      ((check.name === "typecheck" || check.name === `typecheck ${api}`) && apiTypecheckCovered) ||
      (web !== "" && check.name === `typecheck ${web}` && webTypecheckCovered);
    if (covered) cachedNames.push(check.name);
    return !covered;
  });

  if (remainingChecks.length === 0) {
    writeReceipt(ctx, pushReceipt);
    const elapsed = ((performance.now() - started) / 1000).toFixed(2);
    console.log(`pre-push: cached pass (${ctx.tree.slice(0, 9)}) for ${names} (${elapsed} s)`);
    process.exit(0);
  }

  const stillNeedsLint = remainingChecks.some((check) => check.name === "lint");
  const stillNeedsApiTypes =
    stillNeedsLint && !plan.webOnly
      ? true
      : remainingChecks.some(
          (check) => check.name === "typecheck" || check.name === `typecheck ${api}`,
        );
  const stillNeedsWebTypes =
    web !== "" &&
    ((stillNeedsLint && !plan.apiOnly) ||
      remainingChecks.some((check) => check.name === `typecheck ${web}`));
  remainingTypegen = plan.typegen.filter(
    (target) => (target === web && stillNeedsWebTypes) || (target !== web && stillNeedsApiTypes),
  );
}

console.log(`pre-push: ${names} on ${scope}`);
for (const name of cachedNames) console.log(`ok   ${name} (cached)`);

// Bun and Oxlint's type-aware rules read the route types next typegen writes.
const results: { name: string; ok: boolean; output: string; seconds: number }[] = [];
if (remainingTypegen.length > 0) {
  const typegenResults = await ensureTypegen(remainingTypegen, { rootDir: process.cwd() });
  for (const result of typegenResults) {
    if (!result.ran && result.ok) continue;
    results.push({
      name: result.target === web ? "web typegen" : "next typegen",
      ok: result.ok,
      output: result.output,
      seconds: result.seconds,
    });
  }
}
if (results.every((result) => result.ok)) {
  const checkResults = await Promise.all(remainingChecks.map(run));
  for (const { check, ok, output, seconds } of checkResults) {
    results.push({ name: check.name, ok, output, seconds });
  }
}
for (const { name, ok, output, seconds } of results) {
  console.log(`${ok ? "ok  " : "FAIL"} ${name} (${seconds.toFixed(1)} s)`);
  if (!ok) console.log(output.trimEnd());
}
const allOk = results.every((result) => result.ok);
if (allOk && ctx) {
  writeReceipt(ctx, pushReceipt);
  if (api === "apps/api") {
    if (remainingChecks.some((check) => check.name === `typecheck ${api}`)) {
      writeReceipt(ctx, "typecheck:api");
    }
    if (web && remainingChecks.some((check) => check.name === `typecheck ${web}`)) {
      writeReceipt(ctx, "typecheck:web");
    }
  }
}
console.log(`pre-push: ${((performance.now() - started) / 1000).toFixed(1)} s`);
process.exit(allOk ? 0 : 1);
