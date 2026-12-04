// Checks the search text code on every search text in a stated scope, not on chosen
// cases: the reader, the writer, and the display options module's set and clear, which
// the search screens' sort selector, in-stock switch and advanced search stand on
// (decision 73). It runs the real code; there is no model of it.
//
//   npm run prove:search-text                       the usual four-piece scope
//   npm run prove:search-text -- --deep             one piece longer
//   npm run prove:search-text -- --text '-(-or)'    one text, every property
//   npm run prove:search-text -- --workers 4        on 4 worker threads
//   npm run prove:search-text -- --deep --part 2/4  the second of four parts of a scope
//   npm run prove:search-text -- --write-record     the usual scope, recorded if it holds
//   npm run prove:search-text -- --check-record     whether the usual entry is for these files
//   npm run prove:search-text -- --inputs-hash      the hash of the code the proof runs
//
// The scope: every text made by joining up to MAX_PIECES of PIECES, with nothing between
// them (a space is a piece). The properties are listed in PROPERTIES below, and in
// plain words in the prove-search-text skill (.claude/skills/prove-search-text/SKILL.md),
// with what each protects. It prints each property's count of texts that break it and
// its shortest breaking texts, and exits 1 when any property is broken by a text KNOWN
// doesn't cover.
//
// A usual or deep run prints `inputs:`, the hash of its worker bundle, normalized
// launcher, and Node majors. When every property holds, --write-record adds that
// hash and the counts to the coverage record (prove-search-text-coverage.json, beside
// this file), and with --part, as one part held, until every part has held on the same
// files; --check-record runs no proof, and exits 1 when the files differ from the entry's.
// Both take --deep for the deep scope's entry, and --record-file <path> for another
// file. --inputs-hash prints the hash alone.

import { once } from "node:events";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { parentPort, Worker, workerData } from "node:worker_threads";
import {
  clearDisplayOption,
  displayOptionsOf,
  setDisplayOption,
  type DisplayOptions,
} from "@/lib/search/display-options";
import {
  readAnyLength,
  type Group,
  type Part,
  type SearchReading,
  type Term,
} from "@/lib/search/reader";
import { canonicalValue, isSwitchOption } from "@/lib/search/words";
import { writeSearch } from "@/lib/search/writer";

// What a text is built from. Each piece is here for a rule of the reader or of the
// display options module: change the list when a rule is added (the skill, "When the
// code changes").
export const PIECES = [
  " ",
  "\u200b", // a zero-width space, which the reader reads as a space, as Scryfall does (LOC-31)
  "a", // a name word
  "t:b", // a search word that is no display option
  "or",
  "and",
  "(",
  ")",
  "-",
  // Two hyphens together: no minus sign, and in a word's name no part of it (Scryfall
  // reads them as an em dash).
  "--",
  "\u2011", // a non-breaking hyphen, which the reader reads as a hyphen
  "t-:b", // a search word with a hyphen in its name
  // A word search doesn't know, then < or >: a name word up to the next space or bracket
  // (LOC-28), as `x<a`, `x<"a"` and `x<(a` read.
  "x<",
  // A colon after a word's own: a word then two colons is a name word (LOC-29), as `o::`
  // and `c::` read.
  ":",
  '"',
  // Quote marks of both kinds, straight and curly: a value opened with one closes at the
  // next of its kind and holds the other kind's, and one with none of its kind after it
  // is part of a plain value.
  "'",
  "”",
  "‘",
  "'a", // a name word that starts with an apostrophe
  "o:'a", // a value that starts with one
  "!",
  "/", // with o: before it, the start or end of a pattern
  "/a/", // a slash-delimited name word, which can touch the terms on either side (LCB-221)
  "o:",
  "c:", // a colour word, whose value is plain text from a slash too
  "cn:8", // a number word, whose value is cut off where its number ends
  "pow=x", // a lone X, which ends a number word's value as a number does
  "pow=.", // a bare dot, read as 0, which ends a number word's value as a number does
  "pow>tou", // a stat's name, which ends a stat's value where no number comes first
  "usd>tou", // and every other number word's (#628)
  // A quote right after a number word's comparison: a quoted value, kept when empty too
  // (#641, LOC-70), as `pow>""`, `pow>"a"` and the unclosed `pow>"a` read.
  'pow>"',
  // A word that negates its own term, over an is: value, which ends at any mark but `_`
  // or a lone `-`: `not:x'a`, `not:x--` and `not:x++` read the rest as more text.
  "not:x",
  "order:cmc",
  // A value that ends at its closing quote or slash, so text can follow it with no space.
  'order:"cmc"',
  'order>""', // a comparison that searches for a name rather than setting the sort (LCB-168)
  "order:/cmc/",
  "sort=usd", // order: by its alias, with another comparison
  "direction:desc",
  "prefer:oldest",
  "include:unstocked",
  "include:extras",
  "++", // unique:prints, by its shorthand
  // A display option alone in brackets: with no space on either side, taking it out
  // brings its neighbours together, which separate pieces reach only with --deep.
  "(order:cmc)",
];
// --deep checks one piece more.
const MAX_PIECES = 4;

const BIT_ORDER = 1;
const BIT_DIRECTION = 2;
const BIT_PREFER = 4;
const BIT_UNIQUE = 8;
const BIT_INCLUDE = 16;
const BIT_UNKNOWN = 32;

function wordBit(word: string): number {
  switch (word) {
    case "order":
      return BIT_ORDER;
    case "direction":
      return BIT_DIRECTION;
    case "prefer":
      return BIT_PREFER;
    case "unique":
      return BIT_UNIQUE;
    case "include":
      return BIT_INCLUDE;
    default:
      return BIT_UNKNOWN;
  }
}

interface SetCheck {
  word: string;
  value: string;
  isSwitch: boolean;
  bit: number;
}

interface ClearCheck {
  word: string;
  value: string | undefined;
  isSwitch: boolean;
  bit: number;
}

