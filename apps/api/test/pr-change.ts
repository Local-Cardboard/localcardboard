import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { worktreeRoot } from "./git-fixture";

export interface RepoComparison {
  base: string;
  /** The working tree when left out. */
  head?: string;
  prBody?: string;
  /** The repository's top folder. */
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * The files changed from `base` to `head`, and the words that explain them: the PR body
 * and each commit message. Also the reader for API files at either commit.
 */
export function changeOf({
  base,
  head,
  prBody = "",
  cwd = worktreeRoot(process.cwd()),
  env = process.env,
}: RepoComparison) {
  const git = (...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" });
  // --no-renames lists a moved file under its old path too, so code moved out of a
  // watched folder still counts. Without -z Git writes a name such as é.ts in quotes.
  const diffed = git("diff", "--no-renames", "--name-only", "-z", base, ...(head ? [head] : []));
  const untracked = head ? "" : git("ls-files", "-z", "--others", "--exclude-standard");
  const messages = git("log", "--format=%B", `${base}..${head ?? "HEAD"}`);
  // The base can still have the API at the root. Check both sides of a move
  // against the same API-relative paths, including untracked files.
  function apiFileAt(commit: string | undefined, path: string) {
    if (!commit) {
      const api = existsSync(join(cwd, "apps/api/package.json")) ? join(cwd, "apps/api") : cwd;
      return readFileSync(join(api, path), "utf8");
    }
    const nested = git("ls-tree", "--name-only", commit, "apps/api/package.json").trim();
    return git("show", `${commit}:${nested ? "apps/api/" : ""}${path}`);
  }
  return {
    changedFiles: `${diffed}${untracked}`
      .split("\0")
      .filter(Boolean)
      .map((path) => path.replace(/^apps\/api\//, "")),
    apiFileAt,
    text: `${prBody}\n${messages}`,
  };
}

// The check on this change itself: on a PR or in the merge queue, against the base CI passes; on a checkout,
// the working tree against where it left main. A push to main is a PR already checked, and
// a squash merge keeps no PR body to read.
export function thisChange(): RepoComparison | undefined {
  if (["pull_request", "merge_group"].includes(process.env.GITHUB_EVENT_NAME ?? "")) {
    const base = process.env.VERSION_BUMP_BASE;
    if (!base) throw new Error("CI passes VERSION_BUMP_BASE for a PR (.github/workflows/ci.yml)");
    return { base, head: "HEAD", prBody: process.env.PR_BODY };
  }
  for (const trunk of ["origin/main", "main"]) {
    const forkPoint = spawnSync("git", ["merge-base", "HEAD", trunk], { encoding: "utf8" });
    if (forkPoint.status === 0)
      return { base: forkPoint.stdout.trim(), prBody: process.env.PR_BODY };
  }
}
