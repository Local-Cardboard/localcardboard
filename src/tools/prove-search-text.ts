// Checks the search text code on every search text in a stated scope, not on chosen
// cases: the reader, the writer, and the display options module's set and clear, which
// the search screens' sort selector, in-stock switch and advanced search stand on
// (decisions 61 and 73). It runs the real code; there is no model of it.
//
//   npm run prove:search-text                       the usual scope, under a minute
//   npm run prove:search-text -- --deep             one piece longer, about fifteen minutes
//   npm run prove:search-text -- --text '-(-or)'    one text, every property
//
// The scope: every text made by joining up to MAX_PIECES of PIECES, with nothing between
// them (a space is a piece). The properties are listed in PROPERTIES below, and in
// plain words in the prove-search-text skill (.claude/skills/prove-search-text/SKILL.md),
// with what each protects. It prints each property's count of texts that break it and
// its shortest breaking texts, and exits 1 when any property is broken by a text KNOWN
// doesn't cover.

import { parseArgs } from "node:util";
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
  '"',
  "!",
  "/", // with o: before it, the start or end of a pattern
  "o:",
  "cn:8", // a number word, whose value is cut off where its number ends
  "not:x", // a word that negates its own term
  "order:cmc",
  "sort=usd", // order: by its alias, with another comparison
  "include:unstocked",
  "include:extras",
  "++", // unique:prints, by its shorthand
  // A display option alone in brackets: with no space on either side, taking it out
  // joins its neighbours (the known break GLUED, below), which separate pieces reach
  // only with --deep.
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

