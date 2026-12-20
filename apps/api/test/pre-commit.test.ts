import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gitFixtureEnv, worktreeRoot } from "./git-fixture";

const root = worktreeRoot(join(import.meta.dirname, ".."));
const DOWNLOADERS = ["npx", "npm", "bunx", "bun"];

let dir: string;
let checkout: string;
let called: string;

function runHook(hook = "pre-commit") {
  const stubs = join(dir, "stubs");
  return spawnSync(join(dir, "repo/.git/hooks", hook), ["upstream", "remote with spaces"], {
    input: "refs from git\n",
    cwd: checkout,
    env: {
      ...gitFixtureEnv(),
      SIMPLE_GIT_HOOKS_RC: "",
      SKIP_SIMPLE_GIT_HOOKS: "",
      PATH: `${stubs}:${process.env.PATH}`,
    },
    encoding: "utf8",
  });
}

function install(tool: string): void {
  const bin = join(checkout, "node_modules/.bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> "${called}"\n`);
  chmodSync(join(bin, tool), 0o755);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lcb-git-hooks-"));
  checkout = join(dir, "checkout");
  called = join(dir, "called");
  const repo = join(dir, "repo");
  const env = { ...gitFixtureEnv(), SKIP_INSTALL_SIMPLE_GIT_HOOKS: "" };
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env });
  mkdirSync(repo);
  git("init", "-q", "--template=");
  git("commit", "--allow-empty", "-qm", "start");
  git("worktree", "add", "-q", "--detach", checkout);
  const config = "tools/simple-git-hooks.mjs";
  mkdirSync(join(repo, "tools"));
  copyFileSync(join(root, "package.json"), join(repo, "package.json"));
  copyFileSync(join(root, config), join(repo, config));
  execFileSync("npm", ["run", "prepare"], {
    cwd: repo,
    env: { ...env, PATH: `${root}/node_modules/.bin:${process.env.PATH}` },
  });
  mkdirSync(join(dir, "stubs"));
  for (const tool of DOWNLOADERS) {
    writeFileSync(
      join(dir, "stubs", tool),
      `#!/bin/sh\necho "${tool} $*" >> "${called}"\nexit 1\n`,
    );
    chmodSync(join(dir, "stubs", tool), 0o755);
  }
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("the pre-commit hook in a checkout without installed dependencies", () => {
  it("stops, names the install command, runs no package runner and writes no file", () => {
    const result = runHook();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("bun install --frozen-lockfile");
    expect(existsSync(called)).toBe(false);
    expect(readdirSync(checkout)).toEqual([".git"]);
  });

  it.each(["next", "lint-staged"])("stops when only %s is installed", (tool) => {
    install(tool);

    const result = runHook();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("bun install --frozen-lockfile");
    expect(existsSync(called)).toBe(false);
  });
});

describe("hooks installed by another worktree", () => {
  it.each([".", "apps/api"])(
    "checks the backend in %s and forwards push input and failure",
    (api) => {
      const tools = join(checkout, api, "src/tools");
      mkdirSync(tools, { recursive: true });
      writeFileSync(
        join(tools, "pre-push.ts"),
        `import { readFileSync } from "node:fs";
         console.log(JSON.stringify(process.argv.slice(2)));
         process.stdout.write(readFileSync(0));
         process.exit(7);`,
      );
      const push = runHook("pre-push");
      expect(push.status, push.stderr).toBe(7);
      expect(push.stdout).toBe('["upstream","remote with spaces"]\nrefs from git\n');

      install("next");
      install("lint-staged");
      mkdirSync(join(checkout, "apps/web"), { recursive: true });
      writeFileSync(join(checkout, "apps/web/package.json"), "{}");
      const commit = runHook();
      expect(commit.status, commit.stderr).toBe(0);
      expect(commit.stderr).toContain("Guide check failed");
      expect(readFileSync(called, "utf8").trim().split(/ *\n/)).toEqual([
        `next typegen ${api}`,
        "next typegen apps/web",
        "lint-staged",
        "npm run -s check:guides",
      ]);
    },
  );

  it.each(["pre-push", "pre-commit"])("stops %s if neither layout is present", (hook) => {
    install("next");
    install("lint-staged");
    const result = runHook(hook);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("src/tools/pre-push.ts");
    expect(existsSync(called)).toBe(false);
  });
});