// What the page's controls can ask for: each display option set to a listed value, and
// cleared. include: is a switch, set and cleared one value at a time.
const SET_SPECS: readonly [word: string, value: string][] = [
  ["order", "usd"],
  ["order", "name"],
  ["direction", "desc"],
  ["unique", "art"],
  ["include", "unstocked"],
  ["include", "extras"],
];
const CLEAR_SPECS: readonly [word: string, value?: string][] = [
  ["order"],
  ["direction"],
  ["prefer"],
  ["unique"],
  ["include", "unstocked"],
  ["include", "extras"],
];

export const SETS: SetCheck[] = SET_SPECS.map(([word, value]) => ({
  word,
  value,
  isSwitch: isSwitchOption(word),
  bit: wordBit(word),
}));
export const CLEARS: ClearCheck[] = CLEAR_SPECS.map(([word, value]) => ({
  word,
  value,
  isSwitch: isSwitchOption(word),
  bit: wordBit(word),
}));

const PROPERTIES = {
  "reads-any-text":
    "the reader takes any text without an error, and each term's stretch lies inside the text, in order",
  "writes-back-the-same": "a search written from its parts reads back as the same parts",
  "set-takes-effect":
    "after a display option is set, it is the one in effect, outside brackets, with no other term for it left",
  "set-keeps-the-search":
    "setting a display option leaves every other part of the search, and every other display option, as it was read, and adds no stretch the reader skips",
  "set-twice-is-once": "setting a display option that is already set changes nothing",
  "clear-removes": "after a display option is cleared, no term for it is left",
  "clear-keeps-the-search":
    "clearing a display option leaves every other part of the search, and every other display option, as it was read, and adds no stretch the reader skips",
  "clear-twice-is-once": "clearing a display option that is already clear changes nothing",
} as const;
type Property = keyof typeof PROPERTIES;

// Breaks found and reported to Ronny, which stay failing until the code is changed:
// each property with a pattern for the texts known to break it. A break it covers is
// printed as known and doesn't fail the run; any other does. Never add a pattern to make
// a run pass: add one only after the break is reported to Ronny, with the date, and
// remove it in the PR that fixes the code (the skill, "Known breaks").

const KNOWN: Partial<Record<Property, RegExp>> = {};

interface Break {
  text: string;
  detail: string;
  known: boolean;
}

interface PropertyBreaks {
  count: number;
  unknown: number;
  shortest: Break[];
}

const breaks = new Map<Property, PropertyBreaks>();

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function addBreaks(property: Property, more: PropertyBreaks): void {
  const found = breaks.get(property) ?? { count: 0, unknown: 0, shortest: [] };
  breaks.set(property, found);
  found.count += more.count;
  found.unknown += more.unknown;
  found.shortest.push(...more.shortest);
  found.shortest.sort(
    (a, b) =>
      Number(a.known) - Number(b.known) ||
      a.text.length - b.text.length ||
      compareStrings(a.text, b.text) ||
      compareStrings(a.detail, b.detail),
  );
  found.shortest.splice(5);
}

function report(property: Property, text: string, detail: string): void {
  const known = KNOWN[property]?.test(text) ?? false;
  addBreaks(property, { count: 1, unknown: known ? 0 : 1, shortest: [{ text, detail, known }] });
}

// A term without its stretch of text: what it means, and how it was typed.
function termKey(term: Term): string {
  const { word, typed, comparison, value, form, exact, negated } = term;
  const head = exact ? "!" : typed === "" ? "" : typed + comparison;
  const written = form === "quoted" ? `"${value}"` : form === "regex" ? `/${value}/` : value;
  return `${negated ? "not " : ""}[${word}] ${head}${written}`;
}

function sameTerm(a: Term, b: Term, aNegated: boolean, bNegated: boolean): boolean {
  if (
    aNegated !== bNegated ||
    a.word !== b.word ||
    a.exact !== b.exact ||
    a.form !== b.form ||
    a.value !== b.value
  ) {
    return false;
  }
  if (a.exact) return true;
  return a.typed === b.typed && (a.typed === "" || a.comparison === b.comparison);
}

// A part without its stretches of text, exactly as read.
export function outline(part: Part | null): string {
  if (!part) return "nothing";
  if (part.type === "term") return termKey(part);
  const parts = part.parts.map(outline);
  return `${part.negated ? "not " : ""}${part.join}(${parts.join(", ")})`;
}

export function samePart(a: Part | null, b: Part | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.type === "term") {
    return b.type === "term" && sameTerm(a, b, a.negated, b.negated);
  }
  if (b.type !== "group") return false;
  if (a.negated !== b.negated || a.join !== b.join) return false;
  const aParts = a.parts;
  const bParts = b.parts;
  if (aParts.length !== bParts.length) return false;
  for (let i = 0; i < aParts.length; i += 1) {
    const aChild = aParts[i]!;
    const bChild = bParts[i]!;
    if (aChild.type === "term") {
      if (bChild.type !== "term" || !sameTerm(aChild, bChild, aChild.negated, bChild.negated)) {
        return false;
      }
    } else if (!samePart(aChild, bChild)) {
      return false;
    }
  }
  return true;
}

// A name search that starts with a display option's word must survive edits to that
// option. The in-stock switch keeps its local comparison rule.
function isFor(term: Term, word: string, value: string | undefined, isSwitch: boolean): boolean {
  if (term.word !== word) return false;
  if (
    term.comparison !== ":" &&
    term.comparison !== "=" &&
    term.form !== "regex" &&
    !(word === "include" && term.value.toLowerCase() === "unstocked")
  )
    return false;
  if (!isSwitch || value === undefined) return true;
  return term.value === value || canonicalValue(word, term.value) === value;
}

// The part without the display option's terms, as search would read what is left: a
// group left with one part is that part, and one left with none is nothing.
export function without(
  part: Part | null,
  word: string,
  value: string | undefined,
  isSwitch: boolean,
): string {
  const keep = (kept: Part | null, flipped: boolean): string | null => {
    if (!kept) return null;
    if (kept.type === "term") {
      if (isFor(kept, word, value, isSwitch)) return null;
      return termKey({ ...kept, negated: kept.negated !== flipped });
    }
    const negated = kept.negated !== flipped;
    const parts: string[] = [];
    let only: Part | null = null;
    for (let i = 0; i < kept.parts.length; i += 1) {
      const child = kept.parts[i]!;
      const formatted = keep(child, false);
      if (formatted === null) continue;
      if (parts.length === 0) only = child;
      parts.push(formatted);
    }
    if (parts.length === 0) return null;
    if (parts.length === 1) return negated ? keep(only!, true) : parts[0]!;
    return `${negated ? "not " : ""}${kept.join}(${parts.join(", ")})`;
  };
  return keep(part, false) ?? "nothing";
}

