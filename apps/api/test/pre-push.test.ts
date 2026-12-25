import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { gitFixtureEnv, worktreeRoot } from "./git-fixture";

const HOOK = "src/tools/pre-push.ts";
const NO_COMMIT = "0".repeat(40);
const TOOLS = ["oxfmt", "oxlint", "bun", "knip", "next"];
const TYPECHECK = "bun check --no-script";
const root = worktreeRoot(join(import.meta.dirname, ".."));
const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
};
// npm run lint and the lint: scripts it runs side by side.
const LINT_STEPS = Object.keys(scripts)
  .filter((name) => /^lint(?::|$)/.test(name))
  .flatMap((name) => scripts[name]!.split("&&"))
  .map((step) => step.trim())
  .filter((step) => !step.startsWith("bun run --parallel"))
  // The hook runs these same tools across all workspaces, on as many threads as they like.
  .map((step) =>
    step
      .replace("next typegen apps/api", "next typegen")
      .replace("RAYON_NUM_THREADS=4 ", "")
      .replace(" --threads=4 --ignore-pattern apps/web", "")
      .replace(" '!apps/web/**'", "")
      .replace(" --workspace '!apps/web'", ""),
  );
const EXAMPLE = "docs/api/card-trip.ts";
const FILES = [
  EXAMPLE,
  "docs/guide.md",
  "README.md",
  "src/lib/cards.ts",
  "packages/contracts/package.json",
];

let dir: string;
let checkout: string;
let log: string;
let env: NodeJS.ProcessEnv;

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: checkout, env, encoding: "utf8" }).trim();
}

function edit(...paths: string[]): void {
  for (const path of paths) appendFileSync(join(checkout, path), "changed\n");
}

function commit(...paths: string[]): void {
  edit(...paths);
  git("commit", "-qam", "change");
}

function push(script = HOOK) {
  writeFileSync(log, "");
  const hook = spawnSync(process.execPath, [script, "origin"], {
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

function codeChecks(...formatted: string[]): string[] {
  return [
    ...LINT_STEPS.filter((step) => !step.startsWith("oxfmt ")),
    `oxfmt --check --no-error-on-unmatched-pattern ${formatted.join(" ")}`,
    TYPECHECK,
  ].sort();
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "lcb-pre-push-"));
  checkout = join(dir, "checkout");
  log = join(dir, "tools.log");
  env = {
    ...gitFixtureEnv(),
    PRE_PUSH_TEST_LOG: log,
    PATH: `${join(checkout, "node_modules/.bin")}:${process.env.PATH}`,
  };
  for (const path of FILES) {
    mkdirSync(dirname(join(checkout, path)), { recursive: true });
    writeFileSync(join(checkout, path), "start\n");
  }
  writeFileSync(join(checkout, ".gitignore"), "node_modules/\n");
  mkdirSync(join(checkout, "src/tools"));
  copyFileSync(new URL("../src/tools/pre-push.ts", import.meta.url), join(checkout, HOOK));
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
});

