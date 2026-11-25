import {
  readAnyLength,
  SHORTHANDS,
  type Part,
  type SearchReading,
  textAsRead,
  type Span,
  type Term,
} from "./reader";
import { canonicalValue, isDisplayOption, isSwitchOption } from "./words";

// The display options in a search text (spec #174): the search words that change how
// results are shown, not which cards match (GLOSSARY.md, "Display option"). Beside the
// reader and writer, and like them with no database, so the search screens' controls
// (M5) read and write them in the browser as the search engine reads them on the server.

export type Direction = "asc" | "desc";

export interface DisplayOptions {
  // The sort in effect (decisions 70 and 73), canonical: order:'s value, or name order
  // without one.
  order: string;
  // Its direction: direction:'s value, or the sort's own (defaultDirection).
  direction: Direction;
  // prefer:'s value (decision 69), canonical; undefined without one.
  prefer: string | undefined;
  // unique:'s value, canonical: one result per card without one.
  unique: string;
  // Whether cards no shop has are shown (decision 60): by include:unstocked, wherever
  // it sits, after an `or` too. -include:unstocked is off, and so is one inside
  // brackets with a minus sign before them.
  unstockedShown: boolean;
  // Whether extras are shown (decision 59): by include:extras, wherever it sits, or by
  // unique:art, as Scryfall's are (Nov 2, 2026, #139), even one a later unique:
  // replaces (Ronny, Nov 2: t:pest unique:art unique:prints gives 23 there). Scryfall
  // reads -include:extras as include:extras, with no warning (Oct 30, 2026).
  extrasShown: boolean;
  // The display option terms a later one of the same word replaces, in the order of the
  // text: search ignores them with a warning, where Scryfall ignores them with none
  // (Nov 2, 2026; #136, #138, #140).
  replaced: Term[];
  // The display option terms inside brackets, in the order of the text, which refuse
  // the whole search, as on Scryfall: at any depth, negated or not, whatever the value,
  // by an alias or shorthand too (`sort:`, `++`). Not one typed with another comparison
  // than :, which Scryfall doesn't read as one (Nov 2, 2026), nor cheapest:, a test of
  // the printing.
  bracketed: Term[];
}

// Each built order: value's direction without direction:, Scryfall's `auto` (research
// note §2, "order: and direction:"; #140–#146); shopprice, our own (decision 68),
// cheapest first. Each sort's SQL is in ORDERS (src/db/search/order.ts).
const DEFAULT_DIRECTIONS: Record<string, Direction> = {
  name: "asc",
  cmc: "asc",
  released: "desc",
  power: "asc",
  toughness: "asc",
  edhrec: "asc",
  // Highest rarity first.
  rarity: "desc",
  set: "asc",
  artist: "asc",
  penny: "asc",
  // Newest preview first.
  spoiled: "desc",
  color: "asc",
  // Dearest first.
  usd: "desc",
  shopprice: "asc",
};

// The direction a sort (a canonical order: value) runs in without direction:.
export function defaultDirection(order: string): Direction {
  const direction = Object.hasOwn(DEFAULT_DIRECTIONS, order)
    ? DEFAULT_DIRECTIONS[order]
    : undefined;
  if (!direction) throw new Error(`order:${order} has no direction`);
  return direction;
}

export function readDisplayOptions(text: string): DisplayOptions {
  return displayOptionsOf(readAnyLength(text));
}

// The display options in a reading, for the search engine, which has read the text
// already: its `replaced` and `bracketed` are the reading's own terms.
export function displayOptionsOf(reading: SearchReading): DisplayOptions {
  // Each word's last term, the one that counts.
  const counted = new Map<string, Term>();
  for (const term of reading.terms.filter(lastOneCounts)) counted.set(term.word, term);
  const value = (word: string) => {
    const term = counted.get(word);
    return term && canonicalValue(word, term.value);
  };
  const order = value("order") ?? "name";
  const undone = termsUnderMinus(reading.root);
  const uniqueArt = reading.terms.some(
    (term) =>
      lastOneCounts(term) &&
      term.word === "unique" &&
      canonicalValue("unique", term.value) === "art",
  );
  return {
    order,
    direction: (value("direction") as Direction | undefined) ?? defaultDirection(order),
    prefer: value("prefer"),
    unique: value("unique") ?? "cards",
    unstockedShown: includes(reading, "unstocked").some(
      (term) => term.negated === undone.has(term),
    ),
    extrasShown: includes(reading, "extras").length > 0 || uniqueArt,
    replaced: reading.terms.filter(
      (term) => lastOneCounts(term) && counted.get(term.word) !== term,
    ),
    bracketed: reading.terms.filter(
      (term) => isDisplayOption(term.word) && term.comparison === ":" && isBracketed(reading, term),
    ),
  };
}