function groupHasLive(
  group: Group,
  word: string,
  value: string | undefined,
  isSwitch: boolean,
): boolean {
  const parts = group.parts;
  for (let i = 0; i < parts.length; i += 1) {
    const child = parts[i]!;
    if (
      child.type === "term"
        ? !isFor(child, word, value, isSwitch)
        : groupHasLive(child, word, value, isSwitch)
    ) {
      return true;
    }
  }
  return false;
}

interface Unwrapped {
  node: Part;
  negated: boolean;
}

function unwrapWithout(
  group: Group,
  word: string,
  value: string | undefined,
  isSwitch: boolean,
): Unwrapped | null {
  let node: Group = group;
  let negated = false;
  for (;;) {
    const parts = node.parts;
    let only: Part | null = null;
    let live = 0;
    for (let i = 0; i < parts.length; i += 1) {
      const child = parts[i]!;
      const isLive =
        child.type === "term"
          ? !isFor(child, word, value, isSwitch)
          : groupHasLive(child, word, value, isSwitch);
      if (isLive) {
        live += 1;
        if (live === 1) only = child;
        else break;
      }
    }
    if (live === 0) return null;
    negated = node.negated !== negated;
    if (live === 1) {
      if (only!.type === "term") {
        return { node: only!, negated: only!.negated !== negated };
      }
      node = only!;
      continue;
    }
    return { node, negated };
  }
}

function sameUnwrapped(
  aNode: Group,
  bNode: Group,
  word: string,
  value: string | undefined,
  isSwitch: boolean,
): boolean {
  const aParts = aNode.parts;
  const bParts = bNode.parts;
  const aLen = aParts.length;
  const bLen = bParts.length;
  let ai = 0;
  let bi = 0;
  while (ai < aLen && bi < bLen) {
    const aPart = aParts[ai]!;
    const bPart = bParts[bi]!;
    if (
      aPart.type === "term" &&
      bPart.type === "term" &&
      aPart.word !== word &&
      bPart.word !== word
    ) {
      if (!sameTerm(aPart, bPart, aPart.negated, bPart.negated)) return false;
      ai += 1;
      bi += 1;
      continue;
    }
    break;
  }
  for (;;) {
    let aChild: Part | null = null;
    let aChildNeg = false;
    while (ai < aLen) {
      const part = aParts[ai]!;
      ai += 1;
      if (part.type === "term") {
        if (!isFor(part, word, value, isSwitch)) {
          aChild = part;
          aChildNeg = part.negated;
          break;
        }
      } else {
        const unwrapped = unwrapWithout(part, word, value, isSwitch);
        if (unwrapped !== null) {
          aChild = unwrapped.node;
          aChildNeg = unwrapped.negated;
          break;
        }
      }
    }
    if (aChild === null) {
      while (bi < bLen) {
        const part = bParts[bi]!;
        bi += 1;
        if (
          part.type === "term"
            ? !isFor(part, word, value, isSwitch)
            : groupHasLive(part, word, value, isSwitch)
        ) {
          return false;
        }
      }
      return true;
    }
    let bChild: Part | null = null;
    let bChildNeg = false;
    while (bi < bLen) {
      const part = bParts[bi]!;
      bi += 1;
      if (part.type === "term") {
        if (!isFor(part, word, value, isSwitch)) {
          bChild = part;
          bChildNeg = part.negated;
          break;
        }
      } else {
        const unwrapped = unwrapWithout(part, word, value, isSwitch);
        if (unwrapped !== null) {
          bChild = unwrapped.node;
          bChildNeg = unwrapped.negated;
          break;
        }
      }
    }
    if (bChild === null) return false;
    if (aChild.type === "term") {
      if (bChild.type !== "term" || !sameTerm(aChild, bChild, aChildNeg, bChildNeg)) return false;
    } else if (
      bChild.type !== "group" ||
      aChildNeg !== bChildNeg ||
      aChild.join !== bChild.join ||
      !sameUnwrapped(aChild, bChild, word, value, isSwitch)
    ) {
      return false;
    }
  }
}

function sameWithoutGroupsFallback(
  a: Group,
  b: Group,
  word: string,
  value: string | undefined,
  isSwitch: boolean,
): boolean {
  const aUnwrapped = unwrapWithout(a, word, value, isSwitch);
  const bUnwrapped = unwrapWithout(b, word, value, isSwitch);
  if (aUnwrapped === null || bUnwrapped === null) return aUnwrapped === bUnwrapped;
  const { node: aNode, negated: aNeg } = aUnwrapped;
  const { node: bNode, negated: bNeg } = bUnwrapped;
  if (aNode.type === "term") {
    return bNode.type === "term" && sameTerm(aNode, bNode, aNeg, bNeg);
  }
  if (bNode.type !== "group" || aNeg !== bNeg || aNode.join !== bNode.join) return false;
  if (aNode === a && bNode === b) return false;
  return sameUnwrapped(aNode, bNode, word, value, isSwitch);
}

