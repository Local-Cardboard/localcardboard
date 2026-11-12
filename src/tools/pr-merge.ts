// Checks a PR as pr:ready does and merges it once ready (spec #311, "The
// check-and-merge script"; docs/agents/greptile.md, "A ticket's PR", step 3).
//
//   npm run pr:merge 329
//
// The check is pr:ready's, against the PR's last commit (its usage comment, in
// src/tools/pr-ready.ts, lists what a PR waits for). A ready PR is squashed onto
// main and its branch deleted, naming the commit that was checked, so a push in
// between fails the merge. The squash message is written here: the PR's title and
// number as subject; as body, the branch's own commit subjects (a merge of main,
// two parents under git's own "Merge …" subject, left out), then a blank line and
// each Co-Authored-By line from any of its commits, once. Closing words are
// checked once more on the subject and body about to land.
//
// Exit codes, each with plain lines:
//   0  merged: "Merged #329 at 43d59a8: <title>", the one line for chat
//   1  not ready, so not merged (what it waits for follows)
//   2  a wrong argument, or no PR with that number
//   3  the PR is closed or already merged
//   4  GitHub couldn't be read (gh's own first line follows)
//   5  GitHub refused the merge, as when a commit landed after the check
// GitHub is read and merged through gh, so run it inside this repo's clone.

import { checkPr } from "./pr-check/check";
import { GithubError, githubReader } from "./pr-check/github";
import { githubMerger } from "./pr-check/merge";
import { prNumber, verdictReport } from "./pr-check/report";
import { closingWaits, squashMessage } from "./pr-check/squash";
import type { Condition, PrMerger, PrReader } from "./pr-check/types";

const USAGE = "Usage: npm run pr:merge <PR number>";

export type PrMergeDeps = {
  /** Reads only. */
  github: PrReader;
  /** The one call that changes anything. */
  merger: PrMerger;
  now: Date;
  print: (line: string) => void;
  conditions?: Condition[];
};

/** pr:merge itself: checks the PR, merges it once ready, returns the exit code. */
export async function runPrMerge(args: string[], deps: PrMergeDeps): Promise<number> {
  const pr = prNumber(args);
  if (pr === null) {
    deps.print(USAGE);
    return 2;
  }
  let commit: string;
  let wording;
  try {
    const verdict = await checkPr(pr, deps.github, deps.now, deps.conditions);
    const report = verdictReport(verdict);
    if (report.code !== 0 || verdict.state !== "open") {
      for (const line of report.lines) deps.print(line);
      if (report.code === 1) deps.print("Not merged.");
      return report.code;
    }
    commit = verdict.commit;
    // The squash message is checked as it will land, whatever conditions ran.
    wording = await deps.github.wording(pr);
    const waits = closingWaits(pr, wording);
    if (waits.length > 0) {
      const { lines } = verdictReport({ ...verdict, waits });
      for (const line of [...lines, "Not merged."]) deps.print(line);
      return 1;
    }
  } catch (error) {
    if (!(error instanceof GithubError)) throw error;
    deps.print(`Couldn't read GitHub: ${error.message}`);
    return 4;
  }
  const merged = `Merged #${pr} at ${commit.slice(0, 7)}: ${wording.title}`;
  try {
    await deps.merger.merge(pr, { commit, ...squashMessage(pr, wording) });
  } catch (error) {
    if (!(error instanceof GithubError)) throw error;
    // gh can fail after GitHub merged, tidying the local branch, say.
    const after = await deps.github.pullRequest(pr).catch(() => null);
    if (after?.state === "merged" && after.commit === commit) {
      deps.print(merged);
      deps.print(`(gh said afterwards: ${error.message})`);
      return 0;
    }
    deps.print(`#${pr} at ${commit.slice(0, 7)}: not merged: ${error.message}`);
    return 5;
  }
  deps.print(merged);
  return 0;
}

if (process.argv[1]?.endsWith("pr-merge.ts")) {
  process.exitCode = await runPrMerge(process.argv.slice(2), {
    github: githubReader(),
    merger: githubMerger(),
    now: new Date(),
    print: (line) => console.log(line),
  });
}
