import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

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

function isCode(path: string): boolean {
  return !path.endsWith(".md") || path === `apps/web/${DESIGN}`;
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

function uncommittedCode(): string[] {
  const fields = git("status", "--porcelain=v1", "-z", "--untracked-files=all").split("\0");
  const paths: string[] = [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (!entry) continue;
    paths.push(entry.slice(3));
    // A rename or copy is followed by its old path.
    if (/^[RC]|^.[RC]/.test(entry)) paths.push(fields[++i] ?? "");
  }
  return paths.filter((path) => path !== "" && isCode(path));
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
    if (!isCode(path)) continue;
    if (SHARED_CONTRACT.has(path)) return { checkApi: true, checkWeb: true };
    if (path.startsWith("apps/web/")) checkWeb = true;
    else if (path.startsWith("apps/api/")) checkApi = true;
    else return { checkApi: true, checkWeb: true };
  }
  return { checkApi, checkWeb };
}

function chooseChecks(
  changed: Set<string> | "all",
  apiDir: string,
  webDir: string,
): { typegen: string[]; checks: Check[] } {
  const all = changed === "all";
  const paths = all ? [] : [...changed];
  const settings = paths.map((path) => path.replace(/^(?:apps|packages)\/[^/]+\//, ""));
  const present = paths.filter((path) => existsSync(path));
  const code = all || paths.some(isCode);
  const { checkApi, checkWeb } = code
    ? checkTargets(changed, apiDir, webDir)
    : { checkApi: false, checkWeb: false };
  const apiOnly = Boolean(webDir) && checkApi && !checkWeb;
  const webOnly = checkWeb && !checkApi;
  const checks: Check[] = [];

  const rayonEnv = { RAYON_NUM_THREADS: process.env.RAYON_NUM_THREADS ?? "4" };

  if (all || settings.some((path) => FORMAT_SETTINGS.has(path))) {
    checks.push({ name: "format", command: bin("oxfmt"), args: ["--check", "."], env: rayonEnv });
  } else if (present.length > 0) {
    checks.push({
      name: "format",
      command: bin("oxfmt"),
      args: ["--check", "--no-error-on-unmatched-pattern", ...present],
      env: rayonEnv,
    });
  }

  const lint = ["--type-aware", "--max-warnings", "0", "--threads=4"];
  if (all || settings.some((path) => TYPESCRIPT.test(path) || LINT_SETTINGS.has(path))) {
    const scopeArgs = apiOnly ? ["--ignore-pattern", "apps/web"] : webOnly ? ["apps/web"] : [];
    checks.push({
      name: "lint",
      command: bin("oxlint"),
      args: [...lint, ...scopeArgs],
      env: rayonEnv,
    });
  } else {
    const scripts = present.filter((path) => JAVASCRIPT.test(path));
    if (scripts.length > 0) {
      checks.push({
        name: "lint",
        command: bin("oxlint"),
        args: [...lint, "--no-error-on-unmatched-pattern", ...scripts],
        env: rayonEnv,
      });
    }
  }

  const typegen: string[] = [];
  if (code) {
    const args = ["check", "--no-script"];
    // API proof tests import website modules (e.g. loadCard), so web-only pushes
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
    checks.push({ name: "knip", command: bin("knip"), args: ["--no-progress", ...workspace] });
    checks.push({
      name: "knip:production",
      command: bin("knip"),
      args: ["--production", "--no-progress", ...workspace],
    });
  }
  return { typegen, checks };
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

const remote = process.argv[2] ?? "origin";
process.chdir(git("rev-parse", "--show-toplevel").trim());
// Git paths and checks for the whole repository stay rooted here. This script
// lives in the API's src/tools, so the API may have its own TypeScript project.
const api = relative(process.cwd(), join(import.meta.dirname, "../.."));
// By any tracked file, so deleting only the website's package.json fails its checks.
const web = tryGit("ls-files", "--", "apps/web") ? "apps/web" : "";
const changed = changedPaths(parsePushedRefs(readFileSync(0, "utf8")), remote);
const { typegen, checks } = chooseChecks(changed, api, web);
if (checks.length === 0) {
  console.log("pre-push: nothing to check.");
  process.exit(0);
}
const dirty = uncommittedCode();
if (dirty.length > 0) {
  const list = dirty.join("\n  ");
  stop(
    `these files differ from HEAD, so the checks wouldn't read what is pushed:\n  ${list}\n` +
      "Commit them, then push again.",
  );
}

const started = performance.now();
const scope = changed === "all" ? "every file" : `${changed.size} changed path(s)`;
const names = checks.map((check) => check.name).join(", ");
console.log(`pre-push: ${names} on ${scope}`);
// Bun and Oxlint's type-aware rules read the route types next typegen writes.
const results = [];
if (typegen.length > 0) {
  // With CI set, next typegen reports a package it finds incomplete and never installs one.
  const next = { command: bin("next"), env: { CI: "1" } };
  results.push(
    ...(await Promise.all(
      typegen.map((target) =>
        run({
          ...next,
          name: target === web ? "web typegen" : "next typegen",
          args: target === "." ? ["typegen"] : ["typegen", target],
        }),
      ),
    )),
  );
}
if (results.every((result) => result.ok)) results.push(...(await Promise.all(checks.map(run))));
for (const { check, ok, output, seconds } of results) {
  console.log(`${ok ? "ok  " : "FAIL"} ${check.name} (${seconds.toFixed(1)} s)`);
  if (!ok) console.log(output.trimEnd());
}
console.log(`pre-push: ${((performance.now() - started) / 1000).toFixed(1)} s`);
process.exit(results.every((result) => result.ok) ? 0 : 1);
