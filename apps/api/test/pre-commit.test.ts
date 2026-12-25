import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gitFixtureEnv, worktreeRoot } from "./git-fixture";

const root = worktreeRoot(join(import.meta.dirname, ".."));
const DOWNLOADERS = ["npx", "npm", "bunx", "bun"];
// next typegen itself runs npm install for the first three, and downloads the last.
const TYPES = [
  "typescript/package.json",
  "@types/react/index.d.ts",
  "@types/node/index.d.ts",
  "@next/swc-linux-x64-gnu/package.json",
  "@next/swc-linux-x64-gnu/next-swc.linux-x64-gnu.node",
];
const DEPENDENCIES = [".bin/next", ".bin/lint-staged", ...TYPES];

let dir: string;
let checkout: string;
let called: string;

function hookPath(hook: string): string {
  return execFileSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-path", `hooks/${hook}`],
    {
      cwd: checkout,
      env: gitFixtureEnv(),
      encoding: "utf8",
    },
  ).trim();
}

function runHook(hook = "pre-commit", input = "refs from git\n") {
  return spawnSync(hookPath(hook), ["upstream", "remote with spaces"], {
    input,
    cwd: checkout,
    env: { ...gitFixtureEnv(), PATH: `${join(dir, "stubs")}:${process.env.PATH}` },
    encoding: "utf8",
  });
}

function write(path: string, content: string): void {
  mkdirSync(dirname(join(checkout, path)), { recursive: true });
  writeFileSync(join(checkout, path), content, { mode: 0o755 });
}

function install(dependencies = DEPENDENCIES): void {
  for (const path of dependencies) {
    write(`node_modules/${path}`, `#!/bin/sh\necho "${path} $*" >> "${called}"\n`);
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lcb-git-hooks-"));
  checkout = join(dir, "checkout");
  called = join(dir, "called");
  const repo = join(dir, "repo");
  const env = gitFixtureEnv();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env });
  mkdirSync(repo);
  git("init", "-q", "--template=");
  git("commit", "--allow-empty", "-qm", "start");
  git("worktree", "add", "-q", "--detach", checkout);
  for (const path of ["package.json", "tools/install-git-hooks.ts", "tools/git-hooks"]) {
    cpSync(join(root, path), join(repo, path), { recursive: true });
  }
  execFileSync(process.execPath, ["tools/install-git-hooks.ts"], { cwd: repo, env });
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

  it.each(DEPENDENCIES)("stops before running anything when only %s is missing", (missing) => {
    install(DEPENDENCIES.filter((path) => path !== missing));

    const result = runHook();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("bun install --frozen-lockfile");
    expect(existsSync(called)).toBe(false);
  });
});

it.each(TYPES)(
  "the pre-push hook stops before running anything when only %s is missing",
  (missing) => {
    install(DEPENDENCIES.filter((path) => path !== missing));
    write("src/tools/pre-push.ts", `require("node:fs").writeFileSync("${called}", "")`);

    const result = runHook("pre-push");

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("bun install --frozen-lockfile");
    expect(existsSync(called)).toBe(false);
  },
);

it("lets a push that only deletes remote refs through without installed dependencies", () => {
  const deleted = `(delete) ${"0".repeat(40)} refs/heads/old ${"a".repeat(40)}\n`;
  const pushed = `refs/heads/new ${"b".repeat(40)} refs/heads/new ${"0".repeat(40)}\n`;

  const deletion = runHook("pre-push", deleted);
  expect(deletion.status, deletion.stderr).toBe(0);
  expect(deletion.stdout).toBe("pre-push: nothing to check.\n");

  const both = runHook("pre-push", deleted + pushed);
  expect(both.status).toBe(1);
  expect(both.stderr).toContain("bun install --frozen-lockfile");
});

