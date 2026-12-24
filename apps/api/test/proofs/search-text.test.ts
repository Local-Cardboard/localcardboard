import { describe, expect, it } from "vitest";
import { readAnyLength, type Join, type Part, type SearchReading } from "@/lib/search/reader";
import { Checked, eachText, full, LONG } from "./search-text-cases";

// Claims about reading a search, each checked by running the real reader on every text
// of a bounded size:
// - Reading ends, and its terms are the tree's leaves in text order (Reader.read, unary and
//   combine in src/lib/search/reader.ts). Display options, warnings and suggestions use this.
// - Every character typed is searched, joins terms or is warned about.
// - A search nests one level more than a third of its length at most, so one of 1,000
//   characters at most 334 levels, terms included.
// - Closing what a text leaves open keeps its meaning (unclosedOf), and so does cutting
//   parts out of its top "and", as a spelling suggestion does (correctedSearch in
//   src/db/search/names.ts).

// Parts of a text, how many a text has in a normal run, and in a full one.
const TEXTS: [string, readonly string[], number, number][] = [
  [
    "marks, letters and search words",
    [
      ...[" ", '"', "'", "(", ")", "-", "\u2011", "/", "!"],
      ...["a", "1", "or", "and", "t:", "pow>", "is:"],
    ],
    3,
    6,
  ],
  // Three parts joined by "or" are 5 of these, where they would be 9 of the ones above.
  ["whole words", ["a ", "t:x ", "or ", "and ", "(", ")"], 5, 8],
  [
    "words with no value or a value cut short, and curly quotes",
    [
      ...["t=", "t!=", "zz:", "\u201c", '"', "\\", "/", "t:/", "++ ", "::", "(", ")"],
      ...["a", " ", "cn:1x", "is:a.b"],
    ],
    3,
    5,
  ],
];

function leavesOf(part: Part | null, into: Part[] = []): Part[] {
  if (part?.type === "group") for (const child of part.parts) leavesOf(child, into);
  else if (part) into.push(part);
  return into;
}

function isNested(part: Part): boolean {
  if (part.type === "term") return part.span.start < part.span.end;
  let end = part.span.start;
  for (const child of part.parts) {
    if (child.span.start < end || !isNested(child)) return false;
    end = child.span.end;
  }
  return part.parts.length > 1 && end <= part.span.end;
}

// The same tree but for where it sits in the text.
function isSameTree(a: Part | null, b: Part | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.negated !== b.negated) return false;
  if (a.type === "group") {
    return (
      b.type === "group" &&
      a.join === b.join &&
      a.parts.length === b.parts.length &&
      a.parts.every((part, i) => isSameTree(part, b.parts[i]!))
    );
  }
  return (
    b.type === "term" &&
    a.word === b.word &&
    a.typed === b.typed &&
    a.comparison === b.comparison &&
    a.value === b.value &&
    a.form === b.form &&
    a.exact === b.exact &&
    (a.form !== "quoted" || b.form !== "quoted" || a.quote === b.quote) &&
    a.treatment.kind === b.treatment.kind
  );
}

const depthOf = (part: Part): number =>
  part.type === "term" ? 1 : 1 + Math.max(...part.parts.map(depthOf));

// "(((a a)a)a)a" and "a (a (a a" nest the most, at 3 characters a level.
const isShallow = (text: string, { root }: SearchReading): boolean =>
  root === null || depthOf(root) <= Math.floor(text.length / 3) + 1;

const isInOrder = ({ root, terms }: SearchReading): boolean => {
  const leaves = leavesOf(root);
  return (
    leaves.length === terms.length &&
    leaves.every((leaf, i) => leaf === terms[i]) &&
    (root === null || isNested(root))
  );
};

// What of the text no term, skipped stretch or bracket holds.
function unaccounted(text: string, { terms, skipped, brackets }: SearchReading): string {
  const left = text.split("");
  const take = (start: number, end: number) => left.fill(" ", start, end);
  for (const { span } of terms) take(span.start, span.end);
  for (const { span } of skipped) take(span.start, span.end);
  for (const { start, end } of brackets) {
    take(start, text.indexOf("(", start) + 1);
    if (text[end - 1] === ")") take(end - 1, end);
  }
  return left.join("");
}