export function sameWithout(
  a: Part | null,
  b: Part | null,
  word: string,
  value: string | undefined,
  isSwitch: boolean,
): boolean {
  if (a === b) return true;
  if (a === null) {
    return b!.type === "term"
      ? isFor(b!, word, value, isSwitch)
      : !groupHasLive(b!, word, value, isSwitch);
  }
  if (b === null) {
    return a.type === "term"
      ? isFor(a, word, value, isSwitch)
      : !groupHasLive(a, word, value, isSwitch);
  }
  if (a.type === "term") {
    if (isFor(a, word, value, isSwitch)) {
      return b.type === "term"
        ? isFor(b, word, value, isSwitch)
        : !groupHasLive(b, word, value, isSwitch);
    }
    if (b.type === "term") {
      return !isFor(b, word, value, isSwitch) && sameTerm(a, b, a.negated, b.negated);
    }
    const bUnwrapped = unwrapWithout(b, word, value, isSwitch);
    return (
      bUnwrapped !== null &&
      bUnwrapped.node.type === "term" &&
      sameTerm(a, bUnwrapped.node, a.negated, bUnwrapped.negated)
    );
  }
  if (b.type === "term") {
    if (isFor(b, word, value, isSwitch)) {
      return !groupHasLive(a, word, value, isSwitch);
    }
    const aUnwrapped = unwrapWithout(a, word, value, isSwitch);
    return (
      aUnwrapped !== null &&
      aUnwrapped.node.type === "term" &&
      sameTerm(aUnwrapped.node, b, aUnwrapped.negated, b.negated)
    );
  }
  if (a.negated === b.negated && a.join === b.join && sameUnwrapped(a, b, word, value, isSwitch)) {
    return true;
  }
  return sameWithoutGroupsFallback(a, b, word, value, isSwitch);
}

export function optionsBesides(
  displayOptions: DisplayOptions,
  word: string,
  value: string | undefined,
  isSwitch: boolean,
): string {
  const { replaced, bracketed, ...options } = displayOptions;
  // Without each term's own minus sign: the reader moves one from before the brackets onto
  // a term left alone in them (`-(x)` is `-x`), and what a minus sign means for a display
  // option is already in the options in effect.
  const others = (terms: readonly Term[]) =>
    terms
      .filter((term) => !isFor(term, word, value, isSwitch))
      .map((term) => termKey({ ...term, negated: false }));
  return JSON.stringify({
    ...options,
    order: word === "order" ? undefined : options.order,
    // Without a direction: term, the direction is the sort's own.
    direction: word === "order" || word === "direction" ? undefined : options.direction,
    prefer: word === "prefer" ? undefined : options.prefer,
    unique: word === "unique" ? undefined : options.unique,
    unstockedShown: value === "unstocked" ? undefined : options.unstockedShown,
    // unique:art shows extras, as include:extras does.
    extrasShown: word === "unique" || value === "extras" ? undefined : options.extrasShown,
    replaced: others(replaced),
    bracketed: others(bracketed),
  });
}

function sameOtherTerms(
  a: readonly Term[],
  b: readonly Term[],
  word: string,
  value: string | undefined,
  isSwitch: boolean,
): boolean {
  const aLen = a.length;
  const bLen = b.length;
  let ai = 0;
  let bi = 0;
  for (;;) {
    while (ai < aLen && isFor(a[ai]!, word, value, isSwitch)) ai += 1;
    while (bi < bLen && isFor(b[bi]!, word, value, isSwitch)) bi += 1;
    if (ai === aLen || bi === bLen) {
      return ai === aLen && bi === bLen;
    }
    if (!sameTerm(a[ai]!, b[bi]!, false, false)) return false;
    ai += 1;
    bi += 1;
  }
}

/**
 * @internal The prover's test reads this list. Typecheck requires a key for every display option.
 */
export const CHECKED_DISPLAY_OPTION_KEYS = {
  order: true,
  direction: true,
  prefer: true,
  unique: true,
  unstockedShown: true,
  extrasShown: true,
  replaced: true,
  bracketed: true,
} satisfies Record<keyof DisplayOptions, true>;

export function sameOptionsBesides(
  before: DisplayOptions,
  after: DisplayOptions,
  word: string,
  value: string | undefined,
  isSwitch: boolean,
): boolean {
  if (before.order !== after.order && word !== "order") return false;
  if (before.direction !== after.direction && word !== "order" && word !== "direction") {
    return false;
  }
  if (before.prefer !== after.prefer && word !== "prefer") return false;
  if (before.unique !== after.unique && word !== "unique") return false;
  if (before.unstockedShown !== after.unstockedShown && value !== "unstocked") return false;
  if (before.extrasShown !== after.extrasShown && word !== "unique" && value !== "extras") {
    return false;
  }
  if (
    (before.replaced.length !== 0 || after.replaced.length !== 0) &&
    !sameOtherTerms(before.replaced, after.replaced, word, value, isSwitch)
  ) {
    return false;
  }
  if (
    (before.bracketed.length !== 0 || after.bracketed.length !== 0) &&
    !sameOtherTerms(before.bracketed, after.bracketed, word, value, isSwitch)
  ) {
    return false;
  }
  return true;
}

export function inEffect(options: DisplayOptions, word: string, value: string): boolean {
  if (word === "order") return options.order === value;
  if (word === "include") {
    return value === "unstocked" ? options.unstockedShown : options.extrasShown;
  }
  if (word === "direction") return options.direction === value;
  if (word === "unique") return options.unique === value;
  if (word === "prefer") return options.prefer === value;
  return false;
}

function countFor(
  terms: readonly Term[],
  word: string,
  value: string | undefined,
  isSwitch: boolean,
): number {
  let count = 0;
  for (let i = 0; i < terms.length; i += 1) {
    if (isFor(terms[i]!, word, value, isSwitch)) count += 1;
  }
  return count;
}

function hasFor(
  terms: readonly Term[],
  word: string,
  value: string | undefined,
  isSwitch: boolean,
): boolean {
  for (let i = 0; i < terms.length; i += 1) {
    if (isFor(terms[i]!, word, value, isSwitch)) return true;
  }
  return false;
}

function describeEdit(action: "set" | "clear", word: string, value: string | undefined): string {
  return value === undefined ? `${action} ${word}:` : `${action} ${word}:${value}`;
}

interface CheckedReading {
  reading: SearchReading;
  presentMask: number;
}