describe("hooks installed by another worktree", () => {
  it.each([".", "apps/api"])(
    "checks the backend in %s and forwards push input and failure",
    (api) => {
      write(
        `${api}/src/tools/pre-push.ts`,
        `import { readFileSync } from "node:fs";
         console.log(JSON.stringify(process.argv.slice(2)));
         process.stdout.write(readFileSync(0));
         process.exit(7);`,
      );
      install();
      const push = runHook("pre-push");
      expect(push.status, push.stderr).toBe(7);
      expect(push.stdout).toBe('["upstream","remote with spaces"]\nrefs from git\n');

      write("apps/web/package.json", "{}");
      const guides = api === "." ? "src/tools/check-guides.ts" : "tools/check-guides.ts";
      write(guides, 'console.log("guides checked"); process.exit(1);');
      const commit = runHook();
      expect(commit.status, commit.stderr).toBe(0);
      expect(commit.stdout).toBe("guides checked\n");
      expect(commit.stderr).toContain("Guide check failed");
      expect(readFileSync(called, "utf8").trim().split(/ *\n/)).toEqual([
        `.bin/next typegen ${api}`,
        ".bin/next typegen apps/web",
        ".bin/lint-staged",
      ]);
    },
  );

  it.each(["pre-push", "pre-commit"])("stops %s if neither layout is present", (hook) => {
    install();
    const result = runHook(hook);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("src/tools/pre-push.ts");
    expect(existsSync(called)).toBe(false);
  });

  it.each(["pre-push", "pre-commit"])("runs the checkout's own %s if it has one", (hook) => {
    write(`tools/git-hooks/${hook}`, 'echo "own $*"; cat; exit 7');
    const result = runHook(hook);
    expect(result.status, result.stderr).toBe(7);
    expect(result.stdout).toBe("own upstream remote with spaces\nrefs from git\n");
  });

  it("makes an installed hook executable again and names a hook of the user's that stops", () => {
    const env = gitFixtureEnv();
    const repo = join(dir, "repo");
    chmodSync(hookPath("pre-push"), 0o644);
    execFileSync("npm", ["run", "prepare"], { cwd: repo, env });
    expect(statSync(hookPath("pre-push")).mode & 0o111).toBe(0o111);

    execFileSync("git", ["config", "--unset-all", "include.path"], { cwd: repo, env });
    mkdirSync(join(repo, ".git/hooks"), { recursive: true });
    writeFileSync(join(repo, ".git/hooks/post-checkout"), "#!/bin/sh\n", { mode: 0o755 });
    symlinkSync("gone", join(repo, ".git/hooks/pre-rebase"));
    const again = spawnSync(process.execPath, ["tools/install-git-hooks.ts"], {
      cwd: repo,
      env,
      encoding: "utf8",
    });
    expect(again.stderr).toMatch(/These in .*\/\.git\/hooks stop: post-checkout\n/);
  });

  it("names the user's own pre-commit, but not a hook an older commit installed", () => {
    const env = gitFixtureEnv();
    const repo = join(dir, "repo");
    const own = join(dir, "own-hooks");
    mkdirSync(own);
    writeFileSync(join(own, "pre-commit"), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(join(own, "pre-push"), '#!/bin/sh\nif [ "$SKIP_SIMPLE_GIT_HOOKS" = "1" ]; then', {
      mode: 0o755,
    });
    execFileSync("git", ["config", "--unset-all", "include.path"], { cwd: repo, env });
    const config = join(dir, "global-config");
    writeFileSync(config, `[core]\n\thooksPath = ${own}\n`);

    const again = spawnSync(process.execPath, ["tools/install-git-hooks.ts"], {
      cwd: repo,
      env: { ...env, GIT_CONFIG_GLOBAL: config },
      encoding: "utf8",
    });

    expect(again.stderr).toMatch(/own-hooks stop: pre-commit\n/);
  });

  it("installs where hooks were turned off by pointing Git at a file", () => {
    const env = gitFixtureEnv();
    const repo = join(dir, "repo");
    execFileSync("git", ["config", "--unset-all", "include.path"], { cwd: repo, env });
    execFileSync("git", ["config", "core.hooksPath", "/dev/null"], { cwd: repo, env });

    const again = spawnSync(process.execPath, ["tools/install-git-hooks.ts"], {
      cwd: repo,
      env,
      encoding: "utf8",
    });

    expect(again.status, again.stderr).toBe(0);
    expect(hookPath("pre-push")).toBe(join(realpathSync(dir), "repo/.git/lcb-hooks/pre-push"));
  });

  // simple-git-hooks, which older commits install with, writes to this folder or .git/hooks.
  it("keeps the hooks Git runs out of an older commit's reach", () => {
    const lookup = spawnSync("git", ["config", "--local", "core.hooksPath"], {
      cwd: checkout,
      env: gitFixtureEnv(),
      encoding: "utf8",
    });
    expect(lookup.stdout).toBe("");
    expect(hookPath("pre-push")).toBe(join(realpathSync(dir), "repo/.git/lcb-hooks/pre-push"));
  });
});

describe("fast-path tools/pre-commit.ts", () => {
  function setupFastCheckout() {
    const env = gitFixtureEnv();
    const git = (...args: string[]) => execFileSync("git", args, { cwd: checkout, env });
    install([...DEPENDENCIES, ".bin/oxfmt", ".bin/oxlint"]);
    for (const file of [
      "tools/git-hooks/pre-commit",
      "tools/pre-commit.ts",
      "tools/ensure-typegen.ts",
      ".oxfmtrc.jsonc",
    ]) {
      mkdirSync(dirname(join(checkout, file)), { recursive: true });
      cpSync(join(root, file), join(checkout, file));
    }
    write("apps/api/src/tools/pre-push.ts", "export {};\n");
    write("apps/web/package.json", "{}\n");
    write(
      "tools/check-guides.ts",
      `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(called)}, "guides\\n");\n`,
    );
    write(".gitignore", "node_modules/\n");
    write("README.md", "# Title\n");
    write("apps/api/src/lib/a.ts", "export const a = 1;\n");
    write("apps/web/app/page.tsx", "export default function P() { return null; }\n");
    git("add", "-A");
    git("commit", "--no-verify", "-qm", "base");
    return { git };
  }

  function runFastCommit() {
    rmSync(called, { force: true });
    const result = runHook("pre-commit");
    const log = existsSync(called) ? readFileSync(called, "utf8").trim().split(/ *\n/) : [];
    return { ...result, log };
  }

  it("skips typegen, lint-staged, oxlint, and oxfmt on docs-only commits while running check-guides", () => {
    const { git } = setupFastCheckout();
    write("README.md", "# Updated\n");
    git("add", "README.md");
    const result = runFastCommit();
    expect(result.status, result.stderr).toBe(0);
    expect(result.log).toEqual(["guides"]);
  });

  it("runs direct oxfmt and oxlint in parallel for clean-staged API edits without lint-staged or guides", () => {
    const { git } = setupFastCheckout();
    write("apps/api/src/lib/a.ts", "export const a = 2;\n");
    git("add", "apps/api/src/lib/a.ts");
    const result = runFastCommit();
    expect(result.status, result.stderr).toBe(0);
    expect(result.log[0]).toBe(".bin/next typegen apps/api");
    expect(result.log.slice(1).toSorted()).toEqual([
      ".bin/oxfmt --check --no-error-on-unmatched-pattern apps/api/src/lib/a.ts",
      ".bin/oxlint --type-aware --max-warnings 0 --no-error-on-unmatched-pattern apps/api/src/lib/a.ts",
    ]);
  });

  it("runs check-guides when any code file is deleted or renamed", () => {
    const { git } = setupFastCheckout();
    git("rm", "-q", "apps/api/src/lib/a.ts");
    const result = runFastCommit();
    expect(result.status, result.stderr).toBe(0);
    expect(result.log).toContain("guides");
  });

  it("falls back to lint-staged whenever a staged file also has unstaged edits", () => {
    const { git } = setupFastCheckout();
    write("apps/api/src/lib/a.ts", "export const a = 2;\n");
    git("add", "apps/api/src/lib/a.ts");
    write("apps/api/src/lib/a.ts", "export const a = 3;\n");
    const result = runFastCommit();
    expect(result.status, result.stderr).toBe(0);
    expect(result.log).toEqual([".bin/next typegen apps/api", ".bin/lint-staged"]);
  });
});
