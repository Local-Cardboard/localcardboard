import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
    // When git can't answer (an index it can't read), the edit goes through.
    const index = join(shared, ".git", "index");
    const kept = readFileSync(index);
    writeFileSync(index, "not an index");
    try {
      expect(edit(join(shared, "README.md"))).toEqual(passes);
    } finally {
      writeFileSync(index, kept);
    }
  });

  it("stops a commit and a branch switch in the shared folder, and lets a branch Ronny named through", () => {
    const bash = (command: string) =>
      run({ tool_name: "Bash", cwd: shared, tool_input: { command } });
    const inWorktreeCommit = /^Commit in your worktree.*\n$/;
    const named = /LCB_RONNY_NAMED_BRANCH=1 git switch <branch>\n$/;
    expect(bash("git commit -m x")).toEqual(stopped(inWorktreeCommit));
    expect(bash("cd src && git -c core.editor=true commit")).toEqual(stopped(inWorktreeCommit));
    expect(bash("git switch -c t1")).toEqual(stopped(named));
    expect(bash("git switch --detach main")).toEqual(stopped(named));
    expect(bash("git checkout -btopic")).toEqual(stopped(named));
    // A name only a remote has: git would make the local branch from it.
    git(shared, "update-ref", "refs/remotes/origin/topic", "HEAD");
    expect(bash("git checkout topic")).toEqual(stopped(named));
    expect(bash("git checkout README.md")).toEqual(passes);
    // `-` goes back to the branch the folder was on before: here, design.
    git(shared, "switch", "-q", "design");
    git(shared, "switch", "-q", "main");
    expect(bash("git checkout -")).toEqual(stopped(named));
    expect(bash("git checkout design")).toEqual(stopped(named));
    expect(bash("git switch main")).toEqual(passes);
    expect(bash("git pull")).toEqual(passes);
    expect(bash("git checkout -- README.md")).toEqual(passes);
    expect(bash(`git -C ${worktree} commit -m x`)).toEqual(passes);
    expect(bash(`cd ${worktree} && git commit -m x`)).toEqual(passes);
    // A quoted path is emptied by call.mjs: the folder is unknown, so the commit goes through.
    expect(bash(`cd "${worktree}" && git commit -m x`)).toEqual(passes);
    expect(bash(`git -C "${worktree}" commit -m x`)).toEqual(passes);
    expect(bash("LCB_RONNY_NAMED_BRANCH=1 git switch design")).toEqual(passes);
    // Once it is on the branch Ronny named, edits and commits there go through.
    git(shared, "switch", "-q", "design");
    try {
      expect(edit(join(shared, "README.md"))).toEqual(passes);
      expect(bash("git commit -m x")).toEqual(passes);
    } finally {
      git(shared, "switch", "-q", "main");
    }
  });

  it("lets one command make a worktree and then branch or commit inside it", () => {
    const bash = (command: string) =>
      run({ tool_name: "Bash", cwd: shared, tool_input: { command } });
    // The worktree's folder doesn't exist yet when the guard reads the command.
    const made = ".claude/worktrees/t2";
    expect(
      bash(`git worktree add --detach ${made} HEAD && cd ${made} && git checkout -b t2`),
    ).toEqual(passes);
    expect(
      bash(`git worktree add ${made} -b t2 origin/main && git -C ${made} commit -m x`),
    ).toEqual(passes);
    expect(bash(`git worktree add ${made} -b t2 && cd ${made}/src && git switch -c t3`)).toEqual(
      passes,
    );
    // A quoted path isn't shown to the guard, so it makes no exception: as before.
    const named = /LCB_RONNY_NAMED_BRANCH=1 git switch <branch>\n$/;
    expect(bash(`git worktree add "${made}" -b t2 && cd ${made} && git switch -c t3`)).toEqual(
      stopped(named),
    );
    expect(bash(`git worktree add "${made}" -b t2; cd missing; git commit -m x`)).toEqual(
      stopped(/^Commit in your worktree.*\n$/),
    );
    // A file as the path is no new worktree, and the guard still reads the rest.
    expect(bash("git worktree add README.md -b t2 && git commit -m x")).toEqual(
      stopped(/^Commit in your worktree.*\n$/),
    );
    // `-qb src` names a branch, and src/ is the shared folder's own.
    const inWorktreeCommit = /^Commit in your worktree.*\n$/;
    expect(bash(`git worktree add -qb src ${made} && git -C src commit -m x`)).toEqual(
      stopped(inWorktreeCommit),
    );
    // A folder already there with files in it is no new worktree.
    expect(bash("git worktree add .claude -b t2 && git -C .claude commit -m x")).toEqual(
      stopped(inWorktreeCommit),
    );
    expect(bash(`git worktree add "${made}" -b t2 && git -C .claude commit -m x`)).toEqual(
      stopped(inWorktreeCommit),
    );
    // A folder that is merely missing is still the shared folder it sits in.
    expect(bash("cd .claude/worktrees/none && git checkout -b t2")).toEqual(
      stopped(/LCB_RONNY_NAMED_BRANCH=1 git switch <branch>\n$/),
    );
  });

  it("stops a push to main from any folder, and lets a branch's own push through", () => {
    const push = (command: string, cwd = worktree) =>
      run({ tool_name: "Bash", cwd, tool_input: { command } });
    const viaPr = /^Never push to main.*\n$/;
    expect(push("git push origin main")).toEqual(stopped(viaPr));
    expect(push("git push origin HEAD:main", home)).toEqual(stopped(viaPr));
    expect(push("git push --force origin t1:refs/heads/main")).toEqual(stopped(viaPr));
    // A bare push from a folder on main pushes main.
    expect(push("git push", shared)).toEqual(stopped(viaPr));
    expect(push("git push origin HEAD", shared)).toEqual(stopped(viaPr));
    expect(push("git push --all origin")).toEqual(stopped(viaPr));
    expect(push("git push --tags origin", shared)).toEqual(passes);
    expect(push("git push --repo origin HEAD:main")).toEqual(stopped(viaPr));
    expect(push("git push -u origin HEAD")).toEqual(passes);
    expect(push("git push -u origin m15-385")).toEqual(passes);
    expect(push("git push")).toEqual(passes);
  });
});