// Nov 18, 2026: a term whose minus sign a minus sign before its brackets undoes is
// written bare, and read back as something else: `-(-or)` as `or`, a connector;
// `-(--a)` as `-a`, the opposite; `-(-cn:8a)` as `cn:8a`, which is `cn:8 a`.
const UNDONE_MINUS = /-\([\s(]*-(or|and|-|cn:8[^\s()])/;
// Nov 18, 2026: a bracketed part that goes entirely (every term in it is the display
// option's) with no space on either side is cut out brackets and all, joining its
// neighbours: clearing order: in `a(order:cmc)b` gives `ab`. What the joined text
// reads as differs case by case, so it shows under every set and clear property. The
// pattern is any bracket touching a neighbour outside it, so until the code is fixed
// such texts are in effect unchecked for set and clear.
const GLUED = /[^\s(]\(|\)[^\s)]/;
const KNOWN: Partial<Record<Property, RegExp>> = {
  "writes-back-the-same": UNDONE_MINUS,
  "set-takes-effect": GLUED,
  "set-keeps-the-search": GLUED,
  "set-twice-is-once": GLUED,
  "clear-removes": GLUED,
  "clear-keeps-the-search": GLUED,
  "clear-twice-is-once": GLUED,
};

interface Break {
  text: string;
  detail: string;
}

const breaks = new Map<Property, { count: number; unknown: number; shortest: Break[] }>();

function report(property: Property, text: string, detail: string): void {
  const found = breaks.get(property) ?? { count: 0, unknown: 0, shortest: [] };
  breaks.set(property, found);
  found.count += 1;
  const known = KNOWN[property]?.test(text) ?? false;
  if (!known) found.unknown += 1;
  // Texts come shortest first, so the first few are the shortest. A break that isn't
  // known is the news, so those are shown ahead of the known ones.
  if (!known && found.unknown <= 5) found.shortest.splice(found.unknown - 1, 0, { text, detail });
  else if (found.shortest.length < 5) found.shortest.push({ text, detail });
  found.shortest.length = Math.min(found.shortest.length, 5);
}

// A term without its stretch of text: what it means, and how it was typed.
function termKey(term: Term): string {
  const { word, typed, comparison, value, form, exact, negated } = term;
  const head = exact ? "!" : typed === "" ? "" : typed + comparison;
  const written = form === "quoted" ? `"${value}"` : form === "regex" ? `/${value}/` : value;
  return `${negated ? "not " : ""}[${word}] ${head}${written}`;
}

// A part without its stretches of text, exactly as read.
function outline(part: Part | null): string {
  if (!part) return "nothing";
  if (part.type === "term") return termKey(part);
  const parts = part.parts.map(outline);
  return `${part.negated ? "not " : ""}${part.join}(${parts.join(", ")})`;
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
    const live = kept.parts.filter((child) => keep(child, false) !== null);
    if (live.length === 0) return null;
    if (live.length === 1) return keep(live[0]!, negated);
    const parts = live.map((child) => keep(child, false));
    return `${negated ? "not " : ""}${kept.join}(${parts.join(", ")})`;
  };
  return keep(part, false) ?? "nothing";
}

// The display options in effect that the option set or cleared doesn't own.
function optionsBesides(reading: SearchReading, word: string, value: string | undefined): string {
  const all = displayOptionsOf(reading);
  const options: Partial<DisplayOptions> = { ...all };
  const others = (terms: Term[]) => terms.filter((term) => !isFor(term, word, value)).map(termKey);
  const replaced = others(all.replaced);
  const bracketed = others(all.bracketed);
  delete options.replaced;
  delete options.bracketed;
  if (word === "order") delete options.order;
  // Without a direction: term, the direction is the sort's own.
  if (word === "order" || word === "direction") delete options.direction;
  if (word === "prefer") delete options.prefer;
  if (word === "unique") delete options.unique;
  // unique:art shows extras, as include:extras does.
  if (word === "unique" || value === "extras") delete options.extrasShown;
  if (value === "unstocked") delete options.unstockedShown;
  return JSON.stringify({ ...options, replaced, bracketed });
}

function inEffect(options: DisplayOptions, word: string, value: string): boolean {
  if (word === "include") {
    return value === "unstocked" ? options.unstockedShown : options.extrasShown;
  }
  return options[word as "order" | "direction" | "unique"] === value;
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
  const first = outline(reading.root);
  const written = writeSearch(reading.root);
  const again = outline(readAnyLength(written).root);
  if (again === first) return;
  const detail = `read as ${first}, written as ${JSON.stringify(written)}, which reads as ${again}`;
  report("writes-back-the-same", reading.text, detail);
}

// What an edit must keep: the rest of the search as read, with each term as typed, and
// the other display options in effect.
function kept(reading: SearchReading, word: string, value: string | undefined): string[] {
  return [without(reading.root, word, value), optionsBesides(reading, word, value)];
}

const KEPT_NAMES = ["the rest of the search", "the other display options"];

function checkKept(
  property: Property,
  before: SearchReading,
  after: SearchReading,
  did: string,
  [word, value]: [string, string | undefined],
): void {
  const was = kept(before, word, value);
  const now = kept(after, word, value);
  was.forEach((one, index) => {
    if (one === now[index]) return;
    const gives = JSON.stringify(after.text);
    const detail = `${did} gives ${gives}: ${KEPT_NAMES[index]} was ${one}, now ${now[index]}`;
    report(property, before.text, detail);
  });
}

function checkSet(before: SearchReading, word: string, value: string): void {
  const { text } = before;
  const did = `set ${word}:${value}`;
  const result = setDisplayOption(text, word, value);
  const gives = JSON.stringify(result);
  const after = readAnyLength(result);
  const options = displayOptionsOf(after);
  const sameWord = (term: Term) => isFor(term, word, value);
  const left = after.terms.filter(sameWord).length;
  let problem: string | null = null;
  if (!inEffect(options, word, value)) problem = "it isn't in effect";
  else if (left !== 1) problem = `${left} terms for it are left`;
  else if (options.bracketed.some(sameWord)) problem = "its term is inside brackets";
  if (problem) report("set-takes-effect", text, `${did} gives ${gives}: ${problem}`);
  checkKept("set-keeps-the-search", before, after, did, [word, value]);
  const twice = setDisplayOption(result, word, value);
  if (twice !== result) {
    report("set-twice-is-once", text, `${did} gives ${gives}, and again ${JSON.stringify(twice)}`);
  }
}

function checkClear(before: SearchReading, word: string, value: string | undefined): void {
  const { text } = before;
  const did = value === undefined ? `clear ${word}:` : `clear ${word}:${value}`;
  const result = clearDisplayOption(text, word, value);
  const gives = JSON.stringify(result);
  const after = readAnyLength(result);
  const left = after.terms.filter((term) => isFor(term, word, value)).length;
  if (left > 0) report("clear-removes", text, `${did} gives ${gives}: ${left} terms are left`);
  checkKept("clear-keeps-the-search", before, after, did, [word, value]);
  const twice = clearDisplayOption(result, word, value);
  if (twice !== result) {
    const again = JSON.stringify(twice);
    report("clear-twice-is-once", text, `${did} gives ${gives}, and again ${again}`);
  }
}

function checkText(text: string): void {
  const reading = checkReader(text);
  if (!reading) return;
  checkWriter(reading);
  for (const [word, value] of SETS) checkSet(reading, word, value);
  for (const [word, value] of CLEARS) checkClear(reading, word, value);
}

// Every text of up to `most` pieces, shortest first.
function* texts(most: number): Generator<string> {
  yield "";
  let last = [""];
  for (let pieces = 1; pieces <= most; pieces += 1) {
    const next: string[] = [];
    for (const text of last) {
      for (const piece of PIECES) {
        const longer = text + piece;
        yield longer;
        if (pieces < most) next.push(longer);
      }
    }
    last = next;
  }
}

// A text may start with a minus sign, which parseArgs would take for an option.
const args = process.argv.slice(2).map((arg) => (/^-[^-]/.test(arg) ? ` ${arg}` : arg));
const { values } = parseArgs({
  args,
  options: { deep: { type: "boolean", default: false }, text: { type: "string" } },
});
const most = values.deep ? MAX_PIECES + 1 : MAX_PIECES;
const one = values.text?.replace(/^ (?=-)/, "");
const started = performance.now();
let checked = 0;
for (const text of one === undefined ? texts(most) : [one]) {
  checkText(text);
  checked += 1;
}

const seconds = ((performance.now() - started) / 1000).toFixed(1);
const scope =
  one === undefined
    ? `every text of up to ${most} of ${PIECES.length} pieces`
    : `the text ${JSON.stringify(one)}`;
console.log(`${checked.toLocaleString("en-US")} texts checked (${scope}) in ${seconds} s`);
let failed = false;
for (const [property, promise] of Object.entries(PROPERTIES)) {
  const found = breaks.get(property as Property);
  if (!found) {
    console.log(`holds   ${property}: ${promise}`);
    continue;
  }
  if (found.unknown > 0) failed = true;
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
