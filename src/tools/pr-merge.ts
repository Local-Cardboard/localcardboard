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
// Two flags (#320; spec #311, "A reviewer that can't review"). Each adds its line
// to the PR's body just before the merge, and neither skips the closing-words
// check (which reads the body with that line) or the commit match.
//
//   npm run pr:merge 329 --reviewer-out Greptile
//     An outside reviewer couldn't review: Greptile out of credits, CodeRabbit at
//     its hourly limit, still so when asked again after 30 minutes. Its conditions
//     are dropped (read the PR, findings answered, its read counting for our own
//     review); every other condition holds, so the PR merges on the other reviewer
//     plus a review of ours. Writes "Reviewer out: Greptile couldn't review; merged
//     on CodeRabbit's review and our own." Names come from REVIEWERS in
//     src/tools/pr-check/reviewers.ts, in any capitals. Both out: give the flag
//     once for each, and the PR merges on our own review alone.
//   npm run pr:merge 329 --merge-anyway
//     Only when Ronny has said in chat to merge this PR anyway. Skips every
//     readiness condition and writes "Merge anyway: merged on Ronny's word at
//     43d59a8, without pr:merge's readiness check." Not with --reviewer-out.
//
// Exit codes, each with plain lines:
//   0  merged: "Merged #329 at 43d59a8: <title>", the one line for chat
//   1  not ready, so not merged (what it waits for follows)
//   2  a wrong argument, or no PR with that number
//   3  the PR is closed or already merged, before the merge or by the time it ran
//   4  GitHub couldn't be read, or a flag's line couldn't be written into the body
//      (gh's own first line follows); not merged
//   5  GitHub refused the merge, as when a commit landed after the check; the PR
//      is still open
//   6  the merge call failed and the PR couldn't be read afterwards, so whether
//      it merged is unknown: look at the PR on GitHub before running it again
// GitHub is read and merged through gh, so run it inside this repo's clone.

import { checkPr } from "./pr-check/check";
import { conditionsWithout } from "./pr-check/conditions"; // #320
import { GithubError, githubReader } from "./pr-check/github";
import { githubMerger } from "./pr-check/merge";
import { flagLine, mergeArgs, withLine } from "./pr-check/merge-flags"; // #320
import { verdictReport } from "./pr-check/report";
import { closingWaits, squashMessage } from "./pr-check/squash";
import type { Condition, PrMerger, PrReader } from "./pr-check/types";

const USAGE =
  "Usage: npm run pr:merge <PR number> [--reviewer-out <reviewer>]... | [--merge-anyway]";

export type PrMergeDeps = {
  /** Reads only. */
  github: PrReader;
  /** The calls that change anything: the merge, and the line a flag adds to the body. */
  merger: PrMerger;
  now: Date;
  print: (line: string) => void;
  conditions?: Condition[];
};

/** pr:merge itself: checks the PR, merges it once ready, returns the exit code. */
export async function runPrMerge(args: string[], deps: PrMergeDeps): Promise<number> {
  const parsed = mergeArgs(args);
  if ("wrong" in parsed) {
    deps.print(USAGE);
    if (parsed.wrong) deps.print(parsed.wrong);
    return 2;
  }
  const { pr, flags } = parsed;
  // "Merge anyway" skips every readiness condition; "reviewer out" drops only the
  // named reviewers' conditions.
  const conditions = flags.anyway ? [] : (deps.conditions ?? conditionsWithout(flags.out));
  let commit: string;
  let wording;
  let edited = false;
  try {
    const verdict = await checkPr(pr, deps.github, deps.now, conditions);
    const report = verdictReport(verdict);
    if (report.code !== 0 || verdict.state !== "open") {
      for (const line of report.lines) deps.print(line);
      if (report.code === 1) deps.print("Not merged.");
      return report.code;
    }
    commit = verdict.commit;
    // The squash message is checked as it will land, whatever conditions ran, and
    // the body with the line a flag adds to it. Run again after a refused merge,
    // the line is already there and isn't added twice.
    wording = await deps.github.wording(pr);
    const line = flagLine(flags, commit);
    if (line) {
      const body = withLine(wording.body, line);
      edited = body !== wording.body;
      wording = { ...wording, body };
    }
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
  if (edited) {
    try {
      await deps.merger.editBody(pr, wording.body);
    } catch (error) {
      if (!(error instanceof GithubError)) throw error;
      deps.print(
        `#${pr}: not merged: the flag's line couldn't be written into the body: ${error.message}`,
      );
      return 4;
    }
  }
  const merged = `Merged #${pr} at ${commit.slice(0, 7)}: ${wording.title}`;
  try {
    await deps.merger.merge(pr, { commit, ...squashMessage(pr, wording) });
  } catch (error) {
    if (!(error instanceof GithubError)) throw error;
    // gh can fail after GitHub merged, tidying the local branch, say, so the PR
    // is read again before anything is said about it.
    const at = `#${pr} at ${commit.slice(0, 7)}`;
    let after;
    try {
      after = await deps.github.pullRequest(pr);
    } catch (readError) {
      if (!(readError instanceof GithubError)) throw readError;
      deps.print(
        `${at}: merged or not is unknown: gh failed (${error.message}) and the PR ` +
          `couldn't be read afterwards (${readError.message}); look at the PR on ` +
          `GitHub before running pr:merge again`,
      );
      return 6;
    }
    if (after?.state === "merged" && after.commit === commit) {
      deps.print(merged);
      deps.print(`(gh said afterwards: ${error.message})`);
      return 0;
    }
    if (after?.state === "open") {
      deps.print(`${at}: not merged: ${error.message}`);
      return 5;
    }
    const now = !after
      ? "gone"
      : after.state === "merged"
        ? `merged at ${after.commit.slice(0, 7)}`
        : after.state;
    deps.print(`${at}: not merged by this run, and the PR is now ${now}: ${error.message}`);
    return 3;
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