function checkReader(text: string): CheckedReading | null {
  let reading: SearchReading;
  try {
    reading = readAnyLength(text);
  } catch (error) {
    report("reads-any-text", text, `the reader threw: ${String(error)}`);
    return null;
  }
  const terms = reading.terms;
  const textLen = text.length;
  let end = 0;
  let presentMask = BIT_UNKNOWN;
  for (let i = 0; i < terms.length; i += 1) {
    const term = terms[i]!;
    const span = term.span;
    if (span.start < end || span.end <= span.start || span.end > textLen) {
      report("reads-any-text", text, `a term's stretch is ${span.start} to ${span.end}`);
      return null;
    }
    end = span.end;
    const word = term.word;
    if (word.length >= 5) {
      if (word === "order") presentMask |= BIT_ORDER;
      else if (word === "direction") presentMask |= BIT_DIRECTION;
      else if (word === "prefer") presentMask |= BIT_PREFER;
      else if (word === "unique") presentMask |= BIT_UNIQUE;
      else if (word === "include") presentMask |= BIT_INCLUDE;
    }
  }
  return { reading, presentMask };
}

function checkWriter(reading: SearchReading): void {
  const written = writeSearch(reading.root);
  if (written === reading.text) return;
  const reread = readAnyLength(written);
  if (samePart(reading.root, reread.root)) return;
  const first = outline(reading.root);
  const again = outline(reread.root);
  if (again === first) return;
  const shown = JSON.stringify(written);
  const detail = `read as ${first}, written as ${shown}, which reads as ${again}`;
  report("writes-back-the-same", reading.text, detail);
}

function reportKeptSearch(
  property: Property,
  before: SearchReading,
  after: SearchReading,
  action: "set" | "clear",
  word: string,
  value: string | undefined,
  isSwitch: boolean,
): void {
  const was = without(before.root, word, value, isSwitch);
  const now = without(after.root, word, value, isSwitch);
  if (was !== now) {
    const did = describeEdit(action, word, value);
    const gives = JSON.stringify(after.text);
    const detail = `${did} gives ${gives}: the rest of the search was ${was}, now ${now}`;
    report(property, before.text, detail);
  }
}

function reportKeptOptions(
  property: Property,
  before: SearchReading,
  beforeOptions: DisplayOptions,
  after: SearchReading,
  afterOptions: DisplayOptions,
  action: "set" | "clear",
  word: string,
  value: string | undefined,
  isSwitch: boolean,
): void {
  const was = optionsBesides(beforeOptions, word, value, isSwitch);
  const now = optionsBesides(afterOptions, word, value, isSwitch);
  if (was !== now) {
    const did = describeEdit(action, word, value);
    const gives = JSON.stringify(after.text);
    const detail = `${did} gives ${gives}: the other display options was ${was}, now ${now}`;
    report(property, before.text, detail);
  }
}

// The first stretch `after` skips beyond the count of its reason that `before` skips:
// each skipped stretch is a warning the player sees (warningsFor in
// src/db/search/engine.ts). Counted by reason, as closing what a text leaves open can
// lengthen a stretch that was skipped already: `"` is empty, and so is the `""` it closes to.
function newlySkipped(before: SearchReading, after: SearchReading): string | undefined {
  if (after.skipped.length === 0) return undefined;
  const was = new Map<string, number>();
  for (const { reason } of before.skipped) was.set(reason, (was.get(reason) ?? 0) + 1);
  for (const { text, reason } of after.skipped) {
    const left = was.get(reason) ?? 0;
    if (left === 0) return `${JSON.stringify(text)} (${reason})`;
    was.set(reason, left - 1);
  }
  return undefined;
}

// What an edit must keep: the rest of the search as read, with each term as typed, the
// other display options in effect, and no more stretches skipped.
function checkKept(
  property: Property,
  before: SearchReading,
  beforeOptions: DisplayOptions,
  after: SearchReading,
  afterOptions: DisplayOptions,
  action: "set" | "clear",
  word: string,
  value: string | undefined,
  isSwitch: boolean,
): void {
  if (!sameWithout(before.root, after.root, word, value, isSwitch)) {
    reportKeptSearch(property, before, after, action, word, value, isSwitch);
  }
  if (!sameOptionsBesides(beforeOptions, afterOptions, word, value, isSwitch)) {
    reportKeptOptions(
      property,
      before,
      beforeOptions,
      after,
      afterOptions,
      action,
      word,
      value,
      isSwitch,
    );
  }
  const skipped = newlySkipped(before, after);
  if (skipped !== undefined) {
    const did = describeEdit(action, word, value);
    const gives = JSON.stringify(after.text);
    report(property, before.text, `${did} gives ${gives}, which skips ${skipped}`);
  }
}

function reportEditTwice(
  property: Property,
  text: string,
  action: "set" | "clear",
  word: string,
  value: string | undefined,
  result: string,
  twice: string,
): void {
  const did = describeEdit(action, word, value);
  const gives = JSON.stringify(result);
  const again = JSON.stringify(twice);
  report(property, text, `${did} gives ${gives}, and again ${again}`);
}

function checkSet(
  before: SearchReading,
  beforeOptions: DisplayOptions,
  presentMask: number,
  entry: SetCheck,
): void {
  const { word, value, isSwitch, bit } = entry;
  const { text } = before;
  const result = setDisplayOption(text, word, value);
  const changed = result !== text;
  const after = changed ? readAnyLength(result) : before;
  const afterOptions = changed ? displayOptionsOf(after) : beforeOptions;
  let problem: string | null = null;
  if (!inEffect(afterOptions, word, value)) {
    problem = "it isn't in effect";
  } else {
    const left =
      !changed && (presentMask & bit) === 0 ? 0 : countFor(after.terms, word, value, isSwitch);
    if (left !== 1) problem = `${left} terms for it are left`;
    else if (
      afterOptions.bracketed.length > 0 &&
      hasFor(afterOptions.bracketed, word, value, isSwitch)
    ) {
      problem = "its term is inside brackets";
    }
  }
  if (problem) {
    const did = describeEdit("set", word, value);
    const gives = JSON.stringify(result);
    report("set-takes-effect", text, `${did} gives ${gives}: ${problem}`);
  }
  if (!changed) return;
  checkKept(
    "set-keeps-the-search",
    before,
    beforeOptions,
    after,
    afterOptions,
    "set",
    word,
    value,
    isSwitch,
  );
  const twice = setDisplayOption(result, word, value);
  if (twice !== result) {
    reportEditTwice("set-twice-is-once", text, "set", word, value, result, twice);
  }
}

