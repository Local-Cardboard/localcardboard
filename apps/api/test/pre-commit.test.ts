import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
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

let sharedDir: string;
let sharedCheckout: string;
let sharedCalled: string;
let dir: string;
let checkout: string;
let called: string;
let ownDir: string | undefined;

function makeFixtureRepo() {
  const folder = mkdtempSync(join(tmpdir(), "lcb-git-hooks-"));
  const worktree = join(folder, "checkout");
  const log = join(folder, "called");
  const repo = join(folder, "repo");
  const env = gitFixtureEnv();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env });
  mkdirSync(repo);
  git("init", "-q", "--template=");
  git("commit", "--allow-empty", "-qm", "start");
  git("worktree", "add", "-q", "--detach", worktree);
  for (const path of ["package.json", "tools/install-git-hooks.ts", "tools/git-hooks"]) {
    cpSync(join(root, path), join(repo, path), { recursive: true });
  }
  execFileSync(process.execPath, ["tools/install-git-hooks.ts"], { cwd: repo, env });
  mkdirSync(join(folder, "stubs"));
  for (const tool of DOWNLOADERS) {
    writeFileSync(
      join(folder, "stubs", tool),
      `#!/bin/sh\necho "${tool} $*" >> "${log}"\nexit 1\n`,
    );
    chmodSync(join(folder, "stubs", tool), 0o755);
  }
  return { folder, worktree, log };
}

function useFreshRepo(): void {
  const fresh = makeFixtureRepo();
  ownDir = fresh.folder;
  dir = fresh.folder;
  checkout = fresh.worktree;
  called = fresh.log;
}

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

beforeAll(() => {
  const shared = makeFixtureRepo();
  sharedDir = shared.folder;
  sharedCheckout = shared.worktree;
  sharedCalled = shared.log;
});

afterAll(() => {
  rmSync(sharedDir, { recursive: true, force: true });
});

beforeEach(() => {
  ownDir = undefined;
  dir = sharedDir;
  checkout = sharedCheckout;
  called = sharedCalled;
  rmSync(sharedCalled, { force: true });
  execFileSync("git", ["reset", "-q"], { cwd: sharedCheckout, env: gitFixtureEnv() });
  for (const entry of readdirSync(sharedCheckout)) {
    if (entry !== ".git") rmSync(join(sharedCheckout, entry), { recursive: true, force: true });
  }
});

afterEach(() => {
  if (ownDir) rmSync(ownDir, { recursive: true, force: true });
});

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
      write(`${api}/src/staged.ts`, "export const ok = true;\n");
      write("apps/web/src/staged.tsx", "export const page = 1;\n");
      execFileSync("git", ["add", `${api}/src/staged.ts`, "apps/web/src/staged.tsx"], {
        cwd: checkout,
        env: gitFixtureEnv(),
      });
      const guides = api === "." ? "src/tools/check-guides.ts" : "tools/check-guides.ts";
      write(guides, 'console.log("guides checked"); process.exit(1);');
      const commit = runHook();
      expect(commit.status, commit.stderr).toBe(0);
      expect(commit.stdout).toBe("guides checked\n");
      expect(commit.stderr).toContain("Guide check failed");
      const invoked = readFileSync(called, "utf8").trim().split(/ *\n/);
      expect(invoked.slice(0, 2).sort()).toEqual([
        `.bin/next typegen ${api}`,
        ".bin/next typegen apps/web",
      ]);
      expect(invoked.slice(2)).toEqual([".bin/lint-staged"]);
    },
  );

  it("scopes next typegen to staged JS/TS apps and skips it for non-JS/TS commits", () => {
    write("apps/api/src/tools/pre-push.ts", "process.exit(0);\n");
    write("apps/web/package.json", "{}");
    write("tools/check-guides.ts", "process.exit(0);\n");
    install();
    const stage = (...files: string[]) => {
      execFileSync("git", ["reset", "-q"], { cwd: checkout, env: gitFixtureEnv() });
      rmSync(called, { force: true });
      for (const file of files) write(file, "content\n");
      execFileSync("git", ["add", ...files], { cwd: checkout, env: gitFixtureEnv() });
      const res = runHook();
      expect(res.status, res.stderr).toBe(0);
      return readFileSync(called, "utf8").trim().split(/ *\n/);
    };

    // Docs / shell / Rust-only commit skips both next typegen calls.
    expect(stage("README.md", "tools/heavy.sh")).toEqual([".bin/lint-staged"]);
    // API-only TS commit runs only API typegen.
    expect(stage("apps/api/src/sample.ts")).toEqual([
      ".bin/next typegen apps/api",
      ".bin/lint-staged",
    ]);
    // Web-only TSX commit runs only web typegen.
    expect(stage("apps/web/src/page.tsx")).toEqual([
      ".bin/next typegen apps/web",
      ".bin/lint-staged",
    ]);
  });

  it.each(["pre-push", "pre-commit"])("stops %s if neither layout is present", (hook) => {
    install();
    const result = runHook(hook);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("src/tools/pre-push.ts");
    expect(existsSync(called)).toBe(false);
  });

  it("makes an installed hook executable again and names a hook of the user's that stops", () => {
    useFreshRepo();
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
    useFreshRepo();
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
});

describe("commit subjects", () => {
  const source = readFileSync(join(root, "tools/git-hooks/commit-msg"), "utf8");
  it("shares the scoped title pattern with pull requests", () => {
    const workflow = readFileSync(join(root, ".github/workflows/pr-title.yml"), "utf8");
    const pattern = /pattern='[^']+'/.exec(workflow)?.[0];
    expect(pattern).toBeDefined();
    expect(source).toContain(pattern);
  });

  it.each([
    ["fix(web): keep the selected shop", 0],
    ["feat(search-api)!: rename a field", 0],
    ["fix: lost scope", 1],
    ["fix(Web): uppercase", 1],
    ["fix(api):  extra space", 1],
    ["fix(api): ", 1],
    ["no scope\n\nfix(api): in the body", 1],
  ])("checks only the subject of %j", (message, status) => {
    write("tools/git-hooks/commit-msg", source);
    write("message file", message);
    const result = spawnSync(hookPath("commit-msg"), ["message file"], {
      cwd: checkout,
      env: gitFixtureEnv(),
    });
    expect(result.status).toBe(status);
    expect(result.stderr.toString()).toBe(
      status === 0 ? "" : "Use a scoped subject such as fix(api): preserve slashes in card names\n",
    );
  });

  it("preserves an installed personal hook and skips checkouts without the new dispatcher", () => {
    useFreshRepo();
    const hook = hookPath("commit-msg");
    expect(spawnSync(hook, ["missing"], { cwd: checkout, env: gitFixtureEnv() }).status).toBe(0);
    writeFileSync(hook, "#!/bin/sh\necho personal\nexit 9\n");
    execFileSync(process.execPath, ["tools/install-git-hooks.ts"], {
      cwd: join(dir, "repo"),
      env: gitFixtureEnv(),
    });
    const personal = spawnSync(hook, [], { cwd: checkout, env: gitFixtureEnv(), encoding: "utf8" });
    expect(personal.status).toBe(9);
    expect(personal.stdout).toBe("personal\n");
  });
});
