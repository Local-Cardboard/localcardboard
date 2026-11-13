import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GithubError, githubReader } from "@/tools/pr-check/github";
import { localGit, tidy } from "@/tools/pr-check/tidy";
import type { Condition, PrMerger } from "@/tools/pr-check/types";
import {
  gitStandIn,
  HEAD_BRANCH,
  LAST_COMMIT,
  MAIN_CHECKOUT,
  mergerStandIn,
  ranPrMerge,
  standIn,
} from "./pr-check/stand-in";

// #321: after a merge pr:merge removes the ticket's worktree and local branches
// (spec #311, "The check-and-merge script"), through its run function with
// stand-ins for GitHub and git, then tidy() over real git in a scratch repo.
const met: Condition = { name: "met", waits: async () => [] };
const BUILDER = "/home/lcb-claude/.t3/worktrees/localcardboard/t3-4dd088e0";
const T3 = `t3/${HEAD_BRANCH}`;
const BASE = "26fd2851c0ffee0000000000000000000000beef";
const MERGED = "Merged #319 at 43d59a8: pr:merge checks a PR, then merges it";

/** A builder's worktree, outside the repo's folder, on the ticket's branch beside T3 Code's. */
const builder = (facts: Parameters<typeof gitStandIn>[0] = {}) =>
  gitStandIn({
    worktrees: [{ path: BUILDER, branch: HEAD_BRANCH }],
    branches: { [HEAD_BRANCH]: LAST_COMMIT, [T3]: BASE },
    history: { [LAST_COMMIT]: [BASE] },
    ...facts,
  });