function checkClear(
  before: SearchReading,
  beforeOptions: DisplayOptions,
  presentMask: number,
  entry: ClearCheck,
): void {
  const { word, value, isSwitch, bit } = entry;
  const { text } = before;
  const result = clearDisplayOption(text, word, value);
  if (result === text) {
    const left = (presentMask & bit) === 0 ? 0 : countFor(before.terms, word, value, isSwitch);
    if (left > 0) {
      const did = describeEdit("clear", word, value);
      const gives = JSON.stringify(result);
      report("clear-removes", text, `${did} gives ${gives}: ${left} terms are left`);
    }
    return;
  }
  const after = readAnyLength(result);
  const left = countFor(after.terms, word, value, isSwitch);
  if (left > 0) {
    const did = describeEdit("clear", word, value);
    const gives = JSON.stringify(result);
    report("clear-removes", text, `${did} gives ${gives}: ${left} terms are left`);
  }
  checkKept(
    "clear-keeps-the-search",
    before,
    beforeOptions,
    after,
    displayOptionsOf(after),
    "clear",
    word,
    value,
    isSwitch,
  );
  const twice = clearDisplayOption(result, word, value);
  if (twice !== result) {
    reportEditTwice("clear-twice-is-once", text, "clear", word, value, result, twice);
  }
}

function checkText(text: string): number {
  const checked = checkReader(text);
  if (!checked) return 1;
  const { reading, presentMask } = checked;
  checkWriter(reading);
  const beforeOptions = displayOptionsOf(reading);
  for (let i = 0; i < SETS.length; i += 1) {
    checkSet(reading, beforeOptions, presentMask, SETS[i]!);
  }
  for (let i = 0; i < CLEARS.length; i += 1) {
    checkClear(reading, beforeOptions, presentMask, CLEARS[i]!);
  }
  return 1;
}

// Part `index` of `of` (--part), for a scope run in parts, one run each.
export interface ScopePart {
  index: number;
  of: number;
}

// The units a run checks: `first`, then each `step` on, `count` of them.
interface Units {
  first: number;
  step: number;
  count: number;
}

interface WorkQueue extends Units {
  most: number;
  nextUnit: SharedArrayBuffer;
}

// What src/tools/prove-search-text.mjs gives the proof it starts, and what the proof
// gives each worker thread it starts.
type ProofData =
  | { mode: "main"; inputsSha256: string; inputFiles: string[] }
  | ({ mode: "work" } & WorkQueue);
type MainData = Extract<ProofData, { mode: "main" }>;

export function unitCountFor(most: number): number {
  return most >= 2 ? 1 + PIECES.length * PIECES.length : 1;
}

// A part takes every `of`-th unit from its own index, so the parts share the costlier
// units alike, and together take each unit once.
export function unitsOf(most: number, part: ScopePart | undefined): Units {
  const units = unitCountFor(most);
  if (!part) return { first: 0, step: 1, count: units };
  const first = part.index - 1;
  return { first, step: part.of, count: first < units ? Math.ceil((units - first) / part.of) : 0 };
}

function visitExtensions(
  prefix: string,
  remaining: number,
  visit: (text: string) => number,
): number {
  let checked = visit(prefix);
  if (remaining === 0) return checked;
  const count = PIECES.length;
  if (remaining === 2) {
    for (let i = 0; i < count; i += 1) {
      const p1 = prefix + PIECES[i]!;
      checked += visit(p1);
      for (let j = 0; j < count; j += 1) {
        checked += visit(p1 + PIECES[j]!);
      }
    }
    return checked;
  }
  if (remaining === 3) {
    for (let i = 0; i < count; i += 1) {
      const p1 = prefix + PIECES[i]!;
      checked += visit(p1);
      for (let j = 0; j < count; j += 1) {
        const p2 = p1 + PIECES[j]!;
        checked += visit(p2);
        for (let k = 0; k < count; k += 1) {
          checked += visit(p2 + PIECES[k]!);
        }
      }
    }
    return checked;
  }
  for (let i = 0; i < count; i += 1) {
    checked += visitExtensions(prefix + PIECES[i]!, remaining - 1, visit);
  }
  return checked;
}

export function visitUnit(unit: number, most: number, visit: (text: string) => number): number {
  if (unit === 0) {
    let checked = visit("");
    if (most < 1) return checked;
    const count = PIECES.length;
    for (let i = 0; i < count; i += 1) {
      checked += visit(PIECES[i]!);
    }
    return checked;
  }
  const count = PIECES.length;
  const pair = count * count - unit;
  const a = Math.floor(pair / count);
  const b = pair % count;
  return visitExtensions(PIECES[a]! + PIECES[b]!, most - 2, visit);
}

function checkWorkQueue({ most, nextUnit, first, step, count }: WorkQueue) {
  const cursor = new Int32Array(nextUnit);
  let checked = 0;
  for (;;) {
    const next = Atomics.add(cursor, 0, 1);
    if (next >= count) break;
    checked += visitUnit(first + next * step, most, checkText);
  }
  return { checked, breaks };
}

type Summary = ReturnType<typeof checkWorkQueue>;

async function checkInWorker(work: WorkQueue): Promise<Summary> {
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { mode: "work", ...work } satisfies ProofData,
  });
  let summary: Summary | undefined;
  worker.once("message", (result: Summary) => {
    summary = result;
  });
  const [code] = await once(worker, "exit");
  if (code !== 0) {
    console.error(`Proof worker exited with code ${code}`);
    process.exit(code);
  }
  if (!summary) throw new Error("Proof worker exited without a summary");
  return summary;
}

// How many of the run's units of work are done, for the heavy-run lock file to say.
type Progress = (done: number, total: number) => void;

