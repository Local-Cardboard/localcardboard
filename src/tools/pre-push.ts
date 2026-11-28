// The pre-push hook (package.json's simple-git-hooks): formats, lints and typechecks
// what a push changes before it leaves: about 2 s on this server's 12 cores, 5 s on two.
// It typechecks with tsrs, where CI's Typecheck step uses bun check.
//   git push               runs it; git passes the remote's name and each pushed ref
//   git push --no-verify   skips it
// The diff base of each pushed ref is the commit the remote already has for it, or for a
// new branch, where it forks from the remote's default branch. Without either, such as a
// push to a bare URL, every file is checked. A deleted ref adds nothing. A rename counts
// as its old path deleted and its new path added.
// Checks run on the working tree, so a pushed ref must be HEAD and no code file may have
// uncommitted changes; otherwise the hook stops instead of checking other content.
// Which checks run, from the changed paths (code is any file not *.md and not under docs/):
// - Oxfmt: every file when a format setting changed, otherwise the changed files.
//   A format setting changes how Oxfmt formats every other file: its config, and the
//   packages, which pin its version.
// - Oxlint: every file when a TypeScript file or a lint setting changed, since its
//   type-aware rules read other files' types; otherwise the changed JavaScript files.
//   A lint setting is a file Oxlint reads besides the ones it lints: its config, its
//   plugins, the theme the design rules read, tsconfig.json and the packages.
// - Typecheck (next typegen, then tsrs), Knip and Knip in production mode: the whole
//   project when code changed.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

type PushedRef = { localRef: string; localSha: string; remoteSha: string };
type Check = { name: string; command: string; args: string[] };

const NO_COMMIT = /^0+$/;
const TYPESCRIPT = /\.(ts|tsx|mts|cts)$/;
const JAVASCRIPT = /\.(js|jsx|mjs|cjs)$/;
const FORMAT_SETTINGS = new Set([".oxfmtrc.jsonc", "package.json", "bun.lock"]);
const LINT_SETTINGS = new Set([
  "oxlint.config.ts",
  "oxlint-local-rules.mjs",
  "oxlint-design-rules.mjs",
  "src/app/globals.css",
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
  return !path.endsWith(".md") && !path.startsWith("docs/");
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

// Where the remote's default branch is, if this clone tracks the remote by that name.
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

// Every changed path, or "all" when some ref has no base to compare with.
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
          "working tree, so check that ref out to push it, or push with --no-verify.",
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

// Code files whose working-tree copy isn't the committed one, untracked ones included.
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

function chooseChecks(changed: Set<string> | "all"): { typegen: boolean; checks: Check[] } {
  const all = changed === "all";
  const paths = all ? [] : [...changed];
  const present = paths.filter((path) => existsSync(path));
  const code = all || paths.some(isCode);
  const checks: Check[] = [];

  if (all || paths.some((path) => FORMAT_SETTINGS.has(path))) {
    checks.push({ name: "format", command: bin("oxfmt"), args: ["--check", "."] });
  } else if (present.length > 0) {
    checks.push({
      name: "format",
      command: bin("oxfmt"),
      args: ["--check", "--no-error-on-unmatched-pattern", ...present],
    });
  }

  const lint = ["--type-aware", "--max-warnings", "0"];
  if (all || paths.some((path) => TYPESCRIPT.test(path) || LINT_SETTINGS.has(path))) {
    checks.push({ name: "lint", command: bin("oxlint"), args: lint });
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

  if (code) {
    checks.push({
      name: "typecheck",
      command: bin("tsrs"),
      args: ["--noEmit", "--incremental", "false"],
    });
    checks.push({ name: "knip", command: bin("knip"), args: ["--no-progress"] });
    checks.push({
      name: "knip:production",
      command: bin("knip"),
      args: ["--production", "--no-progress"],
    });
  }
  return { typegen: code, checks };
}

function run(
  check: Check,
): Promise<{ check: Check; ok: boolean; output: string; seconds: number }> {
  const started = performance.now();
  return new Promise((resolve) => {
    const child = spawn(check.command, check.args, { stdio: ["ignore", "pipe", "pipe"] });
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
const changed = changedPaths(parsePushedRefs(readFileSync(0, "utf8")), remote);
const { typegen, checks } = chooseChecks(changed);
if (checks.length === 0) {
  console.log("pre-push: nothing to check.");
  process.exit(0);
}
const dirty = uncommittedCode();
if (dirty.length > 0) {
  const list = dirty.join("\n  ");
  stop(
    `these files differ from HEAD, so the checks wouldn't read what is pushed:\n  ${list}\n` +
      "Commit or set them aside, or push with --no-verify.",
  );
}

const started = performance.now();
const scope = changed === "all" ? "every file" : `${changed.size} changed path(s)`;
const names = checks.map((check) => check.name).join(", ");
console.log(`pre-push: ${names} on ${scope}`);
// tsrs and Oxlint's type-aware rules read the route types next typegen writes.
const results = [];
if (typegen)
  results.push(await run({ name: "next typegen", command: bin("next"), args: ["typegen"] }));
if (results.every((result) => result.ok)) results.push(...(await Promise.all(checks.map(run))));
for (const { check, ok, output, seconds } of results) {
  console.log(`${ok ? "ok  " : "FAIL"} ${check.name} (${seconds.toFixed(1)} s)`);
  if (!ok) console.log(output.trimEnd());
}
console.log(`pre-push: ${((performance.now() - started) / 1000).toFixed(1)} s`);
process.exit(results.every((result) => result.ok) ? 0 : 1);