describe("pr:merge's tidy", () => {
  it("removes the worktree found by the PR's branch, then both local branches", async () => {
    const git = builder();

    const { code, printed } = await ranPrMerge(["319"], standIn(), mergerStandIn(), {
      conditions: [met],
      git,
    });

    expect(git.changed).toEqual([`remove ${BUILDER}`, `delete ${HEAD_BRANCH}`, `delete ${T3}`]);
    expect(printed).toBe(
      `${MERGED}\nRemoved worktree ${BUILDER}.\nDeleted branch ${HEAD_BRANCH}.\nDeleted branch ${T3}.`,
    );
    expect(code).toBe(0);
  });

  it("keeps a worktree with uncommitted changes, and its branch, and says so", async () => {
    const git = builder({ dirty: [BUILDER] });

    const { code, printed } = await ranPrMerge(["319"], standIn(), mergerStandIn(), {
      conditions: [met],
      git,
    });

    expect(git.changed).toEqual([`delete ${T3}`]);
    expect(printed).toBe(
      `${MERGED}\nKept worktree ${BUILDER} and branch ${HEAD_BRANCH}: it has uncommitted ` +
        `changes.\nDeleted branch ${T3}.`,
    );
    expect(code).toBe(0);
  });

  it("merges a PR with no local worktree or branch, saying nothing more", async () => {
    const git = gitStandIn();

    const { code, printed } = await ranPrMerge(["319"], standIn(), mergerStandIn(), {
      conditions: [met],
      git,
    });

    expect(printed).toBe(MERGED);
    expect(git.changed).toEqual([]);
    expect(code).toBe(0);
  });

  it("removes nothing when the merge fails", async () => {
    const git = builder();
    const refused = mergerStandIn("9f1c2e0b6d4a8f3e5c7b9a1d2e4f6a8c0b2d4e6f");

    const { code } = await ranPrMerge(["319"], standIn(), refused, { conditions: [met], git });

    expect(code).toBe(5);
    expect(git.changed).toEqual([]);
  });

  it("tidies a merge GitHub made even when gh failed afterwards", async () => {
    const github = standIn();
    let reads = 0;
    const merged = {
      ...github,
      async pullRequest(pr: number) {
        return ++reads === 1
          ? github.pullRequest(pr)
          : { commit: LAST_COMMIT, state: "merged" as const, branch: HEAD_BRANCH };
      },
    };
    const merger: PrMerger = {
      editBody: async () => {},
      async merge() {
        throw new GithubError("gh: connection reset", false);
      },
    };
    const git = builder();

    const { code } = await ranPrMerge(["319"], merged, merger, { conditions: [met], git });

    expect(code).toBe(0);
    expect(git.changed).toEqual([`remove ${BUILDER}`, `delete ${HEAD_BRANCH}`, `delete ${T3}`]);
  });

  it("sees that it runs from the worktree when the folder's name starts with two dots", () => {
    const git = builder({ cwd: `${BUILDER}/..session` });

    expect(tidy(HEAD_BRANCH, LAST_COMMIT, git)[0]).toBe(
      `Kept worktree ${BUILDER} and branch ${HEAD_BRANCH}: pr:merge runs from it.`,
    );
    expect(git.changed).toEqual([`delete ${T3}`]);
  });

  it("keeps a worktree whose branch can't be read, since its commits can't be checked", () => {
    const git = builder({ branches: { [T3]: BASE } });

    expect(tidy(HEAD_BRANCH, LAST_COMMIT, git)).toEqual([
      `Kept worktree ${BUILDER} and branch ${HEAD_BRANCH}: its branch's last commit couldn't be read.`,
      `Deleted branch ${T3}.`,
    ]);
    expect(git.changed).toEqual([`delete ${T3}`]);
  });

  it("never removes the folder it runs from, nor the main checkout", () => {
    const fromInside = builder({ cwd: `${BUILDER}/src/tools` });
    const onMain = gitStandIn({
      worktrees: [],
      branches: { [HEAD_BRANCH]: LAST_COMMIT },
    });
    onMain.worktrees = () => [{ path: MAIN_CHECKOUT, branch: HEAD_BRANCH }];

    expect(tidy(HEAD_BRANCH, LAST_COMMIT, fromInside)).toEqual([
      `Kept worktree ${BUILDER} and branch ${HEAD_BRANCH}: pr:merge runs from it.`,
      `Deleted branch ${T3}.`,
    ]);
    expect(tidy(HEAD_BRANCH, LAST_COMMIT, onMain)).toEqual([]);
    expect(fromInside.changed).toEqual([`delete ${T3}`]);
    expect(onMain.changed).toEqual([]);
  });

  it("keeps a branch with commits the merged PR doesn't have", () => {
    const git = builder({ branches: { [HEAD_BRANCH]: LAST_COMMIT, [T3]: "c0ffee" } });

    expect(tidy(HEAD_BRANCH, LAST_COMMIT, git)).toEqual([
      `Removed worktree ${BUILDER}.`,
      `Deleted branch ${HEAD_BRANCH}.`,
      `Kept branch ${T3}: it has commits the merged PR doesn't.`,
    ]);
  });

  it("keeps a clean worktree whose branch has commits the merged PR doesn't, and its branch", () => {
    const git = builder({ branches: { [HEAD_BRANCH]: "c0ffee", [T3]: BASE } });

    expect(tidy(HEAD_BRANCH, LAST_COMMIT, git)).toEqual([
      `Kept worktree ${BUILDER} and branch ${HEAD_BRANCH}: it has commits the merged PR doesn't.`,
      `Deleted branch ${T3}.`,
    ]);
    expect(git.changed).toEqual([`delete ${T3}`]);
  });

  it("keeps a worktree with another worktree's folder inside it, and its branch", () => {
    const inner = `${BUILDER}/.claude/worktrees/m13-400`;
    const git = builder({
      worktrees: [
        { path: BUILDER, branch: HEAD_BRANCH },
        { path: inner, branch: "m13-400" },
      ],
    });

    expect(tidy(HEAD_BRANCH, LAST_COMMIT, git)).toEqual([
      `Kept worktree ${BUILDER} and branch ${HEAD_BRANCH}: worktree ${inner} is inside it.`,
      `Deleted branch ${T3}.`,
    ]);
    expect(git.changed).toEqual([`delete ${T3}`]);
  });

  it("finds a session's worktree checked out on T3 Code's branch too", () => {
    const session = `${MAIN_CHECKOUT}/.claude/worktrees/m13-319`;
    const git = builder({ worktrees: [{ path: session, branch: T3 }] });

    expect(tidy(HEAD_BRANCH, LAST_COMMIT, git)).toEqual([
      `Removed worktree ${session}.`,
      `Deleted branch ${HEAD_BRANCH}.`,
      `Deleted branch ${T3}.`,
    ]);
  });

  describe("when the tidy itself fails, the merge still exits 0 and the failure is printed", () => {
    const failing = (said: string) => () => {
      throw Object.assign(new Error("Command failed: git"), { stderr: `fatal: ${said}\nmore` });
    };
    const merged = async (git: ReturnType<typeof builder>) =>
      ranPrMerge(["319"], standIn(), mergerStandIn(), { conditions: [met], git });

    it("when the worktrees can't be listed, keeping every branch", async () => {
      const git = builder();
      git.worktrees = failing("not a git repository");

      const { code, printed } = await merged(git);

      expect(printed).toBe(`${MERGED}\nCouldn't tidy this clone: fatal: not a git repository`);
      expect(git.changed).toEqual([]);
      expect(code).toBe(0);
    });

    it("when a worktree's changes can't be read, keeping it and its branch", async () => {
      const git = builder();
      git.dirty = failing("index file corrupt");

      const { code, printed } = await merged(git);

      expect(printed).toBe(
        `${MERGED}\nKept worktree ${BUILDER} and branch ${HEAD_BRANCH}: its changes couldn't ` +
          `be read (fatal: index file corrupt).\nDeleted branch ${T3}.`,
      );
      expect(git.changed).toEqual([`delete ${T3}`]);
      expect(code).toBe(0);
    });

    it("when a worktree can't be removed, keeping its branch", async () => {
      const git = builder();
      git.removeWorktree = failing("cannot remove a locked working tree");

      const { code, printed } = await merged(git);

      expect(printed).toBe(
        `${MERGED}\nCouldn't remove worktree ${BUILDER}: fatal: cannot remove a locked ` +
          `working tree\nDeleted branch ${T3}.`,
      );
      expect(git.changed).toEqual([`delete ${T3}`]);
      expect(code).toBe(0);
    });

    it("when a branch can't be deleted, going on to the next", async () => {
      const git = builder();
      const deleteBranch = git.deleteBranch;
      git.deleteBranch = (name) =>
        name === HEAD_BRANCH ? failing("cannot lock ref")() : deleteBranch(name);

      const { code, printed } = await merged(git);

      expect(printed).toBe(
        `${MERGED}\nRemoved worktree ${BUILDER}.\nCouldn't delete branch ${HEAD_BRANCH}: ` +
          `fatal: cannot lock ref\nDeleted branch ${T3}.`,
      );
      expect(git.changed).toEqual([`remove ${BUILDER}`, `delete ${T3}`]);
      expect(code).toBe(0);
    });
  });

  it("reads the PR's head branch from GitHub", async () => {
    const github = githubReader(() =>
      JSON.stringify({
        head: { sha: LAST_COMMIT, ref: HEAD_BRANCH },
        state: "open",
        merged: false,
      }),
    );

    expect(await github.pullRequest(319)).toEqual({
      commit: LAST_COMMIT,
      state: "open",
      branch: HEAD_BRANCH,
    });
  });
});

