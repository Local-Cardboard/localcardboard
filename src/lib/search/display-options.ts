import {
  readAnyLength,
  readSyntax,
  SHORTHANDS,
  SPACE,
  unclosedOf,
  type Part,
  type SearchReading,
  type Span,
  type SyntaxPart,
  type SyntaxReading,
  type SyntaxTerm,
  type Term,
} from "./reader";
import { codeAt, endsWithOf, indexIn, sliceOf, startsWithOf } from "./string-methods";
import { canonicalValue, isDisplayOption, isSwitchOption, searchWords } from "./words";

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
  replaced: readonly Term[];
  // The display option terms inside brackets, in the order of the text, which refuse
  // the whole search, as on Scryfall: at any depth, negated or not, whatever the value,
  // by an alias or shorthand too (`sort:`, `++`). Not one typed with another comparison
  // than :, which Scryfall doesn't read as one (Nov 2, 2026), nor cheapest:, a test of
  // the printing.
  bracketed: readonly Term[];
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

function spellingPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll("-", "[-\\u2011]");
}

// Finds a text that may hold one of the spellings, as a word or a value, in any case.
// Using `iu` uniformly keeps word and value prefilters consistent without coupling to
// ASCII-only word scanning; values require `u` because canonicalValue lower-cases U+212A
// (Kelvin sign) to `k`.
function mentionOf(spellings: string[]): RegExp {
  return new RegExp(spellings.map(spellingPattern).join("|"), "iu");
}

function shorthandsOf(word: string, value?: string): string[] {
  const out: string[] = [];
  for (const [typed, term] of SHORTHANDS) {
    if (term.word === word && (value === undefined || term.value === value)) out.push(typed);
  }
  return out;
}

