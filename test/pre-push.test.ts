import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Runs the hook on pushes from a scratch repository whose node_modules/.bin holds stand-ins
// for the tools, each of which writes its name and arguments to a log.

const HOOK = fileURLToPath(new URL("../src/tools/pre-push.ts", import.meta.url));
const NO_COMMIT = "0".repeat(40);
const TOOLS = ["oxfmt", "oxlint", "tsrs", "knip", "next"];
const LINT = "oxlint --type-aware --max-warnings 0";
const TYPECHECK = "tsrs --noEmit --incremental false";
const LINT_STEPS = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    scripts: { lint: string };
  }
).scripts.lint
  .split("&&")
  .map((step) => step.trim());
// The files Oxlint reads besides the ones it lints: its config, its plugins and the theme
// they read, the TypeScript settings and the packages.
const LINT_SETTINGS = [
  "oxlint.config.ts",
  "oxlint-local-rules.mjs",
  "oxlint-design-rules.mjs",
  "src/app/globals.css",
  "tsconfig.json",
  "package.json",
  "bun.lock",
];
// The files that change how Oxfmt formats every other file: its config and the packages,
// which pin its version.
const FORMAT_SETTINGS = [".oxfmtrc.jsonc", "package.json", "bun.lock"];
const FILES = [
  ...LINT_SETTINGS,
  ".oxfmtrc.jsonc",
  "src/app/page.tsx",
  "scripts/tool.mjs",
  "README.md",
];

let dir: string;
let checkout: string;
let log: string;
let env: NodeJS.ProcessEnv;

function git(...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", ...args],
    { cwd: checkout, env, encoding: "utf8" },
  ).trim();
}

// Changes the files in one commit on the branch checked out, and returns that commit.
function commit(...paths: string[]): string {
  for (const path of paths) appendFileSync(join(checkout, path), "changed\n");
  git("commit", "-qam", "change");
  return git("rev-parse", "HEAD");
}

// Pushes HEAD as the branch feature, which the remote has at remoteSha.
function commandsStartedByPush(remoteSha = NO_COMMIT): string[] {
  writeFileSync(log, "");
  const head = git("rev-parse", "HEAD");
  const hook = spawnSync(process.execPath, [HOOK, "origin"], {
    cwd: checkout,
    env,
    encoding: "utf8",
    input: `refs/heads/feature ${head} refs/heads/feature ${remoteSha}\n`,
  });
  expect(hook.status, hook.stdout + hook.stderr).toBe(0);
  return readFileSync(log, "utf8").split("\n").filter(Boolean).sort();
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lcb-pre-push-"));
  checkout = join(dir, "checkout");
  log = join(dir, "tools.log");
  // A git hook that runs the tests sets GIT_DIR and the like, which would point git here.
  env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("GIT_")) delete env[name];
  Object.assign(env, {
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    PRE_PUSH_TEST_LOG: log,
  });
  for (const path of FILES) {
    mkdirSync(dirname(join(checkout, path)), { recursive: true });
    writeFileSync(join(checkout, path), "start\n");
  }
  writeFileSync(join(checkout, ".gitignore"), "node_modules/\n");
  mkdirSync(join(checkout, "node_modules/.bin"), { recursive: true });
  for (const tool of TOOLS) {
    const stub = join(checkout, "node_modules/.bin", tool);
    writeFileSync(stub, `#!/bin/sh\necho "${tool} $*" >> "$PRE_PUSH_TEST_LOG"\n`);
    chmodSync(stub, 0o755);
  }
  git("init", "-q", "-b", "main", "--template=");
  git("add", "-A");
  git("commit", "-qm", "start");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git("checkout", "-qb", "feature");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the pre-push hook", () => {
  it.each(LINT_SETTINGS)("lints every file when %s changes", (path) => {
    commit(path);
    expect(commandsStartedByPush()).toContain(LINT);
  });

  it("lints only the changed scripts when no TypeScript file or lint setting changed", () => {
    commit("scripts/tool.mjs");
    expect(commandsStartedByPush()).toContain(
      `${LINT} --no-error-on-unmatched-pattern scripts/tool.mjs`,
    );
  });

  it.each(FORMAT_SETTINGS)("checks the formatting of every file when %s changes", (path) => {
    commit(path);
    expect(commandsStartedByPush()).toContain("oxfmt --check .");
  });

  it("checks only the formatting of a docs change", () => {
    commit("README.md");
    expect(commandsStartedByPush()).toEqual([
      "oxfmt --check --no-error-on-unmatched-pattern README.md",
    ]);
  });

  it("compares a new branch with where it forked from the remote's default branch", () => {
    commit("scripts/tool.mjs");
    git("checkout", "-q", "main");
    git("update-ref", "refs/remotes/origin/main", commit("src/app/page.tsx"));
    git("checkout", "-q", "feature");
    expect(commandsStartedByPush()).toContain(
      `${LINT} --no-error-on-unmatched-pattern scripts/tool.mjs`,
    );
  });

  it("compares a branch the remote has with the commit the remote has for it", () => {
    const pushed = commit("src/app/page.tsx");
    commit("scripts/tool.mjs");
    expect(commandsStartedByPush(pushed)).toContain(
      `${LINT} --no-error-on-unmatched-pattern scripts/tool.mjs`,
    );
  });

  it("checks every file when it can't find the remote's default branch", () => {
    git("symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
    git("update-ref", "-d", "refs/remotes/origin/main");
    commit("README.md");
    expect(commandsStartedByPush()).toEqual([...LINT_STEPS, TYPECHECK].sort());
  });

  it("runs each step of npm run lint when TypeScript changes, formatting only the change", () => {
    commit("src/app/page.tsx");
    expect(commandsStartedByPush()).toEqual(
      [
        ...LINT_STEPS.filter((step) => !step.startsWith("oxfmt ")),
        "oxfmt --check --no-error-on-unmatched-pattern src/app/page.tsx",
        TYPECHECK,
      ].sort(),
    );
  });
});