describe("pr:merge's tidy over real git", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  const run = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

  it("removes a clean worktree outside the repo and its branches, and keeps a dirty one", () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "pr-merge-tidy-")));
    const repo = join(dir, "repo");
    run(dir, "init", "-q", "-b", "main", repo);
    run(
      repo,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "a",
    );
    const add = (name: string) => {
      const path = join(dir, "worktrees", name);
      run(repo, "branch", `t3/${name}`);
      run(repo, "worktree", "add", "-q", "-b", name, path, `t3/${name}`);
      run(
        path,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        name,
      );
      return { path, tip: run(path, "rev-parse", "HEAD") };
    };
    const clean = add("m13-1-clean");
    const dirty = add("m13-2-dirty");
    writeFileSync(join(dirty.path, "notes.txt"), "not committed");
    const git = localGit(repo);

    expect(tidy("m13-1-clean", clean.tip, git)).toEqual([
      `Removed worktree ${clean.path}.`,
      "Deleted branch m13-1-clean.",
      "Deleted branch t3/m13-1-clean.",
    ]);
    expect(tidy("m13-2-dirty", dirty.tip, git)).toEqual([
      `Kept worktree ${dirty.path} and branch m13-2-dirty: it has uncommitted changes.`,
      "Deleted branch t3/m13-2-dirty.",
    ]);
    expect(existsSync(clean.path)).toBe(false);
    expect(existsSync(join(dirty.path, "notes.txt"))).toBe(true);
    expect(run(repo, "branch", "--format=%(refname:short)").split("\n")).toEqual([
      "m13-2-dirty",
      "main",
    ]);
  });

  // #377 (A4), Hydrogen's H1: the merge happened on GitHub, so the main checkout
  // is pulled before its package.json is read for the hook.
  it("pulls main before reinstalling the hook, and fails when the install says so", () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "pr-merge-hook-")));
    const commit = (cwd: string, message: string) =>
      run(
        cwd,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        message,
      );
    const origin = join(dir, "origin");
    run(dir, "init", "-q", "-b", "main", origin);
    commit(origin, "a");
    const repo = join(dir, "repo");
    run(dir, "clone", "-q", origin, repo);
    commit(origin, "the merged PR");
    const worktree = join(dir, "ticket");
    run(repo, "worktree", "add", "-q", "-b", "ticket", worktree);
    const seen: string[] = [];
    const install = (main: string) => {
      seen.push(`${main} at ${run(main, "log", "-1", "--format=%s")}`);
      return "";
    };

    expect(localGit(worktree, install).reinstallHook()).toBe(repo);
    expect(seen).toEqual([`${repo} at the merged PR`]);
    const failing = localGit(worktree, () => "[ERROR], Was not able to set git hooks. Error: x");
    expect(() => failing.reinstallHook()).toThrow("Was not able to set git hooks");
    run(repo, "checkout", "-q", "-b", "elsewhere");
    expect(() => localGit(worktree, install).reinstallHook()).toThrow("is on elsewhere, not main");
  });
});
