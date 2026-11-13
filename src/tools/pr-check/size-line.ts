import { prNumber } from "./report";
import type { PrReader } from "./types";

// How big a PR came out beside what its ticket estimated. ticket:sizes (#353)
// prints these numbers for every merged PR; pr:ready (#377) prints them for one
// open PR, so its body can copy the line instead of counting by hand.

/** A PR's added lines, split by path. */
export type Added = { source: number; tests: number; docs: number; all: number };

/**
 * Added lines split by path: under test/ or with .test. in its name is tests, .md
 * is docs, anything else source. Only added lines count; deletions don't.
 */
export function addedLines(files: { path: string; additions: number }[]): Added {
  const split = { source: 0, tests: 0, docs: 0 };
  for (const file of files) split[kind(file.path)] += file.additions;
  return { ...split, all: split.source + split.tests + split.docs };
}

function kind(path: string): "source" | "tests" | "docs" {
  if (path.startsWith("test/") || path.includes(".test.")) return "tests";
  return path.endsWith(".md") ? "docs" : "source";
}

/** The first issue a closing phrase names in the PR's body; #0 and a number too long to hold exactly name none. */
export function closedIssue(body: string): number | null {
  const found =
    /\b(?:close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved):?\s+#(\d+)/i.exec(body);
  return prNumber(found?.[1]);
}

/**
 * A ticket's "Estimate:" line, up to its first comma or full stop; blank without
 * one. #376: only a line that starts with the word (after a list dash) counts, not
 * the word in a sentence. #377: a comma inside a number ("1,250") doesn't end it.
 */
export function estimateOf(body: string): string {
  const line = /^[ \t]*(?:[-*][ \t]+)?Estimate:[ \t]*(.*)/m.exec(body);
  return line ? line[1]!.split(/,(?!\d)|\.(?:\s|$)/)[0]!.trim() : "";
}

/**
 * pr:ready's size line: the PR's added lines, and the estimate of the ticket it
 * closes when it closes one that has an estimate. Throws GithubError when a read fails.
 */
export async function sizeLine(pr: number, github: PrReader): Promise<string> {
  const { source, tests, docs, all } = addedLines(await github.fileAdditions(pr));
  const added = `Added: ${source} source, ${tests} tests, ${docs} docs, ${all} in all`;
  const ticket = closedIssue((await github.wording(pr)).body);
  const body = ticket === null ? null : await github.issueBody(ticket);
  const estimate = body === null ? "" : estimateOf(body);
  return estimate ? `${added}; #${ticket}'s estimate: ${estimate}` : added;
}