const SIMPLE_WORD = /^[A-Za-z_](?:[A-Za-z_]|-(?!-))*$/;
const SIMPLE_VALUE = /^[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*$/;

interface FastValue {
  canonical: string;
  plainTerm: string | undefined;
  plainTermLen: number;
  plainTermLastCode: number;
  switchMention: RegExp | undefined;
}

interface DisplayOptionInfo {
  switches: boolean;
  mention: RegExp | undefined;
  // The length of the shortest spelling `mention` finds; 0 without one.
  minMentionLen: number;
  fastValues: Map<string, FastValue>;
}

const DISPLAY_OPTION_INFO = new Map<string, DisplayOptionInfo>();
let minDisplayOptionLength = Infinity;
for (const [word, spec] of Object.entries(searchWords)) {
  if (spec.kind !== "display-option") continue;
  if (word.length < minDisplayOptionLength) minDisplayOptionLength = word.length;
  let mention: RegExp | undefined;
  let minMentionLen = 0;
  let canBePlain = false;
  if (!spec.dropsFromName) {
    const spellings = [word, ...(spec.aliases ?? []), ...shorthandsOf(word)];
    mention = mentionOf(spellings);
    minMentionLen = Math.min(...spellings.map((spelling) => spelling.length));
    canBePlain = !spec.comparesNumbers && SIMPLE_WORD.test(word);
  }
  const fastValues = new Map<string, FastValue>();
  if (spec.values) {
    const buildSwitchMention = spec.switches === true && !spec.dropsFromValue;
    for (const [canonical, valueSpec] of Object.entries(spec.values)) {
      const spellings = [canonical, ...(valueSpec.aliases ?? [])];
      const plainTerm =
        canBePlain && SIMPLE_VALUE.test(canonical) ? `${word}:${canonical}` : undefined;
      const plainTermLen = plainTerm ? plainTerm.length : 0;
      const plainTermLastCode = plainTerm ? plainTerm.charCodeAt(plainTerm.length - 1) : -1;
      const switchMention = buildSwitchMention
        ? mentionOf([...spellings, ...shorthandsOf(word, canonical)])
        : undefined;
      const entry: FastValue = {
        canonical,
        plainTerm,
        plainTermLen,
        plainTermLastCode,
        switchMention,
      };
      for (const spelling of spellings) fastValues.set(spelling, entry);
    }
  }
  DISPLAY_OPTION_INFO.set(word, {
    switches: spec.switches === true,
    mention,
    minMentionLen,
    fastValues,
  });
}

const ORDER_INFO = DISPLAY_OPTION_INFO.get("order")!;
const DIRECTION_INFO = DISPLAY_OPTION_INFO.get("direction")!;
const PREFER_INFO = DISPLAY_OPTION_INFO.get("prefer")!;
const UNIQUE_INFO = DISPLAY_OPTION_INFO.get("unique")!;
const INCLUDE_INFO = DISPLAY_OPTION_INFO.get("include")!;
const DISPLAY_INFO = DISPLAY_OPTION_INFO.get("display")!;

function displayOptionInfo(word: string): DisplayOptionInfo | undefined {
  switch (word) {
    case "order":
      return ORDER_INFO;
    case "direction":
      return DIRECTION_INFO;
    case "prefer":
      return PREFER_INFO;
    case "unique":
      return UNIQUE_INFO;
    case "include":
      return INCLUDE_INFO;
    case "display":
      return DISPLAY_INFO;
    default:
      return DISPLAY_OPTION_INFO.get(word);
  }
}

const ORDER_VALUES = ORDER_INFO.fastValues;
const DIRECTION_VALUES = DIRECTION_INFO.fastValues;
const PREFER_VALUES = PREFER_INFO.fastValues;
const UNIQUE_VALUES = UNIQUE_INFO.fastValues;

function mightMentionInfo(
  text: string,
  info: DisplayOptionInfo,
  switchMention: RegExp | undefined,
): boolean {
  if (info.mention && !info.mention.test(text)) return false;
  if (switchMention && !switchMention.test(text)) return false;
  return true;
}

// mightMentionInfo for the text from `start` up to `end`, without slicing a stretch too
// short to hold any of the option's spellings.
function mightMentionBetween(
  text: string,
  start: number,
  end: number,
  info: DisplayOptionInfo,
  switchMention: RegExp | undefined,
): boolean {
  if (end - start < info.minMentionLen) return false;
  return mightMentionInfo(sliceOf(text, start, end), info, switchMention);
}

// The `replaced` and `bracketed` of nearly every search, shared, and frozen so that a
// caller adding to it throws instead of changing every search's options.
const NO_TERMS: readonly Term[] = [];
Object.freeze(NO_TERMS);

// The display options in a reading, for the search engine, which has read the text
// already: its `replaced` and `bracketed` are the reading's own terms.
export function displayOptionsOf(reading: SearchReading): DisplayOptions {
  // Each word's last term, the one that counts.
  let orderTerm: Term | undefined;
  let directionTerm: Term | undefined;
  let preferTerm: Term | undefined;
  let uniqueTerm: Term | undefined;
  let extraCounted: Map<string, Term> | undefined;
  let hasReplaced = false;
  let uniqueArt = false;
  let extrasShown = false;
  let unstocked: Term[] | undefined;
  let bracketed: Term[] | undefined;
  const hasBrackets = reading.brackets.length > 0;
  const { terms } = reading;

  for (let i = 0; i < terms.length; i += 1) {
    const term = terms[i]!;
    if (term.word.length < minDisplayOptionLength) continue;
    const info = displayOptionInfo(term.word);
    if (!info) continue;
    if (hasBrackets && term.comparison === ":" && isBracketed(reading, term)) {
      (bracketed ??= []).push(term);
    }
    if (term.treatment.kind !== "searched") continue;
    if (info.switches) {
      if (term.word === "include") {
        const includeValue =
          info.fastValues.get(term.value)?.canonical ?? canonicalValue("include", term.value);
        if (includeValue === "unstocked") {
          unstocked ??= [];
          unstocked.push(term);
        } else if (includeValue === "extras") {
          extrasShown = true;
        }
      }
      continue;
    }
    switch (term.word) {
      case "order":
        if (orderTerm !== undefined) hasReplaced = true;
        orderTerm = term;
        break;
      case "direction":
        if (directionTerm !== undefined) hasReplaced = true;
        directionTerm = term;
        break;
      case "prefer":
        if (preferTerm !== undefined) hasReplaced = true;
        preferTerm = term;
        break;
      case "unique":
        if (uniqueTerm !== undefined) hasReplaced = true;
        uniqueTerm = term;
        if (
          !uniqueArt &&
          (info.fastValues.get(term.value)?.canonical ?? canonicalValue("unique", term.value)) ===
            "art"
        ) {
          uniqueArt = true;
        }
        break;
      default:
        extraCounted ??= new Map();
        if (extraCounted.has(term.word)) hasReplaced = true;
        extraCounted.set(term.word, term);
        break;
    }
  }

  const order =
    (orderTerm &&
      (ORDER_VALUES.get(orderTerm.value)?.canonical ?? canonicalValue("order", orderTerm.value))) ??
    "name";
  const direction =
    (directionTerm &&
      ((DIRECTION_VALUES.get(directionTerm.value)?.canonical ??
        canonicalValue("direction", directionTerm.value)) as Direction | undefined)) ??
    (order === "name" ? "asc" : defaultDirection(order));
  const prefer = preferTerm
    ? (PREFER_VALUES.get(preferTerm.value)?.canonical ?? canonicalValue("prefer", preferTerm.value))
    : undefined;
  const unique =
    (uniqueTerm &&
      (UNIQUE_VALUES.get(uniqueTerm.value)?.canonical ??
        canonicalValue("unique", uniqueTerm.value))) ??
    "cards";

  let unstockedShown = false;
  if (unstocked) {
    // A group takes a minus sign only with its brackets (the reader's unary), so without
    // brackets no term is under one.
    const undone = hasBrackets ? termsUnderMinus(reading.root) : undefined;
    for (let i = 0; i < unstocked.length; i += 1) {
      const term = unstocked[i]!;
      if (term.negated === (undone !== undefined && undone.has(term))) {
        unstockedShown = true;
        break;
      }
    }
  }
  let replaced: Term[] | undefined;
  if (hasReplaced) {
    replaced = [];
    for (let i = 0; i < terms.length; i += 1) {
      const term = terms[i]!;
      if (!lastOneCounts(term)) continue;
      let counted: Term | undefined;
      switch (term.word) {
        case "order":
          counted = orderTerm;
          break;
        case "direction":
          counted = directionTerm;
          break;
        case "prefer":
          counted = preferTerm;
          break;
        case "unique":
          counted = uniqueTerm;
          break;
        default:
          counted = extraCounted?.get(term.word);
          break;
      }
      if (counted !== term) replaced.push(term);
    }
  }

  return {
    order,
    direction,
    prefer,
    unique,
    unstockedShown,
    extrasShown: extrasShown || uniqueArt,
    replaced: replaced ?? NO_TERMS,
    bracketed: bracketed ?? NO_TERMS,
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

function isBracketed(
  reading: Pick<SyntaxReading, "brackets">,
  term: Pick<SyntaxTerm, "span">,
): boolean {
  for (const { start, end } of reading.brackets) {
    if (start <= term.span.start && term.span.end <= end) return true;
  }
  return false;
}

function alreadyAtEnd(
  text: string,
  info: DisplayOptionInfo,
  switchMention: RegExp | undefined,
  plainTerm: string,
): boolean {
  const len = text.length;
  const termLen = plainTerm.length;
  if (len < termLen) return false;
  if (len === termLen) return text === plainTerm;
  const before = len - termLen - 1;
  if (!isSpaceAt(text, before)) return false;
  if (!endsWithOf(text, plainTerm)) return false;
  if (unclosedOf(text, before) !== "") return false;
  return !mightMentionBetween(text, 0, before, info, switchMention);
}

// alreadyAtEnd for a plain term before the end: at the start or after a space, with a
// space after it, outside brackets, quotes and patterns, and no other mention of the
// option on either side. unclosedOf reads only the text before the term, so it misses a
// quote or pattern that opens there and closes after it (mayOpenQuoteOrPattern); at the
// end nothing comes after the term to close one.
function alreadyBeforeEnd(
  text: string,
  info: DisplayOptionInfo,
  switchMention: RegExp | undefined,
  plainTerm: string,
): boolean {
  const start = indexIn(text, plainTerm);
  if (start === -1) return false;
  const end = start + plainTerm.length;
  if (end >= text.length || !isSpaceAt(text, end)) return false;
  if (start > 0) {
    const before = start - 1;
    if (!isSpaceAt(text, before)) return false;
    if (mightMentionBetween(text, 0, before, info, switchMention)) return false;
    if (mayOpenQuoteOrPattern(text, before) || unclosedOf(text, before) !== "") return false;
  }
  return !mightMentionBetween(text, end + 1, text.length, info, switchMention);
}

// Whether the text before `end` holds a mark that may open a quoted value or a pattern
// that only a mark after `end` closes: a `'`, a `/`, or any mark from U+2018 up, as
// unclosedOf counts them. A `"` closes at the next of its kind or runs to the end, so one
// left open shows in unclosedOf.
function mayOpenQuoteOrPattern(text: string, end: number): boolean {
  for (let i = 0; i < end; i += 1) {
    const code = codeAt(text, i);
    if (code === 39 || code === 47 || code >= 8216) return true;
  }
  return false;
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
  const info = displayOptionInfo(word);
  if (!info) throw new Error(`${word}: is no display option`);
  let entry = info.fastValues.get(value);
  if (entry === undefined) {
    const resolved = canonicalValue(word, value);
    if (resolved === undefined) throw new Error(`${word}:${value} is no listed value`);
    entry = info.fastValues.get(resolved)!;
  }
  const { canonical, plainTerm, switchMention } = entry;
  if (
    plainTerm !== undefined &&
    text.length >= entry.plainTermLen &&
    text.charCodeAt(text.length - 1) === entry.plainTermLastCode &&
    alreadyAtEnd(text, info, switchMention, plainTerm)
  ) {
    return text;
  }
  const termText = plainTerm ?? `${word}:${canonical}`;
  if (!mightMentionInfo(text, info, switchMention)) {
    return text.length === 0 ? termText : appendText(text, unclosedOf(text), termText);
  }
  if (plainTerm !== undefined && alreadyBeforeEnd(text, info, switchMention, plainTerm)) {
    return text;
  }
  const reading = syntaxOf(text);
  let first: SyntaxTerm | undefined;
  let doomed: Set<SyntaxTerm> | undefined;
  for (let i = 0; i < reading.terms.length; i += 1) {
    const term = reading.terms[i]!;
    if (!isFor(term, word, info, canonical)) continue;
    if (first === undefined && !isBracketed(reading, term)) {
      first = term;
    } else {
      doomed ??= new Set();
      doomed.add(term);
    }
  }
  if (!first) {
    if (!doomed) return appendText(text, reading.unclosed, termText);
    const edited = edit(text, deletions(reading, doomed));
    return appendText(edited, unclosedOf(edited), termText);
  }
  const typed = SHORTHANDS.has(first.typed) ? word : first.typed;
  const replacementText = typed === word ? termText : `${typed}:${canonical}`;
  if (!doomed) return replaceOne(text, first.span, replacementText);
  const replacement = { span: first.span, text: replacementText };
  return edit(text, [replacement, ...deletions(reading, doomed)]);
}

// Clears a display option: every term for `word`, or for include: every term with
// `value` (the switch turned off), with a minus sign or without, along with the "or" or
// spaces that joined each to its neighbours, leaving a space where they would touch.
// Everything else stays as typed.
export function clearDisplayOption(text: string, word: string, value?: string): string {
  const info = displayOptionInfo(word);
  if (info?.switches && value === undefined) {
    throw new Error(`clearing ${word}: needs the value to clear`);
  }
  let canonical: string | undefined;
  let switchMention: RegExp | undefined;
  if (value !== undefined) {
    if (!info) throw new Error(`${word}: is no display option`);
    let entry = info.fastValues.get(value);
    if (entry === undefined) {
      const resolved = canonicalValue(word, value);
      if (resolved === undefined) throw new Error(`${word}:${value} is no listed value`);
      entry = info.fastValues.get(resolved)!;
    }
    canonical = entry.canonical;
    switchMention = entry.switchMention;
  }
  if (info && !mightMentionInfo(text, info, switchMention)) return text;
  const reading = syntaxOf(text);
  let doomed: Set<SyntaxTerm> | undefined;
  for (let i = 0; i < reading.terms.length; i += 1) {
    const term = reading.terms[i]!;
    if (!isFor(term, word, info, canonical)) continue;
    doomed ??= new Set();
    doomed.add(term);
  }
  if (!doomed) return text;
  return edit(text, deletions(reading, doomed));
}

// readSyntax(text), keeping the last two readings, by the text read. The prover sets and
// clears each display option on one search text in turn, and again on the text each gives
// back, so a text found in the older place moves to the last: the search text stays kept
// between them. Nothing here changes a reading.
function syntaxOf(text: string): SyntaxReading {
  if (text === lastSyntaxText) return lastSyntaxReading;
  const reading = text === olderSyntaxText ? olderSyntaxReading : readSyntax(text);
  olderSyntaxText = lastSyntaxText;
  olderSyntaxReading = lastSyntaxReading;
  lastSyntaxText = text;
  lastSyntaxReading = reading;
  return reading;
}

// Both places start with the empty text's reading.
let lastSyntaxText = "";
let lastSyntaxReading = readSyntax("");
let olderSyntaxText = "";
let olderSyntaxReading = lastSyntaxReading;

// Whether the term is one for the display option: any term of the word, typed with any
// comparison; for a switch option (include:), only those with the value.
function isFor(
  term: SyntaxTerm,
  word: string,
  info: DisplayOptionInfo | undefined,
  value: string | undefined,
): boolean {
  if (term.word !== word) return false;
  if (!info?.switches || value === undefined) return true;
  return (info.fastValues.get(term.value)?.canonical ?? canonicalValue(word, term.value)) === value;
}

// A stretch of text and what replaces it; "" deletes it.
interface Edit {
  span: Span;
  text: string;
}

function appendText(text: string, unclosed: string, termText: string): string {
  if (isBlank(text)) return termText;
  if (unclosed !== "") return `${text}${unclosed} ${termText}`;
  return isSpaceAt(text, text.length - 1) ? text + termText : `${text} ${termText}`;
}

function replaceOne(text: string, span: Span, replacement: string): string {
  const spaced = span.end < text.length && !endsPlainValueAt(text, span.end);
  const apart = span.start > 0 && runsOnCode(codeAt(text, span.start - 1));
  if (
    !apart &&
    !spaced &&
    span.end - span.start === replacement.length &&
    startsWithOf(text, replacement, span.start)
  ) {
    return text;
  }
  const written = (apart ? " " : "") + replacement + (spaced ? " " : "");
  return sliceOf(text, 0, span.start) + written + sliceOf(text, span.end);
}

// Whether a part goes entirely: a doomed term, or a group whose parts all go.
function goes(part: SyntaxPart, doomed: Set<SyntaxTerm>): boolean {
  return part.type === "term" ? doomed.has(part) : part.parts.every((child) => goes(child, doomed));
}

// The stretches to delete: each part that goes, with what joins it to the nearest
// part that stays (before it if there is one, else after it).
function deletions(reading: SyntaxReading, doomed: Set<SyntaxTerm>): Edit[] {
  const { root } = reading;
  if (!root || doomed.size === 0) return [];
  if (goes(root, doomed)) return [{ span: { start: 0, end: reading.text.length }, text: "" }];

  const spans: Span[] = [];
  const visit = (group: SyntaxPart) => {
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
// `t:a(order:cmc)b` would read as `t:ab`; not beside a bracket that stays, which needs
// none, unless it is the end of a name word that runs on through it (`!( (order:cmc)b`). A term written over a quoted value or a pattern, which ends at its
// closing mark, is followed by a space where the text runs straight on: its plain value
// runs to the next space or bracket, and `order:usd-t:warrior` has the value
// `usd-t:warrior`. And a term written right after a letter, digit, `_` or `-` is set
// apart from it, as an is: value would run on into it: `not:x++` is not:x and ++, and
// setting unique:art there gives `not:x unique:art`, not the is: value `xunique`.
function edit(text: string, edits: Edit[]): string {
  if (edits.length === 1) return applyEdit(text, edits[0]!);
  const merged: Edit[] = [];
  for (const next of [...edits].sort((a, b) => a.span.start - b.span.start)) {
    const last = merged.at(-1);
    if (last && last.text === "" && next.text === "" && next.span.start <= last.span.end) {
      last.span = { start: last.span.start, end: Math.max(last.span.end, next.span.end) };
    } else {
      merged.push({ span: { ...next.span }, text: next.text });
    }
  }
  return merged.reduceRight(applyEdit, text);
}

function applyEdit(text: string, { span, text: replacement }: Edit): string {
  const spaced =
    replacement === ""
      ? joins(text, span.start, span.end)
      : span.end < text.length && !endsPlainValueAt(text, span.end);
  const apart = replacement !== "" && span.start > 0 && runsOnCode(codeAt(text, span.start - 1));
  const written = (apart ? " " : "") + replacement + (spaced ? " " : "");
  return sliceOf(text, 0, span.start) + written + sliceOf(text, span.end);
}

function isSpaceAt(text: string, index: number): boolean {
  const code = codeAt(text, index);
  if (code === 32) return true;
  if (code > 32 && code < 128) return false;
  if (code >= 9 && code <= 13) return true;
  return code >= 128 && SPACE.test(text[index]!);
}

function isBlank(text: string): boolean {
  const len = text.length;
  if (len === 0) return true;
  if (!isSpaceAt(text, 0)) return false;
  if (len > 1 && !isSpaceAt(text, len - 1)) return false;
  for (let i = 1; i < len - 1; i += 1) {
    if (!isSpaceAt(text, i)) return false;
  }
  return true;
}

function endsPlainValueAt(text: string, index: number): boolean {
  const code = codeAt(text, index);
  if (code > 41 && code < 128) return false;
  if (code === 32 || code === 40 || code === 41) return true;
  if (code > 32 && code < 40) return false;
  if (code >= 9 && code <= 13) return true;
  return code >= 128 && SPACE.test(text[index]!);
}

const HYPHEN_CODE = 45;
const UNDERSCORE_CODE = 95;
const NON_BREAKING_HYPHEN_CODE = 8209;

function runsOnCode(code: number): boolean {
  const lower = code | 32;
  return (
    (lower >= 97 && lower <= 122) ||
    (code >= 48 && code <= 57) ||
    code === UNDERSCORE_CODE ||
    code === HYPHEN_CODE ||
    code === NON_BREAKING_HYPHEN_CODE
  );
}

function joins(text: string, start: number, end: number): boolean {
  if (start === 0 || end >= text.length) return false;
  if (opensBracketAt(text, start - 1) || codeAt(text, end) === 41) return false;
  return !isSpaceAt(text, start - 1) && !isSpaceAt(text, end);
}

// Whether the character at `index` is a `(` that opens a bracket, not one a name word runs
// on through (LOC-32).
function opensBracketAt(text: string, index: number): boolean {
  return codeAt(text, index) === 40 && unclosedOf(text, index + 1) !== unclosedOf(text, index);
}
