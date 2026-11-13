// Checks a PR as pr:ready does and merges it once ready (spec #311, "The
// check-and-merge script"; docs/agents/pull-requests.md, "The two commands").
//
//   npm run pr:merge 329
//
// The check is pr:ready's, against the PR's last commit (its usage comment, in
// src/tools/pr-ready.ts, lists what a PR waits for). A ready PR is squashed onto
// main, naming the commit that was checked, so a push in between fails the merge;
// GitHub deletes its branch there (the repo's "delete branch on merge" setting).
// The squash message is written here: the PR's title and number as subject; as
// body, the branch's own commit subjects (a merge of main, two parents under git's
// own "Merge …" subject, left out), then a blank line and each Co-Authored-By line
// from any of its commits, once. Closing words are checked once more on the
// subject and body about to land.
//
// Two flags (#320; spec #311, "A reviewer that can't review"), written as plain
// words: npm takes a dashed one as its own option and the script never sees it, so
// pr:merge refuses a run where npm did. (After npm's `--` the dashed spellings work
// too.) Each adds its line to the PR's body just before the merge, replacing an
// earlier line of the same kind, and neither skips the closing-words check (which
// reads the body with that line) or the commit match. If GitHub then refuses the
// merge and the PR is still open, the body is put back as it was.
//
//   npm run pr:merge 329 reviewer-out Greptile
//     An outside reviewer couldn't review: Greptile out of credits, CodeRabbit at
//     its hourly limit, still so when asked again after 30 minutes. Its conditions
//     are dropped (read the PR, findings answered, its read counting for our own
//     review); every other condition holds, so the PR merges on the other reviewer
//     plus a review of ours (on a doc PR, the other reviewer alone). Writes
//     "Reviewer out: Greptile couldn't review this PR; it merges on CodeRabbit's
//     review and our own." Names come from REVIEWERS in
//     src/tools/pr-check/reviewers.ts, in any capitals. Both out: give the word
//     once for each, `reviewer-out Greptile reviewer-out CodeRabbit`, and the PR
//     merges on our own review alone (a doc PR with no review at all).
//   npm run pr:merge 329 merge-anyway
//     Only when Ronny has said in chat to merge this PR anyway. Skips every
//     readiness condition and writes "Merge anyway: Ronny said in chat to merge
//     this at 43d59a8 without pr:merge's readiness check." Not with reviewer-out.
//
// After the merge (#321) it tidies this clone: the worktree that has the PR's head
// branch checked out is removed, found by branch wherever its folder is (a
// builder's under ~/.t3/worktrees/, a session's under .claude/worktrees/), then
// the head branch and T3 Code's t3/<branch> beside it are deleted. The main
// checkout is kept without a line. Kept, with a line saying so: the worktree
// pr:merge runs from, a worktree with another worktree's folder inside it (say
// under its git-ignored .claude/worktrees/), a worktree with uncommitted changes
// (untracked files count) or whose branch has commits the merged PR doesn't, each
// with its branch, and a branch with commits the merged PR doesn't have. Nothing
// is tidied when the merge failed, and a tidy that fails doesn't change the exit
// code: it prints what it couldn't do, keeping a branch whose worktree couldn't be
// checked or removed.
//
// #377: then, when the PR changed package.json (where the shared git hook is
// set), it pulls `main` in the main checkout, so the merged package.json is the
// one on disk, runs `npx simple-git-hooks` there and prints one line saying the
// hook was reinstalled. A failure (a main checkout on another branch, a pull
// that can't fast-forward, the install) prints one line instead and, like a
// failed tidy, changes neither the merge's line nor the exit code.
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
import { isDocPr } from "./pr-check/doc-pr"; // #320
import { flagLine, lineOfKind, mergeArgs, npmTook, withLine } from "./pr-check/merge-flags"; // #320
import { verdictReport } from "./pr-check/report";
import { closingWaits, squashMessage } from "./pr-check/squash";
import { firstLine, localGit, tidy, type LocalGit } from "./pr-check/tidy"; // #321
import type { Condition, PrMerger, PrReader } from "./pr-check/types";

const USAGE = "Usage: npm run pr:merge <PR number> [reviewer-out <reviewer>]... | [merge-anyway]";

export type PrMergeDeps = {
  /** Reads only. */
  github: PrReader;
  /** The calls that change anything: the merge, and the line a flag adds to the body. */
  merger: PrMerger;
  /** #321: the git calls of the tidy after a merge. */
  git: LocalGit;
  now: Date;
  print: (line: string) => void;
  conditions?: Condition[];
  /** #320: pr:merge's flags npm took as its own options (npmTook in merge-flags.ts). */
  npmTook?: string[];
};