beforeEach(() => {
  git("switch", "--discard-changes", "-C", "feature", "main");
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the pre-push hook", () => {
  it.each(["packages/contracts/package.json", ".gitignore"])(
    "checks the whole repo for %s",
    (file) => {
      commit(file);
      expect(commandsStartedByPush()).toEqual([...LINT_STEPS, TYPECHECK].sort());
    },
  );

  it("generates routes and checks the separate web project", () => {
    mkdirSync(join(checkout, "apps/web"), { recursive: true });
    writeFileSync(join(checkout, "apps/web/package.json"), "{}");
    writeFileSync(join(checkout, "apps/web/tsconfig.json"), "{}");
    git("add", "apps/web");
    git("commit", "-qm", "add web");
    expect(commandsStartedByPush()).toEqual(
      [...LINT_STEPS, TYPECHECK, "next typegen apps/web", `${TYPECHECK} --project apps/web`].sort(),
    );
  });

  // The website's lint reads the design tokens in DESIGN.md (apps/web/scripts/ds-tokens.ts).
  it("lints and type checks the design tokens, and stops while they are uncommitted", () => {
    const design = "apps/web/DESIGN.md";
    mkdirSync(join(checkout, "apps/web"), { recursive: true });
    writeFileSync(join(checkout, "apps/web/page.tsx"), "start\n");
    writeFileSync(join(checkout, design), "start\n");
    git("add", "apps/web");
    git("commit", "-qm", "add web");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    try {
      commit(design);
      expect(commandsStartedByPush()).toEqual(
        [...codeChecks(design), "next typegen apps/web", `${TYPECHECK} --project apps/web`].sort(),
      );
      commit("src/lib/cards.ts");
      edit(design);
      const { status, stderr, started } = push();
      expect(stderr).toContain(`\n  ${design}\n`);
      expect(started).toEqual([]);
      expect(status).toBe(1);
    } finally {
      git("update-ref", "refs/remotes/origin/main", "main");
    }
  });

  it("still checks the website after its package.json is deleted", () => {
    mkdirSync(join(checkout, "apps/web"), { recursive: true });
    for (const file of ["package.json", "tsconfig.json"])
      writeFileSync(join(checkout, "apps/web", file), "{}");
    git("add", "apps/web");
    git("commit", "-qm", "add web");
    git("rm", "-q", "apps/web/package.json");
    git("commit", "-qm", "delete it");
    expect(commandsStartedByPush()).toEqual(
      expect.arrayContaining(["next typegen apps/web", `${TYPECHECK} --project apps/web`]),
    );
  });

  it("scopes monorepo checks to the changed app, and checks both apps on shared contracts", () => {
    mkdirSync(join(checkout, "apps/api"), { recursive: true });
    mkdirSync(join(checkout, "apps/web/app"), { recursive: true });
    git("mv", "src", "apps/api/");
    writeFileSync(join(checkout, "apps/api/package.json"), "{}");
    writeFileSync(join(checkout, "apps/api/tsconfig.json"), "{}");
    writeFileSync(join(checkout, "apps/api/src/lib/contract.ts"), "export type X = 1;\n");
    writeFileSync(join(checkout, "apps/web/package.json"), "{}");
    writeFileSync(join(checkout, "apps/web/tsconfig.json"), "{}");
    writeFileSync(join(checkout, "apps/web/app/page.tsx"), "export default function P() {}\n");
    git("add", "apps");
    git("commit", "-qm", "monorepo layout");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    try {
      commit("apps/api/src/lib/cards.ts");
      const apiOnly = push(`apps/api/${HOOK}`);
      expect(apiOnly.status, apiOnly.stdout + apiOnly.stderr).toBe(0);
      expect(apiOnly.started).toEqual(
        [
          "bun check --no-script",
          "bun check --no-script --project apps/api",
          "knip --no-progress --workspace !apps/web",
          "knip --production --no-progress --workspace !apps/web",
          "next typegen apps/api",
          "oxfmt --check --no-error-on-unmatched-pattern apps/api/src/lib/cards.ts",
          "oxlint --type-aware --max-warnings 0 --ignore-pattern apps/web",
        ].sort(),
      );

      git("switch", "--discard-changes", "-C", "feature", "origin/main");
      commit("apps/web/app/page.tsx");
      const webOnly = push(`apps/api/${HOOK}`);
      expect(webOnly.status, webOnly.stdout + webOnly.stderr).toBe(0);
      expect(webOnly.started).toEqual(
        [
          "bun check --no-script",
          "bun check --no-script --project apps/api",
          "bun check --no-script --project apps/web",
          "knip --no-progress --workspace apps/web",
          "knip --production --no-progress --workspace apps/web",
          "next typegen apps/api",
          "next typegen apps/web",
          "oxfmt --check --no-error-on-unmatched-pattern apps/web/app/page.tsx",
          "oxlint --type-aware --max-warnings 0 apps/web",
        ].sort(),
      );

      git("switch", "--discard-changes", "-C", "feature", "origin/main");
      commit("apps/api/src/lib/contract.ts");
      const shared = push(`apps/api/${HOOK}`);
      expect(shared.status, shared.stdout + shared.stderr).toBe(0);
      expect(shared.started).toEqual(
        expect.arrayContaining([
          "next typegen apps/api",
          "next typegen apps/web",
          "bun check --no-script --project apps/api",
          "bun check --no-script --project apps/web",
          "knip --no-progress",
          "oxlint --type-aware --max-warnings 0",
        ]),
      );
    } finally {
      git("update-ref", "refs/remotes/origin/main", "main");
    }
  });

  it("checks the API and the whole repo after moving the backend", () => {
    mkdirSync(join(checkout, "apps/api"), { recursive: true });
    git("mv", "src", "apps/api/");
    writeFileSync(join(checkout, "apps/api/package.json"), "{}");
    writeFileSync(join(checkout, "apps/api/tsconfig.json"), "{}");
    git("add", "apps");
    git("commit", "-qm", "move backend");
    const { status, stdout, stderr, started } = push(`apps/api/${HOOK}`);
    expect(status, stdout + stderr).toBe(0);
    expect(started).toEqual(
      [
        ...LINT_STEPS.map((step) => (step === "next typegen" ? "next typegen apps/api" : step)),
        TYPECHECK,
        `${TYPECHECK} --project apps/api`,
      ].sort(),
    );
  });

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
