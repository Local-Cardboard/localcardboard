import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const TOOL = resolve("src/tools/graph-extract.ts");
const TSX = resolve("node_modules/.bin/tsx");
// The tool runs from the fixture, where tsx would find no tsconfig for the @/ paths.
const TSCONFIG = resolve("tsconfig.json");
const FAKE_KEY = "fake-key-for-the-test";

describe("npm run graph:extract", () => {
  // A git hook that runs the tests sets GIT_DIR and the like, which would point git at
  // this repository instead of the fixture.
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith("GIT_")) delete env[name];
  }
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_CONFIG_NOSYSTEM = "1";
  let root: string;
  let repo: string;
  let keyFile: string;
  let graphify: string;
  let log: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "graph-extract-")));
    repo = join(root, "repo");
    keyFile = join(root, "key");
    log = join(root, "graphify.log");
    graphify = join(root, "graphify");
    writeFileSync(keyFile, `${FAKE_KEY}\n`);
    const record = `printf '%s\\n' "$*" "$ANTHROPIC_API_KEY" "$(pwd)" > '${log}'`;
    writeFileSync(graphify, `#!/bin/sh\n${record}\nexit "\${GRAPHIFY_EXIT:-0}"\n`);
    chmodSync(graphify, 0o755);
    execFileSync("git", ["init", "-q", "--template=", "-b", "main", repo], { env });
    mkdirSync(join(repo, "docs"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const run = (cwd: string, args: string[] = [], extra: Record<string, string> = {}) => {
    const done = spawnSync(TSX, ["--tsconfig", TSCONFIG, TOOL, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...env, HOME: root, LCB_GRAPHIFY: graphify, ...extra },
    });
    const given = existsSync(log) ? readFileSync(log, "utf8").split("\n") : [];
    return { code: done.status, said: done.stdout + done.stderr, given };
  };
  const EXTRACT =
    "extract . --backend claude --model claude-sonnet-5-5 --token-budget 6000 --allow-dedup-shrink";

  it("reads no key from the real home in a test", () => {
    const { code, said, given } = run(repo);
    expect(code).toBe(1);
    expect(said).toBe(
      `graph:extract: ENOENT: no such file or directory, open '${root}/.config/localcardboard/anthropic-api-key'\n`,
    );
    expect(given).toEqual([]);
  });

  it("prints how to use it and exits 0, without reading the key", () => {
    const { code, said, given } = run(repo, ["--help", "--key-file", join(root, "missing")]);
    expect(code).toBe(0);
    expect(said).toContain("npm run graph:extract [-- --allow-partial]");
    expect(given).toEqual([]);
  });

  it("runs graphify extract from the top of the main checkout, with the key in its environment only", () => {
    const { code, said, given } = run(join(repo, "docs"), ["--key-file", keyFile]);
    expect(code).toBe(0);
    expect(given).toEqual([EXTRACT, FAKE_KEY, repo, ""]);
    expect(said).not.toContain(FAKE_KEY);
    expect(run(repo, ["--key-file", keyFile, "--allow-partial"]).given[0]).toBe(
      `${EXTRACT} --allow-partial`,
    );
  });

  it("exits with graphify's code, adding nothing to what it printed", () => {
    expect(run(repo, ["--key-file", keyFile], { GRAPHIFY_EXIT: "3" })).toMatchObject({
      code: 3,
      said: "",
    });
  });

  it("runs nothing in a worktree, with an empty key, or with a flag it doesn't know", () => {
    const worktree = join(root, "worktree");
    execFileSync(
      "git",
      ["-C", repo, "commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", "start"],
      {
        env: {
          ...env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@example.com",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@example.com",
        },
      },
    );
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", worktree], { env });
    expect(run(worktree, ["--key-file", keyFile])).toEqual({
      code: 1,
      said: "graph:extract: run it in the main checkout: a worktree copies the main checkout's graph\n",
      given: [],
    });
    writeFileSync(keyFile, "\n");
    expect(run(repo, ["--key-file", keyFile])).toEqual({
      code: 1,
      said: `graph:extract: ${keyFile} is empty\n`,
      given: [],
    });
    const unknown = run(repo, ["--key-file", keyFile, "--backend", "gemini"]);
    expect(unknown.code).toBe(1);
    expect(unknown.said).toContain("Unknown option '--backend'");
    expect(unknown.given).toEqual([]);
  });
});
