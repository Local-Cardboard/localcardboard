import { prNumber } from "./report";
import { REVIEWERS, type Reviewer } from "./reviewers";

// pr:merge's two flags (#320; spec #311, "The check-and-merge script" and "A
// reviewer that can't review"): reading them, and the line each writes into the
// PR's body before the merge. When each may be used is in pr-merge.ts's usage.
//
// The flags are plain words, merge-anyway and reviewer-out, because npm takes
// `--merge-anyway` after `npm run pr:merge 329` as its own option and the script
// never sees it. The dashed spellings are taken too, for a run typed with npm's
// `--` before the arguments.

export type MergeFlags = { anyway: boolean; out: Reviewer[] };

const ANYWAY = "merge-anyway";
const OUT = "reviewer-out";
const word = (arg: string) => arg.replace(/^--/, "");

/**
 * The flags npm took as its own options, from the npm_config_<name> variables it
 * sets for each, so a dashed flag it swallowed isn't silently dropped.
 */
export function npmTook(env: Record<string, string | undefined>): string[] {
  return [ANYWAY, OUT].filter((flag) => env[`npm_config_${flag.replace("-", "_")}`] !== undefined);
}

/** The PR number and flags, or what is wrong with the arguments. */
export function mergeArgs(
  args: string[],
  tookByNpm: string[] = [],
): { pr: number; flags: MergeFlags } | { wrong: string | null } {
  const took = tookByNpm[0];
  if (took)
    return {
      wrong: `npm took --${took} as its own option, so pr:merge never saw it: write ${took}, without the dashes`,
    };
  const rest: string[] = [];
  const flags: MergeFlags = { anyway: false, out: [] };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (word(arg) === ANYWAY) {
      if (flags.anyway) return { wrong: `${ANYWAY} is given once` };
      flags.anyway = true;
    } else if (word(arg) === OUT) {
      const name = args[++i]?.toLowerCase();
      const reviewer = REVIEWERS.find((r) => r.name.toLowerCase() === name);
      if (!reviewer)
        return { wrong: `${OUT} takes one of: ${REVIEWERS.map((r) => r.name).join(", ")}` };
      if (flags.out.includes(reviewer)) return { wrong: `${OUT} names ${reviewer.name} once` };
      flags.out.push(reviewer);
    } else rest.push(arg);
  }
  if (flags.anyway && flags.out.length > 0)
    return { wrong: `${ANYWAY} already skips every reviewer; give one word or the other` };
  const pr = prNumber(rest);
  return pr === null ? { wrong: null } : { pr, flags };
}

/**
 * The line the flags add to the PR's body, or null with neither flag. Written
 * before the merge, so it says what was authorised, not that the PR merged. A doc
 * PR needs no review of ours (spec #311, "A doc PR"), so its line names none.
 */
export function flagLine(flags: MergeFlags, commit: string, docPr: boolean): string | null {
  if (flags.anyway)
    return `Merge anyway: Ronny said in chat to merge this at ${commit.slice(0, 7)} without pr:merge's readiness check.`;
  if (flags.out.length === 0) return null;
  const names = (reviewers: Reviewer[]) => reviewers.map((r) => r.name).join(" and ");
  const left = REVIEWERS.filter((r) => !flags.out.includes(r));
  const theirs = `${left.map((r) => `${r.name}'s`).join(" and ")} review${left.length > 1 ? "s" : ""}`;
  const on = docPr
    ? left.length === 0
      ? "with no review, as a doc PR needs none of ours"
      : `on ${theirs} alone, as a doc PR needs no review of ours`
    : left.length === 0
      ? "on our own review alone"
      : `on ${theirs} and our own`;
  return `Reviewer out: ${names(flags.out)} couldn't review this PR; it merges ${on}.`;
}

/** What kind of line it is: its words up to the first colon, "Merge anyway:". */
function kind(line: string): string {
  return line.slice(0, line.indexOf(":") + 1);
}

/** The body's line of the same kind as `line`, or null when it has none. */
export function lineOfKind(body: string, line: string): string | null {
  return body.split("\n").find((l) => l.trim().startsWith(kind(line))) ?? null;
}

/**
 * The body with `line` in it, at most one line of its kind: an earlier line of
 * the same kind is replaced, whatever its commit or names; otherwise the line is
 * added below the body. Given null for `line`, the line of `of`'s kind is taken
 * out, with the blank line before it.
 */
export function withLine(body: string, line: string | null, of: string | null = line): string {
  if (of === null) return body;
  const lines = body.split("\n");
  const at = lines.findIndex((l) => l.trim().startsWith(kind(of)));
  if (at !== -1) {
    if (line !== null) return lines.map((l, i) => (i === at ? line : l)).join("\n");
    const before = lines.slice(0, at);
    while (before.length > 0 && before.at(-1)!.trim() === "") before.pop();
    const after = lines.slice(at + 1);
    while (after.length > 0 && after[0]!.trim() === "") after.shift();
    return [...before, ...(after.length > 0 ? ["", ...after] : [])].join("\n");
  }
  if (line === null) return body;
  return body.trimEnd() === "" ? line : `${body.trimEnd()}\n\n${line}`;
}
