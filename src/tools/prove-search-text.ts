// Checks the search text code on every search text in a stated scope, not on chosen
// cases: the reader, the writer, and the display options module's set and clear, which
// the search screens' sort selector, in-stock switch and advanced search stand on
// (decisions 61 and 73). It runs the real code; there is no model of it.
//
//   npm run prove:search-text                       the usual four-piece scope
//   npm run prove:search-text -- --deep             one piece longer
//   npm run prove:search-text -- --text '-(-or)'    one text, every property
//   npm run prove:search-text -- --workers 4        on 4 worker threads
//   npm run prove:search-text -- --write-record     the usual scope, recorded if it holds
//   npm run prove:search-text -- --check-record     whether the usual entry is for these files
//   npm run prove:search-text -- --inputs-hash      the hash of the files the proof runs
//
// The scope: every text made by joining up to MAX_PIECES of PIECES, with nothing between
// them (a space is a piece). The properties are listed in PROPERTIES below, and in
// plain words in the prove-search-text skill (.claude/skills/prove-search-text/SKILL.md),
// with what each protects. It prints each property's count of texts that break it and
// its shortest breaking texts, and exits 1 when any property is broken by a text KNOWN
// doesn't cover.
//
// A run of the usual or the --deep scope also prints `inputs:`, a SHA-256 over every
// file the proof runs: this one, what it imports, and the .mjs that builds it. With
// --write-record, a run in which every property holds writes that hash and its counts
// as the scope's entry in the coverage record (coverage.json, beside the skill);
// --check-record runs no proof, and exits 1 when the files differ from the entry's.
// Both take --deep for the deep scope's entry, and --record-file <path> for another
// file than coverage.json. --inputs-hash prints the hash alone.

import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { parseArgs } from "node:util";
import { parentPort, Worker, workerData } from "node:worker_threads";
import {
  clearDisplayOption,
  displayOptionsOf,
  setDisplayOption,
  type DisplayOptions,
} from "@/lib/search/display-options";
import { readAnyLength, type Part, type SearchReading, type Term } from "@/lib/search/reader";
import { canonicalValue, isSwitchOption } from "@/lib/search/words";
import { writeSearch } from "@/lib/search/writer";