// Whether the term is a searched display option of which the last one counts: each but
// a switch option (include:), whose switches each count, wherever they sit, with a minus
// sign or without, as on Scryfall (#136, #138, #140). An ignored one counts for nothing.
function lastOneCounts(term: Term): boolean {
  return (
    !isSwitchOption(term.word) && isDisplayOption(term.word) && term.treatment.kind === "searched"
  );
}

// The part without its display option terms, which match no printing themselves; null
// when nothing is left. Display options alone leave nothing to search, as on Scryfall,
// which answers each with "All of your terms were ignored." (Nov 2, 2026).
export function withoutDisplayOptions(part: Part | null): Part | null {
  if (!part) return null;
  if (part.type === "term") return isDisplayOption(part.word) ? null : part;
  const parts = part.parts.map(withoutDisplayOptions).filter((kept) => kept !== null);
  return parts.length > 0 ? { ...part, parts } : null;
}

// The terms inside brackets with a minus sign before them, counting an even number of
// such brackets as none: each has its own minus sign undone, or gains one. The reader
// puts the minus sign on a lone bracketed term itself (`-(x)` is `-x`), so a term reads
// the same whether or not it shares its brackets: -(include:unstocked order:cmc) is off,
// as -(include:unstocked) is.
function termsUnderMinus(root: Part | null): Set<Term> {
  const under = new Set<Term>();
  const visit = (part: Part, negated: boolean) => {
    if (part.type === "term") {
      if (negated) under.add(part);
      return;
    }
    for (const child of part.parts) visit(child, negated !== part.negated);
  };
  if (root) visit(root, false);
  return under;
}

// The search's include: terms with the value, by any of its spellings, with a minus
// sign or without.
function includes(reading: SearchReading, value: string): Term[] {
  return reading.terms.filter(
    (term) =>
      term.word === "include" &&
      term.treatment.kind === "searched" &&
      canonicalValue("include", term.value) === value,
  );
}

function isBracketed(reading: SearchReading, term: Term): boolean {
  return reading.brackets.some(
    ({ start, end }) => start <= term.span.start && term.span.end <= end,
  );
}

// Sets a display option, for M5's sort selector and "show cards no shop has" switch
// (decision 73): `word` is canonical (`order`, `include`) and `value` any listed
// spelling of one of its values. The first term for it outside brackets becomes
// `word:value`, with a colon and no minus sign, the word as the player typed it and the
// value canonical; its other terms go, negated or inside brackets too. Without such a
// term, the new one is written at the end, after closing whatever the text leaves open.
// The terms for include: are those with the value, so include:extras stays when the
// switch turns on. Everything else stays as typed, spacing too, but for a space left
// where taking a term out would join its neighbours, or where the new term would run on
// into the text after it; the search area is never written (decision 74).
export function setDisplayOption(text: string, word: string, value: string): string {
  const canonical = listedValue(word, value);
  const reading = readAnyLength(text);
  const terms = reading.terms.filter((term) => isFor(term, word, canonical));
  const first = terms.find((term) => !isBracketed(reading, term));
  const doomed = new Set(terms.filter((term) => term !== first));
  if (!first) {
    return append(readAnyLength(edit(text, deletions(reading, doomed))), `${word}:${canonical}`);
  }
  const typed = SHORTHANDS.has(first.typed) ? word : first.typed;
  const replacement = { span: first.span, text: `${typed}:${canonical}` };
  return edit(text, [replacement, ...deletions(reading, doomed)]);
}

// Clears a display option: every term for `word`, or for include: every term with
// `value` (the switch turned off), with a minus sign or without, along with the "or" or
// spaces that joined each to its neighbours, leaving a space where they would touch.
// Everything else stays as typed.
export function clearDisplayOption(text: string, word: string, value?: string): string {
  if (isSwitchOption(word) && value === undefined) {
    throw new Error(`clearing ${word}: needs the value to clear`);
  }
  const canonical = value === undefined ? undefined : listedValue(word, value);
  const reading = readAnyLength(text);
  const doomed = reading.terms.filter((term) => isFor(term, word, canonical));
  return edit(text, deletions(reading, new Set(doomed)));
}

