// Says whether a PR can merge: prints "ready", or everything it still waits for,
// all checked against the PR's last commit (spec #311, "The check-and-merge
// script"). It only reads; it never merges, comments, labels or pushes.
//
//   npm run pr:ready 329
//
// Exit codes (#360): 0 means the PR was checked, ready or not; its lines say
// which. Non-zero means it couldn't be checked, with one plain line saying why:
//   0  ready, or waits for something (the list follows)
//   2  a wrong argument, or no PR with that number
//   3  the PR is closed or already merged, so there is nothing to check
//   4  GitHub couldn't be read (gh's own first line follows)
// GitHub is read through gh, so run it inside this repo's clone.
//
// What it waits for, in order:
// CI: the CI check on the last commit finished and passed; still running 30
// minutes after the push, it says so, to tell Ronny in chat.
// Outside reviewers: the list in src/tools/pr-check/reviewers.ts says which are in
// use and how each shows it has read the PR. Each must have read it at least once
// (an earlier commit will do), none may still be reviewing the last commit, and
// every review thread one started needs a later reply from lcb-claude[bot].
// #348, a re-check asked for: a PR comment from lcb-claude[bot] that is exactly a
// reviewer's request (its `request` in reviewers.ts, "@greptileai review"), posted
// after the last commit (its own date, or two minutes before GitHub's first
// check on it, whichever is earlier), holds the PR until that reviewer has read the last commit. A request made
// before the last commit doesn't count; one made between a commit and its push
// does, so ask after pushing.
// Recording a review of ours: a ticket PR (any file but Markdown changed) needs
// one; a doc PR (only Markdown changed) doesn't. Post it as a PR comment from the
// session (so its author is lcb-claude[bot]) whose first line is exactly one of
//   Our review: Sol read <full 40-character commit>
//   Our review: a fresh Claude thread read <full 40-character commit>
// with the findings, if any, below it. A record of an earlier commit will do once
// an outside reviewer has read the last commit; until one has, a record must name
// the last commit.
// Behind main: refused when main has changed, since the branch last took it in, a
// file the PR changes; merge main into the branch. Read from GitHub's compare, so
// the local clone needn't be fetched.
//
// #318, Ronny's ok: a PR that changes what a player or shop sees (the paths in
// SEEN_BY_PLAYERS, src/tools/pr-check/conditions/ronny-ok.ts), or one labelled
// needs-ok by hand, waits for the ronny-ok label; add it once Ronny says a clear
// yes about that PR in chat. Questions: no PR is ready while any open PR of ours
// (this one too) has a "Your decision, Ronny" heading in its body; move his answer
// out of that section once he gives it.
//
// #319, closing words: a closing phrase (close, fix or resolve before an issue
// number) passes only on a line of its own, in the PR's title and body and in the
// squash message pr:merge would write (src/tools/pr-check/squash.ts).
// npm run pr:merge <n> runs this same check and merges a ready PR.
//
// #361, Sol's reads: past three "Our review: Sol read" records (the cap in
// docs/agents/pull-requests.md), a last line says how many. It is a note: the PR
// is ready or waits just the same, and pr:merge doesn't print or check it.
//
// #377 (A2), Sol behind: on a ticket PR whose newest "Our review: Sol read" record
// names an older commit than the last, a note after the verdict gives the short
// commit Sol read and the PR's files changed since (none changed, no note). A note
// in the same way: a failed read drops only it.
//
// #377, the size line: last, the lines the PR adds as source, tests, docs and in
// all (counted as ticket:sizes counts them) beside the "Estimate:" line of the
// ticket its body closes (the first closing line), for the PR body to copy:
//   Added: 76 source, 213 tests, 12 docs, 301 in all; #316's estimate: 110 source / about 260 with tests
// Without a ticket or an estimate it is the numbers alone. A note too: a failed
// read drops only the line.
//
// Adding a condition: write src/tools/pr-check/conditions/<name>.ts exporting a
// Condition (src/tools/pr-check/types.ts) whose waits() returns one line per thing
// still missing, add its test file in test/pr-check/, and add it to the list in
// src/tools/pr-check/conditions.ts. A fact it needs from GitHub or git is a new
// read on PrReader (types.ts), answered in github.ts and in the tests' stand-in.

import { checkPr } from "./pr-check/check";
import { GithubError, githubReader } from "./pr-check/github";
import { prNumber, verdictReport } from "./pr-check/report";
import { sizeLine } from "./pr-check/size-line"; // #377
import { solReadsNote } from "./pr-check/sol-reads";
import { solBehindNote } from "./pr-check/sol-behind"; // #377 (A2)
import type { Condition, PrReader } from "./pr-check/types";

const USAGE = "Usage: npm run pr:ready <PR number>";

export type PrReadyDeps = {
  github: PrReader;
  now: Date;
  print: (line: string) => void;
  conditions?: Condition[];
};

/** pr:ready itself: reads the PR, prints the verdict, returns the exit code. */
export async function runPrReady(args: string[], deps: PrReadyDeps): Promise<number> {
  const pr = args.length === 1 ? prNumber(args[0]) : null;
  if (pr === null) {
    deps.print(USAGE);
    return 2;
  }
  let verdict;
  let note: string | null = null;
  try {
    verdict = await checkPr(pr, deps.github, deps.now, deps.conditions);
  } catch (error) {
    if (!(error instanceof GithubError)) throw error;
    deps.print(`Couldn't read GitHub: ${error.message}`);
    return 4;
  }
  // #361: the note is extra, so a failed read of it leaves the verdict standing.
  try {
    if (verdict.state === "open") note = solReadsNote(await deps.github.comments(pr));
  } catch (error) {
    if (!(error instanceof GithubError)) throw error;
  }
  // #377 (A2): what changed since Sol's last read; a failed read drops only it.
  let solBehind: string | null = null;
  try {
    if (verdict.state === "open") solBehind = await solBehindNote(pr, verdict.commit, deps.github);
  } catch (error) {
    if (!(error instanceof GithubError)) throw error;
  }
  const { code, lines } = verdictReport(verdict);
  for (const line of lines) deps.print(line);
  if (note) deps.print(note);
  if (solBehind) deps.print(solBehind);
  // #377 (B3): the size line, also extra, so a failed read drops only the line.
  if (verdict.state === "open") {
    try {
      deps.print(await sizeLine(pr, deps.github));
    } catch (error) {
      if (!(error instanceof GithubError)) throw error;
    }
  }
  return code === 1 ? 0 : code; // #360: waiting is a result of the check, not a failure of it
}

if (process.argv[1]?.endsWith("pr-ready.ts")) {
  process.exitCode = await runPrReady(process.argv.slice(2), {
    github: githubReader(),
    now: new Date(),
    print: (line) => console.log(line),
  });
}
