import { prNumber } from "./report";
import { REVIEWERS, type Reviewer } from "./reviewers";

// pr:merge's two flags (#320; spec #311, "The check-and-merge script" and "A
// reviewer that can't review"): reading them, and the line each writes into the
// PR's body before the merge. When each may be used is in pr-merge.ts's usage.

export type MergeFlags = { anyway: boolean; out: Reviewer[] };

/** The PR number and flags, or what is wrong with the arguments. */
export function mergeArgs(
  args: string[],
): { pr: number; flags: MergeFlags } | { wrong: string | null } {
  const rest: string[] = [];
  const flags: MergeFlags = { anyway: false, out: [] };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--merge-anyway") {
      if (flags.anyway) return { wrong: "--merge-anyway is given once" };
      flags.anyway = true;
    } else if (arg === "--reviewer-out") {
      const name = args[++i]?.toLowerCase();
      const reviewer = REVIEWERS.find((r) => r.name.toLowerCase() === name);
      if (!reviewer)
        return {
          wrong: `--reviewer-out takes one of: ${REVIEWERS.map((r) => r.name).join(", ")}`,
        };
      if (flags.out.includes(reviewer))
        return { wrong: `--reviewer-out names ${reviewer.name} once` };
      flags.out.push(reviewer);
    } else rest.push(arg);
  }
  if (flags.anyway && flags.out.length > 0)
    return { wrong: "--merge-anyway already skips every reviewer; give one flag or the other" };
  const pr = prNumber(rest);
  return pr === null ? { wrong: null } : { pr, flags };
}

/** The line the flags add to the PR's body, or null with neither flag. */
export function flagLine(flags: MergeFlags, commit: string): string | null {
  if (flags.anyway)
    return `Merge anyway: merged on Ronny's word at ${commit.slice(0, 7)}, without pr:merge's readiness check.`;
  if (flags.out.length === 0) return null;
  const names = (reviewers: Reviewer[]) => reviewers.map((r) => r.name).join(" and ");
  const left = REVIEWERS.filter((r) => !flags.out.includes(r));
  const on =
    left.length === 0
      ? "our own review"
      : `${left.map((r) => `${r.name}'s`).join(" and ")} review${left.length > 1 ? "s" : ""} and our own`;
  return `Reviewer out: ${names(flags.out)} couldn't review; merged on ${on}.`;
}

/** The body with the line added below it, or unchanged when a line of it already is. */
export function withLine(body: string, line: string): string {
  if (body.split("\n").some((l) => l.trim() === line)) return body;
  return body.trimEnd() === "" ? line : `${body.trimEnd()}\n\n${line}`;
}
