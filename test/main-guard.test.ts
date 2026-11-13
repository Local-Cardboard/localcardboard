import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The guard run as Claude Code runs a PreToolUse hook (the call as JSON on stdin,
// exit 2 and one line on stderr to stop it), against a temporary repository of
// its own: a main checkout on `main` and a linked worktree beside it.
describe("the main-guard hook", () => {
  const hook = resolve(".claude/hooks/main-guard.mjs");
  let home: string;
  let shared: string;
  let worktree: string;
  const git = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe" });

  beforeAll(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "main-guard-")));
    shared = join(home, "shared");
    worktree = join(home, "shared", ".claude", "worktrees", "t1");
    execFileSync("git", ["init", "-q", "-b", "main", shared]);
    git(shared, "config", "user.email", "test@example.com");
    git(shared, "config", "user.name", "test");
    writeFileSync(join(shared, "README.md"), "hello\n");
    writeFileSync(join(shared, ".gitignore"), "CLAUDE.local.md\n.claude/worktrees/\n");
    git(shared, "add", ".");
    git(shared, "commit", "-q", "-m", "first");
    git(shared, "branch", "design");
    git(shared, "worktree", "add", "-q", "-b", "t1", worktree);
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  const run = (call: object) => {
    const ran = spawnSync("node", [hook], { input: JSON.stringify(call), encoding: "utf8" });
    return { code: ran.status, said: ran.stdout + ran.stderr };
  };
  const edit = (file_path: string) =>
    run({ tool_name: "Edit", cwd: shared, tool_input: { file_path } });
  const passes = { code: 0, said: "" };
  const stopped = (said: RegExp) =>
    expect.objectContaining({ code: 2, said: expect.stringMatching(said) });
  const inWorktree = /^Make this change in a worktree.*\n$/;

  it("stops an edit in the shared folder on main, and lets the worktree, ignored files and other folders through", () => {
    expect(edit(join(shared, "README.md"))).toEqual(stopped(inWorktree));
    expect(edit(join(shared, "src", "new.ts"))).toEqual(stopped(inWorktree));
    expect(edit(join(worktree, "README.md"))).toEqual(passes);
    expect(edit(join(worktree, "src", "new.ts"))).toEqual(passes);
    expect(edit(join(shared, "CLAUDE.local.md"))).toEqual(passes);
    expect(edit(join(home, "scratch", "notes.md"))).toEqual(passes);
  });
});
