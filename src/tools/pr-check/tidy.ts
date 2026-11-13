import { execFileSync } from "node:child_process";
import { dirname, isAbsolute, relative, sep } from "node:path";

// #321: after a merge, pr:merge removes the ticket's worktree and local branches
// (spec #311, "The check-and-merge script"). GitHub deletes the remote branch
// itself (the repo's "delete branch on merge" setting), so gh is no longer asked
// to, and gh's own local tidying, which failed on a branch a worktree had checked
// out, is gone with it.

/** A worktree as `git worktree list` gives it; branch null when it is detached. */
export type Worktree = { path: string; branch: string | null };

/** The git calls the tidy makes, so tests can stand in for git and the folders. */
export type LocalGit = {
  /** The folder pr:merge runs from. */
  cwd: string;
  /** Every worktree, the main checkout first. */
  worktrees(): Worktree[];
  /** Whether the worktree has uncommitted changes, untracked files included. */
  dirty(path: string): boolean;
  removeWorktree(path: string): void;
  /** A local branch's last commit, or null when there is no such branch. */
  branchTip(name: string): string | null;
  /** Whether `ancestor` is `commit` or in its history; false when either is unknown here. */
  contains(commit: string, ancestor: string): boolean;
  deleteBranch(name: string): void;
  /**
   * #377 (A4): runs `npx simple-git-hooks` in the main checkout, reinstalling the
   * shared git hook from package.json, and returns that checkout's folder.
   */
  reinstallHook(): string;
};

/**
 * Removes the worktree and local branches of a merged PR whose head branch is
 * `branch` and last commit `commit`, and returns one line for each thing done or
 * kept. The branches are the head branch and T3 Code's `t3/<name>` beside it. A
 * worktree is found by its branch, wherever its folder is; the main checkout, the
 * one pr:merge runs from, one with another worktree's folder inside it, one with
 * uncommitted changes and one whose branch has commits the merged commit doesn't
 * are kept, with their branches. A branch is
 * deleted only when the merged commit holds all of it, so no commit that didn't
 * reach the PR is lost.
 */
export function tidy(branch: string, commit: string, git: LocalGit): string[] {
  const bare = branch.replace(/^t3\//, "");
  const names = [branch, branch === bare ? `t3/${bare}` : bare];
  const lines: string[] = [];
  const kept = new Set<string>();
  const attempt = (what: string, call: () => void) => {
    try {
      call();
      return true;
    } catch (error) {
      lines.push(`Couldn't ${what}: ${firstLine(error)}`);
      return false;
    }
  };
  const whyDirty = (path: string): string | null => {
    try {
      return git.dirty(path) ? "it has uncommitted changes" : null;
    } catch (error) {
      return `its changes couldn't be read (${firstLine(error)})`;
    }
  };
  const UNMERGED = "it has commits the merged PR doesn't";
  // A checked-out branch whose last commit can't be read can't be checked, so its
  // worktree is kept: the tip is read once, and removal never goes ahead on a miss.
  const whyUnmerged = (name: string): string | null => {
    const tip = git.branchTip(name);
    if (tip === null) return "its branch's last commit couldn't be read";
    return git.contains(commit, tip) ? null : UNMERGED;
  };
  const all = git.worktrees();
  const [main, ...others] = all;
  if (main?.branch && names.includes(main.branch)) kept.add(main.branch);
  for (const { path, branch: on } of others) {
    if (!on || !names.includes(on)) continue;
    // A worktree folder inside this one (say under its git-ignored
    // .claude/worktrees/) is another checkout that dirty() can't see.
    const nested = all.find((w) => w.path !== path && inside(w.path, path));
    // Containment is checked before the worktree goes, so a clean worktree whose
    // branch is kept isn't removed from under it.
    const keep = inside(git.cwd, path)
      ? "pr:merge runs from it"
      : nested
        ? `worktree ${nested.path} is inside it`
        : (whyUnmerged(on) ?? whyDirty(path));
    if (keep) {
      lines.push(`Kept worktree ${path} and branch ${on}: ${keep}.`);
      kept.add(on);
    } else if (attempt(`remove worktree ${path}`, () => git.removeWorktree(path)))
      lines.push(`Removed worktree ${path}.`);
    else kept.add(on);
  }
  for (const name of names) {
    if (kept.has(name)) continue;
    const tip = git.branchTip(name);
    if (!tip) continue;
    if (!git.contains(commit, tip)) lines.push(`Kept branch ${name}: ${UNMERGED}.`);
    else if (attempt(`delete branch ${name}`, () => git.deleteBranch(name)))
      lines.push(`Deleted branch ${name}.`);
  }
  return lines;
}

/** Whether `inner` is the folder `path` or inside it. */
function inside(inner: string, path: string): boolean {
  const rel = relative(path, inner);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** A failed git call's first line of stderr, else its message. */
export function firstLine(error: unknown): string {
  const said = String((error as { stderr?: unknown }).stderr ?? "").trim();
  return said.split("\n")[0] || (error as Error).message;
}

/** LocalGit over the git command, run from `cwd`. */
/** Runs `npx simple-git-hooks` in that folder; what it printed. */
const installHooks = (main: string) =>
  execFileSync("npx", ["simple-git-hooks"], {
    cwd: main,
    // simple-git-hooks reads INIT_CWD before its own folder.
    env: { ...process.env, INIT_CWD: main },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

export function localGit(cwd = process.cwd(), install = installHooks): LocalGit {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const succeeds = (...args: string[]) => {
    try {
      git(...args);
      return true;
    } catch {
      return false;
    }
  };
  return {
    cwd,
    worktrees() {
      // A worktree whose folder is already gone still holds its branch until
      // pruned; pruning drops only those records.
      git("worktree", "prune");
      return git("worktree", "list", "--porcelain")
        .split("\n\n")
        .filter((entry) => entry.startsWith("worktree "))
        .map((entry) => {
          const [first = "", ...rest] = entry.split("\n");
          const path = first.slice("worktree ".length);
          const ref = rest.find((line) => line.startsWith("branch refs/heads/"));
          return { path, branch: ref ? ref.slice("branch refs/heads/".length) : null };
        });
    },
    dirty: (path) => git("-C", path, "status", "--porcelain").trim() !== "",
    removeWorktree: (path) => void git("worktree", "remove", path),
    branchTip(name) {
      try {
        return git("rev-parse", "--verify", "--quiet", `refs/heads/${name}`).trim() || null;
      } catch {
        return null;
      }
    },
    contains: (commit, ancestor) => succeeds("merge-base", "--is-ancestor", ancestor, commit),
    deleteBranch: (name) => void git("branch", "-D", name),
    // #377 (A4): the main checkout is the folder that holds the shared .git. The
    // merge happened on GitHub, so its package.json is the old one until main is
    // pulled; a checkout on another branch is left alone and the reinstall fails.
    reinstallHook() {
      const main = dirname(git("rev-parse", "--path-format=absolute", "--git-common-dir").trim());
      const branch = git("-C", main, "rev-parse", "--abbrev-ref", "HEAD").trim();
      if (branch !== "main") throw new Error(`${main} is on ${branch}, not main`);
      git("-C", main, "pull", "--ff-only", "--quiet");
      // simple-git-hooks prints its failure and still exits 0.
      const failed = install(main).match(/\[ERROR\].*/)?.[0];
      if (failed) throw new Error(failed);
      return main;
    },
  };
}