// The value's canonical spelling. A word that's no display option, or a value it doesn't
// list, is a programming mistake.
function listedValue(word: string, value: string): string {
  if (!isDisplayOption(word)) throw new Error(`${word}: is no display option`);
  const canonical = canonicalValue(word, value);
  if (canonical === undefined) throw new Error(`${word}:${value} is no listed value`);
  return canonical;
}

// Whether the term is one for the display option: any term of the word, typed with any
// comparison; for a switch option (include:), only those with the value.
function isFor(term: Term, word: string, value: string | undefined): boolean {
  if (term.word !== word) return false;
  if (!isSwitchOption(word) || value === undefined) return true;
  return canonicalValue(word, term.value) === value;
}

// A stretch of text and what replaces it; "" deletes it.
interface Edit {
  span: Span;
  text: string;
}

function append(reading: SearchReading, termText: string): string {
  if (reading.text.trim() === "") return termText;
  const text = reading.text + reading.unclosed;
  return SPACE_AT_END.test(text) ? text + termText : `${text} ${termText}`;
}

const SPACE_AT_END = /\s$/;

// Whether a part goes entirely: a doomed term, or a group whose parts all go.
function goes(part: Part, doomed: Set<Term>): boolean {
  return part.type === "term" ? doomed.has(part) : part.parts.every((child) => goes(child, doomed));
}

// The stretches to delete: each part that goes, with what joins it to the nearest
// part that stays (before it if there is one, else after it).
function deletions(reading: SearchReading, doomed: Set<Term>): Edit[] {
  const { root } = reading;
  if (!root || doomed.size === 0) return [];
  if (goes(root, doomed)) return [{ span: { start: 0, end: reading.text.length }, text: "" }];

  const spans: Span[] = [];
  const visit = (group: Part) => {
    if (group.type === "term") return;
    const kept = group.parts.filter((part) => !goes(part, doomed));
    for (const part of group.parts) {
      if (kept.includes(part)) {
        visit(part);
        continue;
      }
      const before = kept.findLast((other) => other.span.end <= part.span.start);
      const after = kept.find((other) => other.span.start >= part.span.end);
      spans.push(
        before
          ? { start: before.span.end, end: part.span.end }
          : { start: part.span.start, end: after!.span.start },
      );
    }
  };
  visit(root);
  return spans.map((span) => ({ span, text: "" }));
}

// Applies replacements of stretches of `text`, merging deletions that overlap. A
// deletion that would bring two characters together leaves a space between them, as
// `a(order:cmc)b` would read as the one word `ab`; not beside a bracket that stays,
// which needs none. A term written over a quoted value or a pattern, which ends at its
// closing mark, is followed by a space where the text runs straight on: its plain value
// runs to the next space or bracket, and `order:usd-t:warrior` has the value
// `usd-t:warrior`. And a term written right after a letter, digit, `_` or `-` is set
// apart from it, as an is: value would run on into it: `not:x++` is not:x and ++, and
// setting unique:art there gives `not:x unique:art`, not the is: value `xunique`.
function edit(text: string, edits: Edit[]): string {
  const merged: Edit[] = [];
  for (const next of [...edits].sort((a, b) => a.span.start - b.span.start)) {
    const last = merged.at(-1);
    if (last && last.text === "" && next.text === "" && next.span.start <= last.span.end) {
      last.span = { start: last.span.start, end: Math.max(last.span.end, next.span.end) };
    } else {
      merged.push({ span: { ...next.span }, text: next.text });
    }
  }
  return merged.reduceRight((result, { span, text: replacement }) => {
    const next = result[span.end];
    const spaced =
      replacement === ""
        ? joins(result[span.start - 1], next)
        : next !== undefined && !ENDS_A_PLAIN_VALUE.test(next);
    const apart = replacement !== "" && RUNS_ON.test(textAsRead(result[span.start - 1] ?? ""));
    const written = (apart ? " " : "") + replacement + (spaced ? " " : "");
    return result.slice(0, span.start) + written + result.slice(span.end);
  }, text);
}

const ENDS_A_PLAIN_VALUE = /[\s()]/;
const RUNS_ON = /[A-Za-z0-9_-]/;

function joins(before: string | undefined, after: string | undefined): boolean {
  if (before === undefined || after === undefined || before === "(" || after === ")") {
    return false;
  }
  return !SPACE.test(before) && !SPACE.test(after);
}

const SPACE = /\s/;
