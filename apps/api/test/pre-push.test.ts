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
import { readCheckContext, writeReceipt } from "../../../tools/check-cache";
import { ensureTypegen, TYPEGEN_FILES } from "../../../tools/ensure-typegen";
import { gitFixtureEnv, worktreeRoot } from "./git-fixture";

const HOOK = "apps/api/src/tools/pre-push.ts";
const NO_COMMIT = "0".repeat(40);
const TOOLS = ["oxfmt", "oxlint", "bun", "knip", "next"];
const TYPECHECK = "bun check --no-script";
const root = worktreeRoot(join(import.meta.dirname, ".."));
const LINT_STEPS = [
  "next typegen apps/api",
  "oxlint --type-aware --max-warnings 0",
  "oxfmt --check .",
  "knip --no-progress",
  "knip --production --no-progress",
];
const EXAMPLE = "docs/api/card-trip.ts";
const FILES = [
  EXAMPLE,
  "docs/guide.md",
  "README.md",
  "apps/api/package.json",
  "apps/api/tsconfig.json",
  "apps/api/src/lib/cards.ts",
  "apps/api/src/lib/contract.ts",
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

function push(extraEnv?: Record<string, string | undefined>) {
  writeFileSync(log, "");
  const runEnv: NodeJS.ProcessEnv = { ...env, LCB_CHECK_FRESH: "1", ...extraEnv };
  for (const [key, value] of Object.entries(runEnv)) {
    if (value === undefined) delete runEnv[key];
  }
  const hook = spawnSync(process.execPath, [HOOK, "origin"], {
    cwd: checkout,
    env: runEnv,
    encoding: "utf8",
    input: `refs/heads/feature ${git("rev-parse", "HEAD")} refs/heads/feature ${NO_COMMIT}\n`,
  });
  const started = readFileSync(log, "utf8").split("\n").filter(Boolean).sort();
  return { ...hook, started };
}

function commandsStartedByPush(extraEnv?: Record<string, string | undefined>): string[] {
  const { status, stdout, stderr, started } = push(extraEnv);
  expect(status, stdout + stderr).toBe(0);
  return started;
}

function codeChecks(...formatted: string[]): string[] {
  return [
    ...LINT_STEPS.filter((step) => !step.startsWith("oxfmt ")),
    `oxfmt --check --no-error-on-unmatched-pattern ${formatted.join(" ")}`,
    TYPECHECK,
    `${TYPECHECK} --project apps/api`,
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
    writeFileSync(join(checkout, path), path.endsWith(".json") ? "{}\n" : "start\n");
  }
  writeFileSync(join(checkout, ".gitignore"), "node_modules/\n.cache/\n");
  mkdirSync(join(checkout, dirname(HOOK)), { recursive: true });
  copyFileSync(join(root, HOOK), join(checkout, HOOK));
  mkdirSync(join(checkout, "tools"), { recursive: true });
  for (const helper of ["tools/check-cache.ts", "tools/ensure-typegen.ts"]) {
    copyFileSync(join(root, helper), join(checkout, helper));
  }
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
  git("clean", "-fdq");
  rmSync(join(checkout, ".git/lcb-check-cache"), { recursive: true, force: true });
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the pre-push hook", () => {
  it.each(["packages/contracts/package.json", ".gitignore"])(
    "checks the whole repo for %s",
    (file) => {
      commit(file);
      expect(commandsStartedByPush()).toEqual(
        [...LINT_STEPS, TYPECHECK, `${TYPECHECK} --project apps/api`].sort(),
      );
    },
  );

  it("generates routes and checks the separate web project", () => {
    mkdirSync(join(checkout, "apps/web"), { recursive: true });
    writeFileSync(join(checkout, "apps/web/package.json"), "{}");
    writeFileSync(join(checkout, "apps/web/tsconfig.json"), "{}");
    git("add", "apps/web");
    git("commit", "-qm", "add web");
    expect(commandsStartedByPush()).toEqual(
      [
        "bun check --no-script",
        "bun check --no-script --project apps/api",
        "bun check --no-script --project apps/web",
        "knip --no-progress --workspace apps/web",
        "knip --production --no-progress --workspace apps/web",
        "next typegen apps/api",
        "next typegen apps/web",
        "oxfmt --check .",
        "oxlint --type-aware --max-warnings 0 apps/web",
      ].sort(),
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
        [
          "bun check --no-script",
          "bun check --no-script --project apps/api",
          "bun check --no-script --project apps/web",
          "knip --no-progress --workspace apps/web",
          "knip --production --no-progress --workspace apps/web",
          "next typegen apps/api",
          "next typegen apps/web",
          `oxfmt --check --no-error-on-unmatched-pattern ${design}`,
          "oxlint --type-aware --max-warnings 0 apps/web",
        ].sort(),
      );
      commit("apps/api/src/lib/cards.ts");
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
    mkdirSync(join(checkout, "apps/web/app"), { recursive: true });
    writeFileSync(join(checkout, "apps/web/package.json"), "{}");
    writeFileSync(join(checkout, "apps/web/tsconfig.json"), "{}");
    writeFileSync(join(checkout, "apps/web/app/page.tsx"), "export default function P() {}\n");
    git("add", "apps/web");
    git("commit", "-qm", "add web");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    try {
      commit("apps/api/src/lib/cards.ts");
      const apiOnly = push();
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
      const webOnly = push();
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
      const shared = push();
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

  it.each([
    { changed: ["apps/api/src/lib/cards.ts"] },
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
    commit("apps/api/src/lib/cards.ts");
    edit("README.md");
    expect(commandsStartedByPush()).toEqual(codeChecks("apps/api/src/lib/cards.ts"));
  });

  it.each([
    { change: "an edit to", leave: () => edit(EXAMPLE), named: [EXAMPLE] },
    {
      change: "a move of",
      leave: () => git("mv", EXAMPLE, "docs/api/trip.ts"),
      named: ["docs/api/trip.ts", EXAMPLE],
    },
  ])("stops a push that moves code while $change the example is uncommitted", (dirty) => {
    git("mv", "apps/api/src/lib/cards.ts", "apps/api/src/lib/card.ts");
    git("commit", "-qm", "move");
    dirty.leave();
    const { status, stderr, started } = push();
    expect(stderr).toContain("these files differ from HEAD");
    for (const path of dirty.named) expect(stderr).toContain(`\n  ${path}`);
    expect(started).toEqual([]);
    expect(status).toBe(1);
  });

  it("reuses verified Tree-SHA receipts on clean HEAD, uses worktree-local knip caches, and invalidates on any change or bypass", () => {
    mkdirSync(join(checkout, "apps/web/app"), { recursive: true });
    writeFileSync(join(checkout, "apps/web/package.json"), "{}");
    writeFileSync(join(checkout, "apps/web/app/page.tsx"), "export default function P() {}\n");
    writeFileSync(join(checkout, "bun.lock"), "lock-v1\n");
    git("add", "apps/web", "bun.lock");
    git("commit", "-qm", "setup web and lock");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    try {
      commit("apps/api/src/lib/cards.ts");
      const cachedEnv = { LCB_CHECK_FRESH: undefined, CI: undefined };

      // Cold push uses worktree-local knip caches (never node_modules/.cache).
      const first = push(cachedEnv);
      expect(first.status, first.stdout + first.stderr).toBe(0);
      expect(first.started).toContain(
        "knip --no-progress --workspace !apps/web --cache --cache-location .cache/knip-dev/api",
      );
      expect(first.started).toContain(
        "knip --production --no-progress --workspace !apps/web --cache --cache-location .cache/knip-prod/api",
      );

      // Immediate second push on the exact same clean tree hits the receipt.
      const hit = push(cachedEnv);
      expect(hit.status, hit.stdout + hit.stderr).toBe(0);
      expect(hit.started).toEqual([]);
      expect(hit.stdout).toContain("cached pass");

      // LCB_CHECK_FRESH=1 and CI=1 both force a fresh run without knip --cache.
      const fresh = push({ LCB_CHECK_FRESH: "1", CI: undefined });
      expect(fresh.status).toBe(0);
      expect(fresh.started).toContain("knip --no-progress --workspace !apps/web");
      const ci = push({ LCB_CHECK_FRESH: undefined, CI: "1" });
      expect(ci.status).toBe(0);
      expect(ci.started).toContain("knip --no-progress --workspace !apps/web");

      // Uncommitted code still stops the push even with a receipt for HEAD.
      edit("apps/api/src/lib/cards.ts");
      const dirty = push(cachedEnv);
      expect(dirty.status).toBe(1);
      expect(dirty.stderr).toContain("these files differ from HEAD");
      git("checkout", "--", "apps/api/src/lib/cards.ts");

      // Changing a tracked file invalidates the old receipt; receipts from lint + typecheck satisfy push.
      commit("apps/api/src/lib/cards.ts");
      const ctx = readCheckContext(checkout, { env: { ...env, ...cachedEnv } });
      expect(ctx).toBeDefined();
      writeReceipt(ctx!, "lint:api");
      const partial = push(cachedEnv);
      expect(partial.status, partial.stdout + partial.stderr).toBe(0);
      expect(partial.started).toEqual(
        [
          "bun check --no-script",
          "bun check --no-script --project apps/api",
          "next typegen apps/api",
        ].sort(),
      );

      // With both lint:api and typecheck:api receipts, zero tools run.
      rmSync(join(checkout, ".git/lcb-check-cache"), { recursive: true, force: true });
      writeReceipt(ctx!, "lint:api");
      writeReceipt(ctx!, "typecheck:api");
      const fullHit = push(cachedEnv);
      expect(fullHit.status, fullHit.stdout + fullHit.stderr).toBe(0);
      expect(fullHit.started).toEqual([]);
      expect(fullHit.stdout).toContain("cached pass");

      // An API receipt must not satisfy a web push.
      git("switch", "--discard-changes", "-C", "feature", "origin/main");
      commit("apps/web/app/page.tsx");
      const webCtx = readCheckContext(checkout, { env: { ...env, ...cachedEnv } })!;
      writeReceipt(webCtx, "lint:api");
      writeReceipt(webCtx, "typecheck:api");
      const webMiss = push(cachedEnv);
      expect(webMiss.status, webMiss.stdout + webMiss.stderr).toBe(0);
      expect(webMiss.started).toContain("oxlint --type-aware --max-warnings 0 apps/web");
      expect(webMiss.started).toContain("bun check --no-script --project apps/web");
      expect(webMiss.started).not.toContain("bun check --no-script --project apps/api");
    } finally {
      git("update-ref", "refs/remotes/origin/main", "main");
    }
  });
});

describe("ensureTypegen", () => {
  it("skips unchanged apps and regenerates when routes, config, dev types, or LCB_CHECK_FRESH change", async () => {
    const appDir = mkdtempSync(join(tmpdir(), "lcb-typegen-"));
    try {
      mkdirSync(join(appDir, "apps/api/src/app/api/health"), { recursive: true });
      writeFileSync(join(appDir, "apps/api/src/app/api/health/route.ts"), "export {};\n");
      writeFileSync(join(appDir, "apps/api/next.config.ts"), "export default {};\n");
      writeFileSync(join(appDir, "apps/api/tsconfig.json"), "{}\n");
      writeFileSync(join(appDir, "apps/api/next-env.d.ts"), "// env\n");
      mkdirSync(join(appDir, "node_modules/next"), { recursive: true });
      writeFileSync(join(appDir, "node_modules/next/package.json"), '{"version":"16.5.3"}');
      mkdirSync(join(appDir, "node_modules/.bin"), { recursive: true });
      const stub = join(appDir, "node_modules/.bin/next");
      writeFileSync(
        stub,
        `#!/bin/sh
target="$2"
rm -rf "$target/.next/dev/types"
mkdir -p "$target/.next/types"
for f in ${TYPEGEN_FILES.join(" ")}; do echo "// $f" > "$target/.next/types/$f"; done
`,
        { mode: 0o755 },
      );

      const first = await ensureTypegen(["apps/api"], { rootDir: appDir, env: {} });
      expect(first[0]).toMatchObject({ target: "apps/api", ran: true, ok: true });

      const cached = await ensureTypegen(["apps/api"], { rootDir: appDir, env: {} });
      expect(cached[0]).toMatchObject({ target: "apps/api", ran: false, ok: true });

      // Adding a route invalidates the stamp.
      mkdirSync(join(appDir, "apps/api/src/app/api/new"), { recursive: true });
      writeFileSync(join(appDir, "apps/api/src/app/api/new/route.ts"), "export {};\n");
      const addedRoute = await ensureTypegen(["apps/api"], { rootDir: appDir, env: {} });
      expect(addedRoute[0]).toMatchObject({ ran: true, ok: true });

      // Changing next.config.ts invalidates the stamp.
      writeFileSync(
        join(appDir, "apps/api/next.config.ts"),
        "export default { poweredByHeader: false };\n",
      );
      const editedConfig = await ensureTypegen(["apps/api"], { rootDir: appDir, env: {} });
      expect(editedConfig[0]).toMatchObject({ ran: true, ok: true });

      // Stale .next/dev/types invalidates the stamp.
      mkdirSync(join(appDir, "apps/api/.next/dev/types"), { recursive: true });
      const staleDev = await ensureTypegen(["apps/api"], { rootDir: appDir, env: {} });
      expect(staleDev[0]).toMatchObject({ ran: true, ok: true });

      // LCB_CHECK_FRESH=1 forces regeneration.
      const forced = await ensureTypegen(["apps/api"], {
        rootDir: appDir,
        env: { LCB_CHECK_FRESH: "1" },
      });
      expect(forced[0]).toMatchObject({ ran: true, ok: true });
    } finally {
      rmSync(appDir, { recursive: true, force: true });
    }
  });
});
