import { latest } from "./conditions/ci";
import type { CheckRun, PrReader } from "./types";

// The outside reviewers in use, each with how to tell it has read the PR (spec
// #311, "The check-and-merge script"; docs/agents/pull-requests.md, "What is set
// where"). Dropping a reviewer is deleting its line in REVIEWERS.

/** Our own GitHub login: the replies an outside reviewer's comments need. */
export const US = "lcb-claude[bot]";

/** The last commit a reviewer read on the PR, or why it hasn't read the PR. */
export type Read = { commit: string } | { commit: null; why: string };

export type Reviewer = {
  name: string;
  /** Its GitHub login, the author of its comments. */
  login: string;
  /** #348: the whole comment of ours that asks it for a review. */
  request: string;
  lastRead(pr: number, github: PrReader): Promise<Read>;
};

/**
 * Greptile keeps one summary comment per PR and edits it after each review; its
 * footer reads "Reviews (n) · Last reviewed commit: [title](…/commit/<sha>)".
 */
export const greptile: Reviewer = {
  name: "Greptile",
  login: "greptile-apps[bot]",
  request: "@greptileai review",
  async lastRead(pr, github) {
    const commits = await github.commits(pr);
    const running = await stillRunning(commits, github, "Greptile Review", "greptile-apps");
    if (running) return running;
    const summary = (await github.comments(pr))
      .filter((c) => c.author === greptile.login && c.body.startsWith("<!-- greptile_summary -->"))
      .at(-1);
    if (!summary) return { commit: null, why: "no summary comment from it yet" };
    const commit = /Last reviewed commit:.*?\/commit\/([0-9a-f]{40})\b/.exec(summary.body)?.[1];
    if (!commit) return { commit: null, why: "its summary names no reviewed commit" };
    if (!commits.includes(commit))
      return {
        commit: null,
        why: `it last read ${commit.slice(0, 7)}, which is no longer in the PR`,
      };
    return { commit };
  },
};

/**
 * CodeRabbit reports a check run on each commit it is asked about. Only the title
 * "Finished" with a success is a review: a failed review also ends success, titled
 * "Review failed", and a skipped one reads "Review skipped: …". Its check lives on
 * a commit, so the PR's commits are read newest first until one was reviewed.
 */
export const coderabbit: Reviewer = {
  name: "CodeRabbit",
  login: "coderabbitai[bot]",
  request: "@coderabbitai review",
  async lastRead(pr, github) {
    const commits = await github.commits(pr);
    const running = await stillRunning(commits, github, "CodeRabbit", "coderabbitai");
    if (running) return running;
    let newest: { commit: string; run: CheckRun } | undefined;
    for (const commit of commits.toReversed()) {
      const runs = (await github.checkRuns(commit)).filter(
        (run) => run.name === "CodeRabbit" && run.app === "coderabbitai",
      );
      if (runs.some(reviewed)) return { commit };
      const run = latest(runs);
      if (run && !newest) newest = { commit, run };
    }
    if (!newest) return { commit: null, why: "no check from it yet" };
    const { commit, run } = newest;
    return {
      commit: null,
      why: `its check on ${commit.slice(0, 7)} reads ${run.conclusion ?? run.status}, "${run.title ?? ""}"`,
    };
  },
};

/**
 * A review of the last commit still running: its findings aren't posted yet, so
 * an earlier review doesn't count until it ends.
 */
async function stillRunning(
  commits: string[],
  github: PrReader,
  name: string,
  app: string,
): Promise<Read | null> {
  const last = commits.at(-1);
  if (!last) return null;
  const run = latest(
    (await github.checkRuns(last)).filter((run) => run.name === name && run.app === app),
  );
  if (!run || run.status === "completed") return null;
  return { commit: null, why: `its review of ${last.slice(0, 7)} is still running` };
}

export const REVIEWERS: Reviewer[] = [greptile, coderabbit];

/**
 * The full commit each outside reviewer last read on the PR, leaving out one that
 * hasn't read it. A commit after all of them needs a review of ours (spec #311).
 */
export async function outsideReads(
  pr: number,
  github: PrReader,
  reviewers: Reviewer[] = REVIEWERS,
): Promise<string[]> {
  const reads: string[] = [];
  for (const reviewer of reviewers) {
    const read = await reviewer.lastRead(pr, github);
    if (read.commit !== null) reads.push(read.commit);
  }
  return reads;
}

function reviewed(run: CheckRun) {
  return run.status === "completed" && run.conclusion === "success" && run.title === "Finished";
}