async function checkScope(
  most: number,
  one: string | undefined,
  workers: number,
  part: ScopePart | undefined,
  progress: Progress | undefined,
) {
  if (one !== undefined) {
    return checkText(one);
  }
  const units = unitsOf(most, part);
  const threads = Math.min(workers, units.count);
  if (threads <= 1) {
    let checked = 0;
    for (let next = 0; next < units.count; next += 1) {
      checked += visitUnit(units.first + next * units.step, most, checkText);
      progress?.(next + 1, units.count);
    }
    return checked;
  }

  const nextUnit = new SharedArrayBuffer(4);
  const cursor = new Int32Array(nextUnit);
  Atomics.store(cursor, 0, 0);
  const work: WorkQueue = { most, nextUnit, ...units };
  // The units the workers have taken, each done or under way.
  const taken = () => Math.min(Atomics.load(cursor, 0), units.count);
  const noting = progress && setInterval(() => progress(taken(), units.count), 15_000);
  let summaries: Summary[];
  try {
    summaries = await Promise.all(Array.from({ length: threads }, () => checkInWorker(work)));
  } finally {
    clearInterval(noting);
  }
  let checked = 0;
  for (const summary of summaries) {
    checked += summary.checked;
    for (const [property, more] of summary.breaks) addBreaks(property, more);
  }
  return checked;
}

type Scope = "usual" | "deep";

// A scope's entry in the coverage record: the files a run proved, by their hash, and
// what it checked them on.
interface CoverageEntry {
  date: string;
  inputsSha256: string;
  pieces: number;
  maxPieces: number;
  texts: number;
  properties: number;
  knownBreaks: number;
}

// The parts of a scope that held, each run on its own (--part), until every part has
// held on the same files: those make the scope's entry.
interface PartsEntry {
  inputsSha256: string;
  of: number;
  held: HeldPart[];
}

interface HeldPart {
  part: number;
  date: string;
  texts: number;
  knownBreaks: number;
}

interface CoverageRecord {
  usual?: CoverageEntry;
  deep?: CoverageEntry;
  parts?: Partial<Record<Scope, PartsEntry>>;
}

const RECORD_FILE = "src/tools/prove-search-text-coverage.json";
// How long a writer waits for another live one to finish with the record.
const RECORD_LOCK_WAIT_MS = 60_000;
const RECORD_LOCK_RETRY_MS = 25;