/** pr:merge itself: checks the PR, merges it once ready, returns the exit code. */
export async function runPrMerge(args: string[], deps: PrMergeDeps): Promise<number> {
  const parsed = mergeArgs(args, deps.npmTook);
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
  let branch: string;
  let wording;
  let line: string | null = null;
  let before = "";
  try {
    const verdict = await checkPr(pr, deps.github, deps.now, conditions);
    const report = verdictReport(verdict);
    if (report.code !== 0 || verdict.state !== "open") {
      for (const line of report.lines) deps.print(line);
      if (report.code === 1) deps.print("Not merged.");
      return report.code;
    }
    commit = verdict.commit;
    branch = verdict.branch;
    const docPr = flags.out.length > 0 && isDocPr(await deps.github.changedFiles(pr));
    line = flagLine(flags, commit, docPr);
    // The squash message is checked as it will land, whatever conditions ran, and
    // the body with the line a flag adds to it. The body is read last, just before
    // it is written, so an edit made during the check is kept. Run again after a
    // refused merge, a line already there isn't added twice.
    wording = await deps.github.wording(pr);
    before = wording.body;
    if (line) wording = { ...wording, body: withLine(before, line) };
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
  const edited = line !== null && wording.body !== before;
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
    // gh can fail after GitHub merged, on a dropped connection, say, so the PR is
    // read again before anything is said about it.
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
      if (edited) deps.print(`The PR's body still has this line: ${line}`);
      return 6;
    }
    if (after?.state === "merged" && after.commit === commit) {
      deps.print(merged);
      deps.print(`(gh said afterwards: ${error.message})`);
      tidyAfter(branch, commit, deps);
      await hookAfter(pr, deps); // #377 (A4)
      return 0;
    }
    if (after?.state === "open") {
      deps.print(`${at}: not merged: ${error.message}`);
      if (edited) await putBack(pr, line!, before, wording.body, deps);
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
  tidyAfter(branch, commit, deps);
  await hookAfter(pr, deps); // #377 (A4)
  return 0;
}

/**
 * #377 (A4): after merging a PR that changed package.json, where the shared git
 * hook is set, reinstalls the hook in the main checkout. Its one line, success or
 * failure, comes after the merge's, which it doesn't change.
 */
async function hookAfter(pr: number, deps: PrMergeDeps): Promise<void> {
  try {
    if (!(await deps.github.changedFiles(pr)).includes("package.json")) return;
  } catch (error) {
    if (!(error instanceof GithubError)) throw error;
    deps.print(`Couldn't read whether #${pr} changed package.json: ${error.message}`);
    return;
  }
  try {
    const main = deps.git.reinstallHook();
    deps.print(`Reinstalled the shared git hook in ${main}, since #${pr} changed package.json.`);
  } catch (error) {
    deps.print(
      `Couldn't reinstall the shared git hook (npx simple-git-hooks): ${firstLine(error)}`,
    );
  }
}

/** #321: the tidy after a merge, its lines printed under the one for chat. */
function tidyAfter(branch: string, commit: string, deps: PrMergeDeps): void {
  try {
    for (const line of tidy(branch, commit, deps.git)) deps.print(line);
  } catch (error) {
    deps.print(`Couldn't tidy this clone: ${firstLine(error)}`);
  }
}

/**
 * #320: after a refused merge on a PR still open, takes the flag's line back out
 * of the body (or puts back the earlier line of its kind it replaced). The body is
 * read again first: untouched since the write, it gets back exactly what it was;
 * edited since, only the line is undone, and only when it still reads exactly as
 * this run wrote it: a line someone edited is theirs, so it is left alone.
 */
async function putBack(
  pr: number,
  line: string,
  before: string,
  written: string,
  deps: PrMergeDeps,
): Promise<void> {
  try {
    const now = (await deps.github.wording(pr)).body;
    const ours = lineOfKind(now, line)?.trim() === line;
    if (now !== written && now !== before && !ours) {
      deps.print(
        "pr:merge's line isn't in the PR's body as this run wrote it any more, so the body is left as it is.",
      );
      return;
    }
    const body = now === written ? before : withLine(now, lineOfKind(before, line), line);
    if (body !== now) await deps.merger.editBody(pr, body);
    deps.print(
      body === before
        ? "The PR's body is back as it was before this run."
        : "pr:merge's line is out of the PR's body again; edits made to the body since are kept.",
    );
  } catch (error) {
    if (!(error instanceof GithubError)) throw error;
    deps.print(
      `The PR's body couldn't be put back (${error.message}), so it still has this line: ${line}`,
    );
  }
}

if (process.argv[1]?.endsWith("pr-merge.ts")) {
  process.exitCode = await runPrMerge(process.argv.slice(2), {
    github: githubReader(),
    merger: githubMerger(),
    git: localGit(),
    now: new Date(),
    print: (line) => console.log(line),
    npmTook: npmTook(process.env),
  });
}