const joinsOf = (part: Part | null, join: Join): number =>
  part?.type === "group"
    ? part.parts.reduce(
        (sum, child) => sum + joinsOf(child, join),
        part.join === join ? part.parts.length - 1 : 0,
      )
    : 0;

const SILENT = /^(?:and|or|\/|\s)*$/;
// After pow>"a the reader takes a quote mark no mark closes for a space (research note §2).
const BARE_COMPARISON_QUOTE = /(?:pow>|t!=).*"/;
const isAccountedFor = (text: string, reading: SearchReading): boolean => {
  let left = unaccounted(text, reading);
  if (BARE_COMPARISON_QUOTE.test(text)) left = left.replaceAll('"', " ");
  // Each "or" left joins two parts of its group, and each "and" stands between two.
  return (
    SILENT.test(left) &&
    (left.match(/or/g) ?? []).length === joinsOf(reading.root, "or") &&
    (left.match(/and/g) ?? []).length <= joinsOf(reading.root, "and")
  );
};

const isClosedAlike = (text: string, { root, unclosed }: SearchReading): boolean => {
  if (unclosed === "") return true;
  const closed = readAnyLength(text + unclosed);
  return closed.unclosed === "" && isSameTree(closed.root, root);
};

// Each way to keep some parts of the top "and", behind the name a suggestion puts first.
// Not after a comparison quote, which test/counterexamples/search-text.test.ts shows broken.
function keepsItsParts(text: string, { root }: SearchReading): boolean {
  if (BARE_COMPARISON_QUOTE.test(text)) return true;
  if (root?.type !== "group" || root.join !== "and" || root.negated) return true;
  for (let kept = 1; kept < 2 ** root.parts.length; kept++) {
    const parts = root.parts.filter((_, i) => (kept >> i) & 1);
    const cut = parts.map(({ span }) => text.slice(span.start, span.end));
    const again = readAnyLength(["zz", ...cut].join(" ")).root;
    if (again?.type !== "group" || again.join !== "and" || again.negated) return false;
    const [name, ...rest] = again.parts;
    if (name?.type !== "term" || name.value !== "zz" || rest.length !== parts.length) return false;
    if (!rest.every((part, i) => isSameTree(part, parts[i]!))) return false;
  }
  return true;
}

// A lone non-breaking hyphen is read as a hyphen, so a skipped stretch holds one there.
const isPlaced = (text: string, { skipped }: SearchReading): boolean =>
  skipped.every(({ span, text: held }) => {
    const typed = text.slice(span.start, span.end);
    return (
      held.length === typed.length && held.replace(/-/g, "\u2011") === typed.replace(/-/g, "\u2011")
    );
  });

const LAWS: [string, (text: string, reading: SearchReading) => boolean][] = [
  ["its terms are the tree's leaves, in text order and nested", (_, r) => isInOrder(r)],
  ["every character typed is searched, joins terms or is warned about", isAccountedFor],
  ["it means the same with what it leaves open closed", isClosedAlike],
  ['each part of its top "and" stays when others are cut out', keepsItsParts],
  ["a skipped stretch is the one its span marks, but for a non-breaking hyphen", isPlaced],
  ["it nests one level more than a third of its length at most", isShallow],
];

describe("a search of any text", () => {
  it.each(TEXTS)("keeps each law above, for %s", LONG, (_, parts, short, long) => {
    const checked = new Checked();
    const most = full ? long : short;
    eachText(parts, most, (text) => {
      const reading = readAnyLength(text);
      const broken = LAWS.find(([, holds]) => !holds(text, reading));
      checked.that(!broken, `${broken?.[0]}: ${text}`);
    });
    expect(checked.broken).toEqual([]);
    // 1 + n + n² + … + n^most, less the empty text.
    expect(checked.count).toBe((parts.length ** (most + 1) - 1) / (parts.length - 1) - 1);
  });
});