// What a text is built from. Each piece is here for a rule of the reader or of the
// display options module: change the list when a rule is added (the skill, "When the
// code changes").
const PIECES = [
  " ",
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
  "o:",
  "c:", // a colour word, whose value is plain text from a slash too
  "cn:8", // a number word, whose value is cut off where its number ends
  "pow=x", // a lone X, which ends a number word's value as a number does
  "pow=.", // a bare dot, read as 0, which ends a number word's value as a number does
  "pow>tou", // a stat's name, which ends a stat's value where no number comes first
  "usd>tou", // and every other number word's (#628)
  // A word that negates its own term, over an is: value, which ends at any mark but `_`
  // or a lone `-`: `not:x'a`, `not:x--` and `not:x++` read the rest as more text.
  "not:x",
  "order:cmc",
  // A value that ends at its closing quote or slash, so text can follow it with no space.
  'order:"cmc"',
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

// What the page's controls can ask for: each display option set to a listed value, and
// cleared. include: is a switch, set and cleared one value at a time.
const SETS: [word: string, value: string][] = [
  ["order", "usd"],
  ["order", "name"],
  ["direction", "desc"],
  ["unique", "art"],
  ["include", "unstocked"],
  ["include", "extras"],
];
const CLEARS: [word: string, value?: string][] = [
  ["order"],
  ["direction"],
  ["prefer"],
  ["unique"],
  ["include", "unstocked"],
  ["include", "extras"],
];

const PROPERTIES = {
  "reads-any-text":
    "the reader takes any text without an error, and each term's stretch lies inside the text, in order",
  "writes-back-the-same":
    "a search written from its parts reads back as the same parts (decision 61)",
  "set-takes-effect":
    "after a display option is set, it is the one in effect, outside brackets, with no other term for it left",
  "set-keeps-the-search":
    "setting a display option leaves every other part of the search, and every other display option, as it was read",
  "set-twice-is-once": "setting a display option that is already set changes nothing",
  "clear-removes": "after a display option is cleared, no term for it is left",
  "clear-keeps-the-search":
    "clearing a display option leaves every other part of the search, and every other display option, as it was read",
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

// Structural equality for two terms with caller-supplied negation, matching termKey.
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
function outline(part: Part | null): string {
  if (!part) return "nothing";
  if (part.type === "term") return termKey(part);
  const parts = part.parts.map(outline);
  return `${part.negated ? "not " : ""}${part.join}(${parts.join(", ")})`;
}

// Structural equality for two parts, matching outline(a) === outline(b).
function samePart(a: Part | null, b: Part | null): boolean {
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
    if (!samePart(aParts[i]!, bParts[i]!)) return false;
  }
  return true;
}

// Whether the term is one for the display option, as the module counts them: any term of
// the word, and for include: only those with the value.
function isFor(term: Term, word: string, value: string | undefined): boolean {
  if (term.word !== word) return false;
  if (!isSwitchOption(word) || value === undefined) return true;
  return canonicalValue(word, term.value) === value;
}

// The part without the display option's terms, as search would read what is left: a
// group left with one part is that part, and one left with none is nothing.
function without(part: Part | null, word: string, value: string | undefined): string {
  const keep = (kept: Part | null, flipped: boolean): string | null => {
    if (!kept) return null;
    if (kept.type === "term") {
      if (isFor(kept, word, value)) return null;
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

function hasLive(part: Part | null, word: string, value: string | undefined): boolean {
  if (!part) return false;
  if (part.type === "term") return !isFor(part, word, value);
  const parts = part.parts;
  for (let i = 0; i < parts.length; i += 1) {
    if (hasLive(parts[i]!, word, value)) return true;
  }
  return false;
}

// Set by unwrapWithout before returning, avoiding a pair allocation on the hot path.
let unwrappedNegated = false;

// Unwraps single-live-child groups, pushing negation through them, down to null, a live
// term, or a group with at least two live children.
function unwrapWithout(part: Part | null, word: string, value: string | undefined): Part | null {
  let node = part;
  let negated = false;
  while (node !== null) {
    if (node.type === "term") {
      if (isFor(node, word, value)) {
        unwrappedNegated = false;
        return null;
      }
      unwrappedNegated = node.negated !== negated;
      return node;
    }
    const parts = node.parts;
    let only: Part | null = null;
    let live = 0;
    for (let i = 0; i < parts.length; i += 1) {
      const child = parts[i]!;
      if (hasLive(child, word, value)) {
        live += 1;
        if (live === 1) only = child;
        else break;
      }
    }
    if (live === 0) {
      unwrappedNegated = false;
      return null;
    }
    negated = node.negated !== negated;
    if (live === 1) {
      node = only;
      continue;
    }
    unwrappedNegated = negated;
    return node;
  }
  unwrappedNegated = false;
  return null;
}

function sameUnwrapped(
  aNode: Part | null,
  aNeg: boolean,
  bNode: Part | null,
  bNeg: boolean,
  word: string,
  value: string | undefined,
): boolean {
  if (aNode === null || bNode === null) return aNode === bNode;
  if (aNode.type === "term") {
    return bNode.type === "term" && sameTerm(aNode, bNode, aNeg, bNeg);
  }
  if (bNode.type !== "group") return false;
  if (aNeg !== bNeg || aNode.join !== bNode.join) return false;
  const aParts = aNode.parts;
  const bParts = bNode.parts;
  let ai = 0;
  let bi = 0;
  for (;;) {
    let aChild: Part | null = null;
    while (ai < aParts.length) {
      aChild = unwrapWithout(aParts[ai]!, word, value);
      ai += 1;
      if (aChild !== null) break;
    }
    const aChildNeg = unwrappedNegated;
    let bChild: Part | null = null;
    while (bi < bParts.length) {
      bChild = unwrapWithout(bParts[bi]!, word, value);
      bi += 1;
      if (bChild !== null) break;
    }
    const bChildNeg = unwrappedNegated;
    if (aChild === null || bChild === null) return aChild === bChild;
    if (!sameUnwrapped(aChild, aChildNeg, bChild, bChildNeg, word, value)) return false;
  }
}

// Structural equality for two parts after removing a display option's terms, matching
// without(a, word, value) === without(b, word, value).
function sameWithout(
  a: Part | null,
  b: Part | null,
  word: string,
  value: string | undefined,
): boolean {
  const aNode = unwrapWithout(a, word, value);
  const aNeg = unwrappedNegated;
  const bNode = unwrapWithout(b, word, value);
  const bNeg = unwrappedNegated;
  return sameUnwrapped(aNode, aNeg, bNode, bNeg, word, value);
}

// The display options in effect that the display option set or cleared doesn't own.
function optionsBesides(
  displayOptions: DisplayOptions,
  word: string,
  value: string | undefined,
): string {
  const { replaced, bracketed, ...options } = displayOptions;
  // Without each term's own minus sign: the reader moves one from before the brackets onto
  // a term left alone in them (`-(x)` is `-x`), and what a minus sign means for a display
  // option is already in the options in effect.
  const others = (terms: Term[]) =>
    terms
      .filter((term) => !isFor(term, word, value))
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

function sameOtherTerms(a: Term[], b: Term[], word: string, value: string | undefined): boolean {
  let ai = 0;
  let bi = 0;
  for (;;) {
    while (ai < a.length && isFor(a[ai]!, word, value)) ai += 1;
    while (bi < b.length && isFor(b[bi]!, word, value)) bi += 1;
    if (ai === a.length || bi === b.length) {
      return ai === a.length && bi === b.length;
    }
    if (!sameTerm(a[ai]!, b[bi]!, false, false)) return false;
    ai += 1;
    bi += 1;
  }
}

// Structural equality matching optionsBesides(before, word, value) === optionsBesides(after, word, value).
function sameOptionsBesides(
  before: DisplayOptions,
  after: DisplayOptions,
  word: string,
  value: string | undefined,
): boolean {
  if (word !== "order" && before.order !== after.order) return false;
  if (word !== "order" && word !== "direction" && before.direction !== after.direction) {
    return false;
  }
  if (word !== "prefer" && before.prefer !== after.prefer) return false;
  if (word !== "unique" && before.unique !== after.unique) return false;
  if (value !== "unstocked" && before.unstockedShown !== after.unstockedShown) return false;
  if (word !== "unique" && value !== "extras" && before.extrasShown !== after.extrasShown) {
    return false;
  }
  return (
    sameOtherTerms(before.replaced, after.replaced, word, value) &&
    sameOtherTerms(before.bracketed, after.bracketed, word, value)
  );
}

function inEffect(options: DisplayOptions, word: string, value: string): boolean {
  if (word === "include") {
    return value === "unstocked" ? options.unstockedShown : options.extrasShown;
  }
  return options[word as "order" | "direction" | "unique"] === value;
}

function countFor(terms: Term[], word: string, value: string | undefined): number {
  let count = 0;
  for (let i = 0; i < terms.length; i += 1) {
    if (isFor(terms[i]!, word, value)) count += 1;
  }
  return count;
}

function hasFor(terms: Term[], word: string, value: string | undefined): boolean {
  for (let i = 0; i < terms.length; i += 1) {
    if (isFor(terms[i]!, word, value)) return true;
  }
  return false;
}

function describeEdit(action: "set" | "clear", word: string, value: string | undefined): string {
  return value === undefined ? `${action} ${word}:` : `${action} ${word}:${value}`;
}

function checkReader(text: string): SearchReading | null {
  let reading: SearchReading;
  try {
    reading = readAnyLength(text);
  } catch (error) {
    report("reads-any-text", text, `the reader threw: ${String(error)}`);
    return null;
  }
  let end = 0;
  for (const { span } of reading.terms) {
    if (span.start < end || span.end <= span.start || span.end > text.length) {
      report("reads-any-text", text, `a term's stretch is ${span.start} to ${span.end}`);
      return null;
    }
    end = span.end;
  }
  return reading;
}

function checkWriter(reading: SearchReading): void {
  const written = writeSearch(reading.root);
  const reread = readAnyLength(written);
  if (samePart(reading.root, reread.root)) return;
  const first = outline(reading.root);
  const again = outline(reread.root);
  if (again === first) return;
  const shown = JSON.stringify(written);
  const detail = `read as ${first}, written as ${shown}, which reads as ${again}`;
  report("writes-back-the-same", reading.text, detail);
}

// What an edit must keep: the rest of the search as read, with each term as typed, and
// the other display options in effect.
function checkKept(
  property: Property,
  before: SearchReading,
  beforeOptions: DisplayOptions,
  after: SearchReading,
  afterOptions: DisplayOptions,
  action: "set" | "clear",
  word: string,
  value: string | undefined,
): void {
  if (!sameWithout(before.root, after.root, word, value)) {
    const was = without(before.root, word, value);
    const now = without(after.root, word, value);
    if (was !== now) {
      const did = describeEdit(action, word, value);
      const gives = JSON.stringify(after.text);
      const detail = `${did} gives ${gives}: the rest of the search was ${was}, now ${now}`;
      report(property, before.text, detail);
    }
  }
  if (!sameOptionsBesides(beforeOptions, afterOptions, word, value)) {
    const was = optionsBesides(beforeOptions, word, value);
    const now = optionsBesides(afterOptions, word, value);
    if (was !== now) {
      const did = describeEdit(action, word, value);
      const gives = JSON.stringify(after.text);
      const detail = `${did} gives ${gives}: the other display options was ${was}, now ${now}`;
      report(property, before.text, detail);
    }
  }
}

function checkSet(
  before: SearchReading,
  beforeOptions: DisplayOptions,
  word: string,
  value: string,
): void {
  const { text } = before;
  const result = setDisplayOption(text, word, value);
  const changed = result !== text;
  const after = changed ? readAnyLength(result) : before;
  const afterOptions = changed ? displayOptionsOf(after) : beforeOptions;
  let problem: string | null = null;
  if (!inEffect(afterOptions, word, value)) {
    problem = "it isn't in effect";
  } else {
    const left = countFor(after.terms, word, value);
    if (left !== 1) problem = `${left} terms for it are left`;
    else if (hasFor(afterOptions.bracketed, word, value)) {
      problem = "its term is inside brackets";
    }
  }
  if (problem) {
    const did = describeEdit("set", word, value);
    const gives = JSON.stringify(result);
    report("set-takes-effect", text, `${did} gives ${gives}: ${problem}`);
  }
  if (changed) {
    checkKept(
      "set-keeps-the-search",
      before,
      beforeOptions,
      after,
      afterOptions,
      "set",
      word,
      value,
    );
  }
  const twice = setDisplayOption(result, word, value);
  if (twice !== result) {
    const did = describeEdit("set", word, value);
    const gives = JSON.stringify(result);
    const again = JSON.stringify(twice);
    report("set-twice-is-once", text, `${did} gives ${gives}, and again ${again}`);
  }
}

function checkClear(
  before: SearchReading,
  beforeOptions: DisplayOptions,
  word: string,
  value: string | undefined,
): void {
  const { text } = before;
  const result = clearDisplayOption(text, word, value);
  const changed = result !== text;
  const after = changed ? readAnyLength(result) : before;
  const left = countFor(after.terms, word, value);
  if (left > 0) {
    const did = describeEdit("clear", word, value);
    const gives = JSON.stringify(result);
    report("clear-removes", text, `${did} gives ${gives}: ${left} terms are left`);
  }
  if (changed) {
    const afterOptions = displayOptionsOf(after);
    checkKept(
      "clear-keeps-the-search",
      before,
      beforeOptions,
      after,
      afterOptions,
      "clear",
      word,
      value,
    );
  }
  const twice = clearDisplayOption(result, word, value);
  if (twice !== result) {
    const did = describeEdit("clear", word, value);
    const gives = JSON.stringify(result);
    const again = JSON.stringify(twice);
    report("clear-twice-is-once", text, `${did} gives ${gives}, and again ${again}`);
  }
}

function checkText(text: string): void {
  const reading = checkReader(text);
  if (!reading) return;
  checkWriter(reading);
  const beforeOptions = displayOptionsOf(reading);
  for (let i = 0; i < SETS.length; i += 1) {
    const [word, value] = SETS[i]!;
    checkSet(reading, beforeOptions, word, value);
  }
  for (let i = 0; i < CLEARS.length; i += 1) {
    const [word, value] = CLEARS[i]!;
    checkClear(reading, beforeOptions, word, value);
  }
}

interface WorkQueue {
  most: number;
  nextUnit: SharedArrayBuffer;
  unitCount: number;
}

// What src/tools/prove-search-text.mjs gives the proof it starts, and what the proof
// gives each worker thread it starts.
type ProofData =
  | { mode: "main"; inputsSha256: string; inputFiles: string[] }
  | ({ mode: "work" } & WorkQueue);
type MainData = Extract<ProofData, { mode: "main" }>;

function unitCountFor(most: number): number {
  return most >= 2 ? 1 + PIECES.length * PIECES.length : 1;
}

// Checks prefix and every extension of 1..remaining pieces, reusing each prefix string
// instead of rebuilding it from an index.
function checkExtensions(prefix: string, remaining: number): number {
  checkText(prefix);
  if (remaining === 0) return 1;
  const count = PIECES.length;
  if (remaining === 1) {
    for (let i = 0; i < count; i += 1) {
      checkText(prefix + PIECES[i]!);
    }
    return 1 + count;
  }
  if (remaining === 2) {
    for (let i = 0; i < count; i += 1) {
      const p1 = prefix + PIECES[i]!;
      checkText(p1);
      for (let j = 0; j < count; j += 1) {
        checkText(p1 + PIECES[j]!);
      }
    }
    return 1 + count + count * count;
  }
  if (remaining === 3) {
    for (let i = 0; i < count; i += 1) {
      const p1 = prefix + PIECES[i]!;
      checkText(p1);
      for (let j = 0; j < count; j += 1) {
        const p2 = p1 + PIECES[j]!;
        checkText(p2);
        for (let k = 0; k < count; k += 1) {
          checkText(p2 + PIECES[k]!);
        }
      }
    }
    return 1 + count + count * count + count * count * count;
  }
  let checked = 1;
  for (let i = 0; i < count; i += 1) {
    checked += checkExtensions(prefix + PIECES[i]!, remaining - 1);
  }
  return checked;
}

// Unit 0 checks "" and every 1-piece text (or only "" when most < 1). Each unit
// 1..(PIECES.length^2) owns one 2-piece prefix and every extension up to most pieces.
// Two-piece prefixes run backward from the end of PIECES so the display-option prefixes
// (which take the longest) are claimed first and workers finish together.
function checkUnit(unit: number, most: number): number {
  if (unit === 0) {
    checkText("");
    if (most < 1) return 1;
    const count = PIECES.length;
    for (let i = 0; i < count; i += 1) {
      checkText(PIECES[i]!);
    }
    return 1 + count;
  }
  const count = PIECES.length;
  const pair = count * count - unit;
  const a = Math.floor(pair / count);
  const b = pair % count;
  return checkExtensions(PIECES[a]! + PIECES[b]!, most - 2);
}

function checkWorkQueue({ most, nextUnit, unitCount }: WorkQueue) {
  const cursor = new Int32Array(nextUnit);
  let checked = 0;
  for (;;) {
    const unit = Atomics.add(cursor, 0, 1);
    if (unit >= unitCount) break;
    checked += checkUnit(unit, most);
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

async function checkScope(most: number, one: string | undefined, workers: number) {
  if (one !== undefined) {
    checkText(one);
    return 1;
  }
  const unitCount = unitCountFor(most);
  const threads = Math.min(workers, unitCount);
  if (threads === 1) {
    let checked = 0;
    for (let unit = 0; unit < unitCount; unit += 1) {
      checked += checkUnit(unit, most);
    }
    return checked;
  }

  const nextUnit = new SharedArrayBuffer(4);
  Atomics.store(new Int32Array(nextUnit), 0, 0);
  const work: WorkQueue = { most, nextUnit, unitCount };
  const summaries = await Promise.all(Array.from({ length: threads }, () => checkInWorker(work)));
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

type CoverageRecord = Partial<Record<Scope, CoverageEntry>>;

const RECORD_FILE = ".claude/skills/prove-search-text/coverage.json";

// The record in the file, with no entry when there is no file.
function readRecord(file: string): CoverageRecord {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as CoverageRecord;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

function writeRecord(file: string, scope: Scope, entry: CoverageEntry): void {
  const { usual, deep } = readRecord(file);
  const record: CoverageRecord = { usual, deep, [scope]: entry };
  writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
}

function checkRecord(file: string, scope: Scope, { inputsSha256, inputFiles }: MainData) {
  const entry = readRecord(file)[scope];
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
  return false;
}

// Today in the machine's time zone.
function today(): string {
  const now = new Date();
  const pad = (number: number) => String(number).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

async function main(data: MainData): Promise<void> {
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
  const workers = Number(values.workers ?? Math.ceil((availableParallelism() * 2) / 3));
  if (!Number.isSafeInteger(workers) || workers < 1) {
    throw new TypeError(`--workers takes a whole number from 1, not ${values.workers}`);
  }
  if (values["inputs-hash"]) {
    console.log(data.inputsSha256);
    return;
  }
  if (values["check-record"]) {
    if (!checkRecord(recordFile, scope, data)) process.exitCode = 1;
    return;
  }
  const started = performance.now();
  const checked = await checkScope(most, one, workers);

  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  const checkedWhat =
    one === undefined
      ? `every text of up to ${most} of ${PIECES.length} pieces`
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
  writeRecord(recordFile, scope, {
    date: today(),
    inputsSha256: data.inputsSha256,
    pieces: PIECES.length,
    maxPieces: most,
    texts: checked,
    properties: Object.keys(PROPERTIES).length,
    knownBreaks,
  });
  console.log(`Wrote the ${scope} entry to ${recordFile}.`);
}

const data = workerData as ProofData;
if (data.mode === "work") parentPort!.postMessage(checkWorkQueue(data));
else await main(data);
