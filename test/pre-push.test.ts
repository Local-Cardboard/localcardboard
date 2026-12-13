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

// Runs the hook on pushes from a throwaway repository whose node_modules/.bin holds stand-ins
// for the tools, each of which writes its name and arguments to a log.

const HOOK = fileURLToPath(new URL("../src/tools/pre-push.ts", import.meta.url));
const NO_COMMIT = "0".repeat(40);
const TOOLS = ["oxfmt", "oxlint", "tsrs", "knip", "next"];
const TYPECHECK = "tsrs --noEmit --incremental false";
const LINT_STEPS = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    scripts: { lint: string };
  }
).scripts.lint
  .split("&&")
  .map((step) => step.trim());
// The runnable card example: tsconfig includes it and Knip reads it as an entry.
const EXAMPLE = "docs/api/card-trip.ts";
const FILES = [EXAMPLE, "docs/guide.md", "README.md", "src/lib/cards.ts"];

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

function edit(...paths: string[]): void {
  for (const path of paths) appendFileSync(join(checkout, path), "changed\n");
}

function commit(...paths: string[]): void {
  edit(...paths);
  git("commit", "-qam", "change");
}

// Pushes HEAD as the new branch feature.
function push() {
  writeFileSync(log, "");
  const hook = spawnSync(process.execPath, [HOOK, "origin"], {
    cwd: checkout,
    env,
    encoding: "utf8",
    input: `refs/heads/feature ${git("rev-parse", "HEAD")} refs/heads/feature ${NO_COMMIT}\n`,
  });
  const started = readFileSync(log, "utf8").split("\n").filter(Boolean).sort();
  return { ...hook, started };
}

function commandsStartedByPush(): string[] {
  const { status, stdout, stderr, started } = push();
  expect(status, stdout + stderr).toBe(0);
  return started;
}

// The hook's checks for a code change: each step of npm run lint, with formatting checked on
// the paths given, and its type check.
function codeChecks(...formatted: string[]): string[] {
  return [
    ...LINT_STEPS.filter((step) => !step.startsWith("oxfmt ")),
    `oxfmt --check --no-error-on-unmatched-pattern ${formatted.join(" ")}`,
    TYPECHECK,
  ].sort();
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
  it.each([
    { changed: ["src/lib/cards.ts"] },
    { changed: [EXAMPLE] },
    { changed: [EXAMPLE, "docs/guide.md"] },
  ])("runs each step of npm run lint and the type check for $changed", ({ changed }) => {
    commit(...changed);
    expect(commandsStartedByPush()).toEqual(codeChecks(...changed));
  });

  it("type checks a push that moves the example", () => {
    git("mv", EXAMPLE, "docs/api/trip.ts");
    git("commit", "-qm", "move");
    expect(commandsStartedByPush()).toEqual(codeChecks("docs/api/trip.ts"));
  });

  it("checks only the formatting of a Markdown change, in docs too", () => {
    commit("README.md", "docs/guide.md");
    expect(commandsStartedByPush()).toEqual([
      "oxfmt --check --no-error-on-unmatched-pattern README.md docs/guide.md",
    ]);
  });

  it("lets a code push through with an uncommitted Markdown edit", () => {
    commit("src/lib/cards.ts");
    edit("README.md");
    expect(commandsStartedByPush()).toEqual(codeChecks("src/lib/cards.ts"));
  });

  it.each([
    { change: "an edit to", leave: () => edit(EXAMPLE), named: [EXAMPLE] },
    {
      change: "a move of",
      leave: () => git("mv", EXAMPLE, "docs/api/trip.ts"),
      named: ["docs/api/trip.ts", EXAMPLE],
    },
  ])("stops a push that moves code while $change the example is uncommitted", (dirty) => {
    git("mv", "src/lib/cards.ts", "src/lib/card.ts");
    git("commit", "-qm", "move");
    dirty.leave();
    const { status, stderr, started } = push();
    expect(stderr).toContain("these files differ from HEAD");
    for (const path of dirty.named) expect(stderr).toContain(`\n  ${path}`);
    expect(started).toEqual([]);
    expect(status).toBe(1);
  });
});
