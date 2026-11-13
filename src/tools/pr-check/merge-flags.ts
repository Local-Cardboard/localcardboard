import { prNumber } from "./report";
import { inCodeBlock } from "./fences";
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
      const names = REVIEWERS.map((r) => r.name);
      if (!reviewer) return { wrong: `${OUT} takes one of: ${names.join(", ")}` };
      if (flags.out.includes(reviewer)) return { wrong: `${OUT} names ${reviewer.name} once` };
      flags.out.push(reviewer);
    } else rest.push(arg);
  }
  if (flags.anyway && flags.out.length > 0)
    return { wrong: `${ANYWAY} already skips every reviewer; give one word or the other` };
  const pr = rest.length === 1 ? prNumber(rest[0]) : null;
  return pr === null ? { wrong: null } : { pr, flags };
}

// The two lines pr:merge writes, as forms with holes: each line is written from
// its form and recognised by it, so a body line is ours only when the whole of it
// fits the form. A line that merely starts "Merge anyway:", a quoted one in a code
// block, or one edited after it was written is someone else's and is left alone.
type Form = { text: string; fits: RegExp };

function escape(words: string): string {
  return words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A form from its text, each {hole} in it standing for what `holes` says may fill it. */
function form(text: string, holes: Record<string, string>): Form {
  const pattern = text
    .split(/(\{\w+\})/)
    .map((part) => {
      const hole = /^\{(\w+)\}$/.exec(part)?.[1];
      return hole ? `(?:${holes[hole]})` : escape(part);
    })
    .join("");
  return { text, fits: new RegExp(`^${pattern}$`) };
}

function fill({ text }: Form, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (_, hole: string) => values[hole]!);
}

const NAME_PATTERNS = REVIEWERS.map((r) => escape(r.name));
const NAME = `(?:${NAME_PATTERNS.join("|")})`;
const ANYWAY_FORM = form(
  "Merge anyway: Ronny said in chat to merge this at {commit} without pr:merge's readiness check.",
  { commit: "[0-9a-f]{7}" },
);
const OUT_FORM = form("Reviewer out: {names} couldn't review this PR; it merges {on}.", {
  names: `${NAME}(?: and ${NAME})*`,
  on: ".+",
});
const FORMS = [ANYWAY_FORM, OUT_FORM];

/**
 * The line the flags add to the PR's body, or null with neither flag. Written
 * before the merge, so it says what was authorised, not that the PR merged. A doc
 * PR needs no review of ours (spec #311, "A doc PR"), so its line names none.
 */
export function flagLine(flags: MergeFlags, commit: string, docPr: boolean): string | null {
  if (flags.anyway) return fill(ANYWAY_FORM, { commit: commit.slice(0, 7) });
  if (flags.out.length === 0) return null;
  const names = (reviewers: Reviewer[]) => reviewers.map((r) => r.name).join(" and ");
  const left = REVIEWERS.filter((r) => !flags.out.includes(r));
  const possessives = left.map((r) => `${r.name}'s`);
  const theirs = `${possessives.join(" and ")} review${left.length > 1 ? "s" : ""}`;
  const on = docPr
    ? left.length === 0
      ? "with no review, as a doc PR needs none of ours"
      : `on ${theirs} alone, as a doc PR needs no review of ours`
    : left.length === 0
      ? "on our own review alone"
      : `on ${theirs} and our own`;
  return fill(OUT_FORM, { names: names(flags.out), on });
}

/** Where in `lines` a line of the same kind as `line` is, outside code blocks, or -1. */
function indexOfKind(lines: string[], line: string): number {
  const form = FORMS.find((f) => f.fits.test(line.trim()));
  if (!form) return -1;
  const code = inCodeBlock(lines);
  return lines.findIndex((l, i) => !code[i] && form.fits.test(l.trim()));
}

/** The body's line of the same kind as `line`, or null when it has none. */
export function lineOfKind(body: string, line: string): string | null {
  const lines = body.split("\n");
  return lines[indexOfKind(lines, line)] ?? null;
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
  const at = indexOfKind(lines, of);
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