// The record in the file, with no entry when there is no file.
function readRecord(file: string): CoverageRecord {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as CoverageRecord;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

// Written beside the file and renamed over it, so a reader sees the old record or the new
// one whole.
function writeRecord(file: string, { usual, deep, parts }: CoverageRecord): void {
  const anyParts = parts?.usual || parts?.deep ? parts : undefined;
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify({ usual, deep, parts: anyParts }, null, 2) + "\n");
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

// Runs `body` while this process holds <file>.lock, which names it, so runs that finish
// together take turns at reading and rewriting the record and none drops another's part.
// A lock whose process has ended is removed.
async function withRecordLock(file: string, body: () => void): Promise<void> {
  const lock = `${file}.lock`;
  const giveUp = Date.now() + RECORD_LOCK_WAIT_MS;
  let said = false;
  for (;;) {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    let holder: number;
    try {
      holder = Number(readFileSync(lock, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    // A lock just made may not name its process yet.
    if (Number.isSafeInteger(holder) && holder > 0 && !isRunning(holder)) {
      rmSync(lock, { force: true });
      continue;
    }
    if (Date.now() > giveUp) {
      throw new Error(
        `${lock} is still held by process ${holder}; remove it if that isn't a prover`,
      );
    }
    if (!said) console.error(`Waiting for ${lock}, held by process ${holder}.`);
    said = true;
    await sleep(RECORD_LOCK_RETRY_MS);
  }
  try {
    body();
  } finally {
    rmSync(lock, { force: true });
  }
}

function partsLeft({ of, held }: PartsEntry): number[] {
  const done = new Set(held.map(({ part }) => part));
  return Array.from({ length: of }, (_, i) => i + 1).filter((part) => !done.has(part));
}

// Records a run that held: a whole scope as its entry, and a part among the parts held
// on the same files, until the last of them makes the entry. Parts held on other files,
// or out of another count of parts, are dropped.
function recordRun(
  file: string,
  scope: Scope,
  part: ScopePart | undefined,
  run: CoverageEntry,
): void {
  const record = readRecord(file);
  const write = (entry: CoverageEntry) =>
    writeRecord(file, {
      ...record,
      [scope]: entry,
      parts: { ...record.parts, [scope]: undefined },
    });
  if (!part) {
    write(run);
    console.log(`Wrote the ${scope} entry to ${file}.`);
    return;
  }
  const earlier = record.parts?.[scope];
  const same = earlier?.inputsSha256 === run.inputsSha256 && earlier.of === part.of;
  if (earlier && !same) {
    console.log(`Dropped the ${scope} parts held before: they were for other files or parts.`);
  }
  const { date, texts, knownBreaks } = run;
  const held = [
    ...(same ? earlier.held.filter(({ part: index }) => index !== part.index) : []),
    { part: part.index, date, texts, knownBreaks },
  ].sort((a, b) => a.part - b.part);
  const parts: PartsEntry = { inputsSha256: run.inputsSha256, of: part.of, held };
  const left = partsLeft(parts);
  if (left.length > 0) {
    writeRecord(file, { ...record, parts: { ...record.parts, [scope]: parts } });
    const toRun = left.join(", ");
    const wrote = `Wrote part ${part.index} of ${part.of} of the ${scope} scope to ${file}`;
    console.log(`${wrote}; still to run: ${toRun}.`);
    return;
  }
  write({
    ...run,
    texts: held.reduce((sum, one) => sum + one.texts, 0),
    knownBreaks: held.reduce((sum, one) => sum + one.knownBreaks, 0),
  });
  console.log(`Wrote the ${scope} entry to ${file}, from its ${part.of} parts.`);
}

function checkRecord(file: string, scope: Scope, { inputsSha256, inputFiles }: MainData) {
  const record = readRecord(file);
  const entry = record[scope];
  if (entry?.inputsSha256 === inputsSha256) {
    console.log(`The ${scope} entry in ${file} (${entry.date}) is for these files.`);
    console.log(`inputs: ${inputsSha256}`);
    return true;
  }
  console.log(
    entry
      ? `The ${scope} entry in ${file} (${entry.date}) is for other files.`
      : `${file} has no ${scope} entry.`,
  );
  if (entry) console.log(`recorded: ${entry.inputsSha256}`);
  console.log(`inputs:   ${inputsSha256}`);
  console.log("The inputs:");
  for (const input of inputFiles) console.log(`  ${input}`);
  const flags = scope === "deep" ? "--deep --write-record" : "--write-record";
  console.log(`Run npm run prove:search-text -- ${flags} to prove them and record the run.`);
  const parts = record.parts?.[scope];
  if (parts?.inputsSha256 === inputsSha256) {
    const held = parts.held.map(({ part }) => part).join(", ");
    const left = partsLeft(parts).join(", ");
    console.log(`Parts ${held} of ${parts.of} held on these files; still to run with --part:`);
    console.log(`  ${left}`);
  }
  return false;
}

// Today in the machine's time zone.
function today(): string {
  const now = new Date();
  const pad = (number: number) => String(number).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function readOptions() {
  // parseArgs refuses a value after --text that starts with a minus sign, but takes
  // --text=<value> whole.
  const given = process.argv.slice(2);
  const args: string[] = [];
  while (given.length > 0) {
    const arg = given.shift()!;
    args.push(arg === "--text" && given.length > 0 ? `--text=${given.shift()}` : arg);
  }
  const { values } = parseArgs({
    args,
    options: {
      deep: { type: "boolean", default: false },
      text: { type: "string" },
      workers: { type: "string" },
      part: { type: "string" },
      "write-record": { type: "boolean", default: false },
      "check-record": { type: "boolean", default: false },
      "record-file": { type: "string", default: RECORD_FILE },
      "inputs-hash": { type: "boolean", default: false },
    },
  });
  const scope: Scope = values.deep ? "deep" : "usual";
  const most = values.deep ? MAX_PIECES + 1 : MAX_PIECES;
  const one = values.text;
  const recordFile = values["record-file"];
  if (values["write-record"] && one !== undefined) {
    throw new TypeError("--write-record records a whole scope, so it takes no --text");
  }
  const workers = Number(values.workers ?? availableParallelism());
  if (!Number.isSafeInteger(workers) || workers < 1) {
    throw new TypeError(`--workers takes a whole number from 1, not ${values.workers}`);
  }
  const part = values.part === undefined ? undefined : readPart(values.part, unitCountFor(most));
  if (part && one !== undefined) {
    throw new TypeError("--part checks a part of a whole scope, so it takes no --text");
  }
  return { values, scope, most, one, recordFile, workers, part };
}

// Up to one part for each unit of work: a part beyond them would check nothing.
function readPart(given: string, units: number): ScopePart {
  const [, index, of] = /^(\d+)\/(\d+)$/.exec(given) ?? [];
  const part = { index: Number(index), of: Number(of) };
  if (!(part.of <= units) || part.index < 1 || part.index > part.of) {
    const most = units.toLocaleString("en-US");
    throw new TypeError(
      `--part takes k/n, part k of n parts with k from 1 to n and n up to ${most}, not ${given}`,
    );
  }
  return part;
}

async function main(data: MainData): Promise<void> {
  let options: ReturnType<typeof readOptions>;
  try {
    options = readOptions();
  } catch (error) {
    // A wrong flag gets one line; a crash in the proof itself keeps its stack trace.
    console.error(`prove:search-text: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }
  const { values, scope, most, one, recordFile, workers, part } = options;
  if (values["inputs-hash"]) {
    console.log(data.inputsSha256);
    return;
  }
  if (values["check-record"]) {
    if (!checkRecord(recordFile, scope, data)) process.exitCode = 1;
    return;
  }
  let progress: Progress | undefined;
  if (scope === "deep" && one === undefined) {
    const { holdHeavyRunLock, progressNote } = await import("./machine-lock");
    const note = await holdHeavyRunLock("prove:search-text --deep");
    const startedAt = Date.now();
    progress = (done, total) => note(progressNote(done, total, "units of work", startedAt));
  }
  const started = performance.now();
  const checked = await checkScope(most, one, workers, part, progress);

  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  const ofPart = part ? `, part ${part.index} of ${part.of}` : "";
  const checkedWhat =
    one === undefined
      ? `every text of up to ${most} of ${PIECES.length} pieces${ofPart}`
      : `the text ${JSON.stringify(one)}`;
  console.log(`${checked.toLocaleString("en-US")} texts checked (${checkedWhat}) in ${seconds} s`);
  if (one === undefined) console.log(`inputs: ${data.inputsSha256}`);
  let failed = false;
  let knownBreaks = 0;
  for (const [property, promise] of Object.entries(PROPERTIES)) {
    const found = breaks.get(property as Property);
    if (!found) {
      console.log(`holds   ${property}: ${promise}`);
      continue;
    }
    if (found.unknown > 0) failed = true;
    knownBreaks += found.count - found.unknown;
    const status = found.unknown > 0 ? "BROKEN" : "known ";
    const count = found.count.toLocaleString("en-US");
    const known = (found.count - found.unknown).toLocaleString("en-US");
    console.log(`${status}  ${property}: ${promise}`);
    console.log(`        ${count} breaks, ${known} of them known; the shortest:`);
    for (const { text, detail } of found.shortest) {
      console.log(`        ${JSON.stringify(text)}: ${detail}`);
    }
  }
  if (failed) process.exitCode = 1;
  if (!values["write-record"]) return;
  if (failed) {
    console.log(`Wrote no ${scope} entry to ${recordFile}: a property is broken.`);
    return;
  }
  const run: CoverageEntry = {
    date: today(),
    inputsSha256: data.inputsSha256,
    pieces: PIECES.length,
    maxPieces: most,
    texts: checked,
    properties: Object.keys(PROPERTIES).length,
    knownBreaks,
  };
  await withRecordLock(recordFile, () => recordRun(recordFile, scope, part, run));
}

function isProofData(value: unknown): value is ProofData {
  if (typeof value !== "object" || value === null || !("mode" in value)) return false;
  return (
    (value.mode === "work" && "nextUnit" in value) ||
    (value.mode === "main" && "inputsSha256" in value)
  );
}

// Nothing runs on import, nor when another tool's worker thread loads this file.
if (isProofData(workerData)) {
  if (workerData.mode === "work") parentPort!.postMessage(checkWorkQueue(workerData));
  else await main(workerData);
}
