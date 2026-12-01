import { codeAt, indexIn, sliceOf, startsWithOf } from "./string-methods";
import {
  compiledReadsAsName,
  type CompiledWord,
  leadingValue,
  lowerSpellingAt,
  NO_SPELLING,
  resolveSearchWord,
  SEARCHED,
  SPELLING_START,
  spellingAfter,
  treatTerm,
  type Treatment,
} from "./words";

// Reads search text into parts: terms, joined into groups by "and" and "or", each
// remembering the stretch of text it came from, so the writer can change one part
// and leave the player's own typing alone (decision 73). As on Scryfall,
// spaces mean "and", which binds tighter than "or", and a minus sign negates.

export type Comparison = ":" | "=" | "!=" | "<" | "<=" | ">" | ">=";

// A stretch of the search text, from `start` up to but not including `end`.
export interface Span {
  start: number;
  end: number;
}

export type SyntaxTerm = {
  type: "term";
  // The canonical search word (`t` for `type:`), or the word as typed when we don't
  // know it. Plain words, quoted phrases and exact names are `name`.
  word: string;
  // The word as typed: "" for a plain word, quoted phrase or exact name.
  typed: string;
  comparison: Comparison;
  // Without its quotes or slashes. A pattern keeps its escapes, such as `\/`.
  value: string;
  // `!` before a name: the whole name, not a part of it.
  exact: boolean;
  negated: boolean;
  span: Span;
} & Written;

export type Term = SyntaxTerm & {
  treatment: Treatment;
};

// How a term's value was written. A quoted value keeps its kind of quote mark, as its
// straight mark (`"` or `'`), for the writer to write it back with.
type Quote = '"' | "'";
type Written = { form: "plain" | "regex" } | { form: "quoted"; quote: Quote };

export type Join = "and" | "or";

export interface Group {
  type: "group";
  join: Join;
  parts: Part[];
  negated: boolean;
  span: Span;
}

export type Part = Term | Group;

// A stretch the reader couldn't make sense of, such as a stray bracket, and why.
interface Skipped {
  text: string;
  span: Span;
  reason: string;
}

interface SyntaxGroup {
  type: "group";
  join: Join;
  parts: SyntaxPart[];
  negated: boolean;
  span: Span;
}

export type SyntaxPart = SyntaxTerm | SyntaxGroup;

export interface SyntaxReading {
  ok: true;
  text: string;
  root: SyntaxPart | null;
  terms: SyntaxTerm[];
  skipped: readonly Skipped[];
  brackets: readonly Span[];
  unclosed: string;
}

export interface SearchReading {
  ok: true;
  text: string;
  // Null when the text holds no term at all.
  root: Part | null;
  // Every term, in the order of the text.
  terms: Term[];
  skipped: readonly Skipped[];
  // The stretch of each bracketed part, from its minus sign or opening bracket to its
  // closing one.
  brackets: readonly Span[];
  // What the text leaves open at its end, as the characters that would close it:
  // a quote, brackets, or both.
  unclosed: string;
}

export interface Refused {
  ok: false;
  reason: "too-long" | "nul-character";
  message: string;
}

// Our own limit for a search (decision 71), in characters. Scryfall's API docs state the
// same, but its search answered 1,100 characters on Nov 24, 2026 (#632).
const MAX_SEARCH_CHARACTERS = 1000;

export function readSearch(text: string): SearchReading | Refused {
  // Scryfall refuses a search with a NUL character in it, HTTP 400 (measured Nov 23,
  // 2026, #551), and PostgreSQL text can't hold one. Checked first, so a text over the
  // limit that holds a NUL is refused for the NUL, as Scryfall answers 1,000 characters
  // then a NUL with the page it gives any NUL (Nov 24, 2026).
  if (text.includes("\0")) {
    return {
      ok: false,
      reason: "nul-character",
      message: "A search can't include a NUL character (U+0000); this one does.",
    };
  }
  if (text.length > MAX_SEARCH_CHARACTERS) {
    const characters = [...text].length;
    if (characters > MAX_SEARCH_CHARACTERS) {
      return {
        ok: false,
        reason: "too-long",
        message: `A search can be up to ${MAX_SEARCH_CHARACTERS.toLocaleString("en-US")} characters; this one has ${characters.toLocaleString("en-US")}.`,
      };
    }
  }
  return readAnyLength(text);
}

const EMPTY_SKIPPED: readonly Skipped[] = Object.freeze([]);
const EMPTY_BRACKETS: readonly Span[] = Object.freeze([]);

function formatUnclosed(openQuote: boolean, openBrackets: number): string {
  if (!openQuote && openBrackets === 0) return "";
  return (
    (openQuote ? '"' : "") +
    (openBrackets === 0 ? "" : openBrackets === 1 ? ")" : ")".repeat(openBrackets))
  );
}

const NO_OPENING_BRACKET = "has no opening bracket";

export type UnpairedBracket = "(" | ")";

// The bracket that keeps a reading's brackets from pairing, if any: a `)` that closes
// nothing, or else a `(` left open at the end. A `(` a name word runs on through is none
// (nameWordEnd), nor is a bracket inside quotes or a pattern. Scryfall refuses such a
// search, "Your search contains unclosed parentheses.", and search refuses it too (Nov 27,
// 2026; LOC-122). The reader reads on: it skips the `)`, and `unclosed`
// keeps the `(` for the display options module to close.
export function unpairedBracket(
  reading: Pick<SyntaxReading, "skipped" | "unclosed">,
): UnpairedBracket | undefined {
  if (reading.skipped.some(({ reason }) => reason === NO_OPENING_BRACKET)) return ")";
  return reading.unclosed.endsWith(")") ? "(" : undefined;
}

// The reader without the length limit, for the writer.
export function readAnyLength(text: string): SearchReading {
  return readInternal(text, true);
}

// Syntax-only reading, skipping term treatment for callers that never inspect it
// (display-options and writer). Its narrower return type omits `treatment`, so passing
// it to a caller that needs treatment (such as displayOptionsOf) fails typecheck.
export function readSyntax(text: string): SyntaxReading {
  return readInternal(text, false);
}

// Without treatment each term still holds SEARCHED, so the terms of both readings keep
// one runtime shape; the false overload hides it at compile time as SyntaxReading.
function readInternal(text: string, withTreatment: true): SearchReading;
function readInternal(text: string, withTreatment: false): SyntaxReading;
function readInternal(text: string, withTreatment: boolean): SearchReading {
  const reader = new Reader(textAsRead(text), withTreatment);
  const root = reader.level(0);
  if (reader.skipped !== null && reader.skipped.length > 1) {
    reader.skipped.sort((a, b) => a.span.start - b.span.start);
  }
  return {
    ok: true,
    text,
    root,
    terms: reader.terms,
    skipped: reader.skipped ?? EMPTY_SKIPPED,
    brackets: reader.brackets ?? EMPTY_BRACKETS,
    unclosed: formatUnclosed(reader.openQuote, reader.openBrackets),
  };
}

// Scryfall reads a typed non-breaking hyphen (U+2011) as a hyphen wherever it stands,
// and no other dash: `t:goblin ‑c:r` finds the 65 cards of `t:goblin -c:r`, and
// `o:non‑human date<2026-11-01` the 33 of `o:non-human`, where `t:goblin ‐c:r`
// (U+2010), `‒c:r` (U+2012) and `−c:r` (U+2212) find nothing (Nov 24, 2026, #616). It
// reads two typed hyphens as an em dash first, so a non-breaking hyphen never pairs
// with a hyphen into one: `t:dragon o:"‑‑"` and `o:"-‑"` find nothing, where `o:"--"`
// finds 43 cards (Nov 27, 2026; LOC-27). So one beside a hyphen stays, a hyphen that
// pairs with none (isLoneHyphen), and the words module and `marksAsRead` read it as a
// hyphen after pairing (research note §2, "A non-breaking hyphen").
function textAsRead(text: string): string {
  let i = indexIn(text, "\u2011");
  if (i === -1) return text;
  const len = text.length;
  let out = "";
  let copied = 0;
  while (i !== -1) {
    const prev = i > 0 ? codeAt(text, i - 1) : 0;
    const next = i + 1 < len ? codeAt(text, i + 1) : 0;
    if (prev !== 45 && prev !== 8209 && next !== 45 && next !== 8209) {
      out += sliceOf(text, copied, i) + "-";
      copied = i + 1;
    }
    i = indexIn(text, "\u2011", i + 1);
  }
  return copied === 0 ? text : out + sliceOf(text, copied);
}

// A hyphen that doesn't pair with the next character into an em dash: a hyphen with no
// hyphen after it, or a non-breaking hyphen that textAsRead kept.
function isLoneHyphen(text: string, i: number, len = text.length): boolean {
  const code = codeAt(text, i);
  return code === 8209 || (code === 45 && (i + 1 === len || codeAt(text, i + 1) !== 45));
}

// `++` and `@@`, Scryfall's old spellings of unique:prints and unique:art, typed alone:
// each with the term it is read as.
export const SHORTHANDS: ReadonlyMap<string, { readonly word: string; readonly value: string }> =
  new Map([
    ["++", { word: "unique", value: "prints" }],
    ["@@", { word: "unique", value: "art" }],
  ]);

interface Shorthand {
  typed: string;
  word: string;
  value: string;
}

const SHORTHANDS_BY_FIRST_CODE = new Array<Shorthand[] | undefined>(128).fill(undefined);
for (const [typed, term] of SHORTHANDS) {
  const code = typed.charCodeAt(0);
  const entry: Shorthand = { typed, ...term };
  const bucket = SHORTHANDS_BY_FIRST_CODE[code];
  if (bucket) bucket.push(entry);
  else SHORTHANDS_BY_FIRST_CODE[code] = [entry];
}
for (const bucket of SHORTHANDS_BY_FIRST_CODE) {
  bucket?.sort((a, b) => b.typed.length - a.typed.length);
}
// A space outside ASCII: what `\s` matches, and a zero-width space (U+200B), which
// Scryfall reads as a space: bo U+200B lt finds the 60 cards of bo lt there, and
// t:goblin U+200B c:r date<2026-11-01 the 482 of t:goblin c:r (Nov 27, 2026; LOC-31). Not
// U+0085, which Scryfall reads as one too: that isn't followed (Ronny, Nov 24, 2026;
// #633). The display options module reads spaces with it.
export const SPACE = /[\s\u200b]/;

function isUnicodeSpace(code: number): boolean {
  if (code < 0x2000) return code === 0xa0 || code === 0x1680;
  if (code <= 0x200b) return true;
  return (
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

const CHAR_SPACE = 1;
const CHAR_PLAIN_END = 2;
const CHAR_WORD = 4;
const CHAR_DIGIT = 8;

const CHAR_FLAGS = new Uint8Array(128);
CHAR_FLAGS[9] = CHAR_SPACE | CHAR_PLAIN_END;
CHAR_FLAGS[10] = CHAR_SPACE | CHAR_PLAIN_END;
CHAR_FLAGS[11] = CHAR_SPACE | CHAR_PLAIN_END;
CHAR_FLAGS[12] = CHAR_SPACE | CHAR_PLAIN_END;
CHAR_FLAGS[13] = CHAR_SPACE | CHAR_PLAIN_END;
CHAR_FLAGS[32] = CHAR_SPACE | CHAR_PLAIN_END;
CHAR_FLAGS[40] = CHAR_PLAIN_END;
CHAR_FLAGS[41] = CHAR_PLAIN_END;
CHAR_FLAGS[95] = CHAR_WORD;
for (let c = 48; c <= 57; c += 1) CHAR_FLAGS[c] = CHAR_DIGIT;
for (let c = 65; c <= 90; c += 1) CHAR_FLAGS[c] = CHAR_WORD;
for (let c = 97; c <= 122; c += 1) CHAR_FLAGS[c] = CHAR_WORD;

const SINGLE_LETTERS: readonly string[] = Array.from({ length: 26 }, (_, index) =>
  String.fromCharCode(97 + index),
);

function isSpaceCode(code: number): boolean {
  if (code === 32) return true;
  if (code > 32 && code < 128) return false;
  if (code < 128) return (CHAR_FLAGS[code]! & CHAR_SPACE) !== 0;
  return isUnicodeSpace(code);
}

function isPlainEndCode(code: number): boolean {
  if (code > 41 && code < 128) return false;
  if (code < 128) return (CHAR_FLAGS[code]! & CHAR_PLAIN_END) !== 0;
  return isUnicodeSpace(code);
}

function isWordChar(code: number): boolean {
  return code < 128 && (CHAR_FLAGS[code]! & CHAR_WORD) !== 0;
}

// Where a name word read on from `from` ends. Scryfall ends a search word's value, an exact
// name and a quoted phrase at an opening bracket, but not a name word, which runs on to
// the next space or closing bracket: t:dragon date<2026-11-01 dra(gon and dragon( give the
// 151 cards of dragon, and dragon(t:legendary) is refused, the ) after the name word
// closing nothing (Nov 27, 2026; LOC-32). An em dash right before the bracket, typed or as
// two hyphens, still ends it there (Ronny, Nov 24, 2026; #610, not followed).
function nameWordEnd(text: string, from: number, len = text.length, splitSlash = false): number {
  let end = from;
  while (end < len) {
    const code = codeAt(text, end);
    if (code === 40 ? emDashBefore(text, end) : isPlainEndCode(code)) break;
    if (splitSlash && code === 47) break;
    end += 1;
  }
  return end;
}

function endsBareTerm(code: number): boolean {
  return code === 47 || isPlainEndCode(code);
}

// Whether an em dash ends right before `i`: a typed one, or the second of two hyphens
// paired from the left, as Scryfall pairs them.
function emDashBefore(text: string, i: number): boolean {
  const before = codeAt(text, i - 1);
  if (before === 8212) return true;
  if (before !== 45) return false;
  let run = 1;
  while (run < i && codeAt(text, i - 1 - run) === 45) run += 1;
  return run % 2 === 0;
}

function shorthandAt(text: string, pos: number, len = text.length): Shorthand | undefined {
  const first = codeAt(text, pos);
  const shorthands = first < 128 ? SHORTHANDS_BY_FIRST_CODE[first] : undefined;
  if (shorthands === undefined) return undefined;
  for (let i = 0; i < shorthands.length; i += 1) {
    const shorthand = shorthands[i]!;
    const end = pos + shorthand.typed.length;
    if (
      end <= len &&
      startsWithOf(text, shorthand.typed, pos) &&
      (end === len || endsBareTerm(codeAt(text, end)))
    ) {
      return shorthand;
    }
  }
  return undefined;
}

// "or" or "and" as a word of its own from `start` to `end`.
function isConnector(text: string, start: number, end: number): boolean {
  const length = end - start;
  return (
    (length === 2 &&
      (codeAt(text, start) | 32) === 111 &&
      (codeAt(text, start + 1) | 32) === 114) ||
    (length === 3 &&
      (codeAt(text, start) | 32) === 97 &&
      (codeAt(text, start + 1) | 32) === 110 &&
      (codeAt(text, start + 2) | 32) === 100)
  );
}

// What an is:, has: or not: value holds, as Scryfall reads it: letters, digits, `_` and
// `-` but two together, which it reads as an em dash. Any other character ends the value
// and starts more search text: t:dragon date<2026-11-01 is:b.a.b is is:b and the name
// .a.b, ignoring is:b and giving .a.b's 7 cards; is:surgefoil., is:surgefoil-- and
// -is:surgefoil. are is:surgefoil's 11 and -is:surgefoil's 467; and is:zz+, is:zzé
// and is:zz★ ignore is:zz (Nov 24, 2026). A value that starts with such a character
// is ignored whole (is:.surgefoil, "Unknown keyword “is”"). A non-breaking hyphen
// beside a hyphen is a hyphen too: is:surge‑‑foil and is:‑‑surgefoil are is:surgefoil
// (Nov 27, 2026).
function cutIsValueEnd(text: string, start: number, end: number, len = text.length): number {
  let i = start;
  while (i < end) {
    const code = codeAt(text, i);
    if (code < 128 && (CHAR_FLAGS[code]! & (CHAR_WORD | CHAR_DIGIT)) !== 0) {
      i += 1;
    } else if (isLoneHyphen(text, i, len)) {
      i += 1;
    } else {
      break;
    }
  }
  return i === start ? end : i;
}

// An is: value cut at `end`. A non-breaking hyphen the cut leaves with no hyphen beside
// it is a hyphen, as anywhere else: is:x‑-- is is:x- and the name word --, as it is on
// Scryfall, where the two hyphens are an em dash first (LOC-27).
function cutIsValue(value: string, end: number): string {
  return textAsRead(sliceOf(value, 0, end));
}

// Scryfall reads a word it doesn't know, then < or > with no = after it, as part of a
// name word: t:dragon date<2026-11-01 drag<on, dragon> and drag<"on" give the 151 cards
// of dragon, and drag<"on ancient" the 5 of dragon ancient, where drag:on is ignored,
// "Unknown keyword “drag”", and drag<=on finds nothing (Nov 27, 2026; #650).
function readsAsNameWord(comparison: Comparison, spec: CompiledWord | undefined): boolean {
  return (comparison === "<" || comparison === ">") && spec === undefined;
}

function comparedNameEnd(
  text: string,
  start: number,
  end: number,
  len: number,
  spec: CompiledWord | undefined,
  comparison: Comparison,
): number {
  if (comparison === ":" || comparison === "=") return end;
  const slash = indexIn(text, "/", start);
  const valueEnd = slash !== -1 && slash < end ? slash : end;
  const runsIntoBracket = end < len && codeAt(text, end) === 40;
  if (
    (valueEnd === end && !runsIntoBracket) ||
    !compiledReadsAsName(spec, sliceOf(text, start, valueEnd), "plain", comparison)
  ) {
    return end;
  }
  return valueEnd < end ? valueEnd : nameWordEnd(text, end, len, true);
}

function searchWordAt(
  text: string,
  start: number,
  end: number,
  pureLower: boolean,
  spelling: number,
): CompiledWord | undefined {
  return pureLower ? lowerSpellingAt(spelling)?.spec : resolveSearchWord(sliceOf(text, start, end));
}

const UNCLOSED_QUOTE = -1;

function scanQuotedValue(text: string, start: number, first: number, len: number): number {
  if (first === 34 || first === 8220 || first === 8221) {
    let close = start + 1;
    while (close < len) {
      const code = codeAt(text, close);
      if (code > 34 && code < 8220) {
        close += 1;
        continue;
      }
      if (code === 34 || code === 8220 || code === 8221) return close + 1;
      close += 1;
    }
    return first === 34 ? UNCLOSED_QUOTE : start;
  }
  if (first === 39 || first === 8216 || first === 8217) {
    let close = start + 1;
    while (close < len) {
      const code = codeAt(text, close);
      if (code > 39 && code < 8216) {
        close += 1;
        continue;
      }
      if (code === 39 || code === 8216 || code === 8217) return close + 1;
      close += 1;
    }
  }
  return start;
}

// After a bare comparison leaves a double quote open, a double quote at a later
// term boundary only opens a phrase if it can close. Removing a quoted sort value
// must not change how the reader pairs quote marks in the remaining text.
function isUnpairedDoubleQuote(text: string, pos: number, len: number): boolean {
  return codeAt(text, pos) === 34 && scanQuotedValue(text, pos, 34, len) === UNCLOSED_QUOTE;
}

function bareComparisonLeavesDoubleQuote(
  first: number,
  bareEnd: number,
  quotedEnd: number,
): boolean {
  return (
    (first === 34 || first === 8220 || first === 8221) &&
    (quotedEnd === UNCLOSED_QUOTE || bareEnd < quotedEnd)
  );
}

function scanRegexValue(text: string, start: number, len: number): number {
  for (let i = start + 1; i < len;) {
    const code = codeAt(text, i);
    if (code === 47) return i + 1;
    i += code === 92 ? 2 : 1;
  }
  return start;
}

function scanPlainOrQuotedValue(text: string, start: number, len: number): number {
  if (start >= len) return start;
  const first = codeAt(text, start);
  if (first > 47 && first < 128) {
    let end = start + 1;
    while (end < len && !isPlainEndCode(codeAt(text, end))) end += 1;
    return end;
  }
  if (first === 34 || first === 39 || first >= 8216) {
    const quotedEnd = scanQuotedValue(text, start, first, len);
    if (quotedEnd !== start) return quotedEnd;
  }
  if (isPlainEndCode(first)) return start;
  let end = start + 1;
  while (end < len && !isPlainEndCode(codeAt(text, end))) end += 1;
  return end;
}

// What `readAnyLength(text.slice(0, end)).unclosed` returns, without building terms,
// groups or spans. The scan stops at the end of that slice, the text the answer is kept
// by, so an end that slice rounds, counts from the back or clamps (1.5, -1, NaN,
// Infinity) reads the same text as the answer kept for it.
export function unclosedOf(text: string, end = text.length): string {
  const read = end === text.length ? text : sliceOf(text, 0, end);
  if (read === lastRead) return lastUnclosed;
  if (read === olderRead) return olderUnclosed;
  olderRead = lastRead;
  olderUnclosed = lastUnclosed;
  lastRead = read;
  lastUnclosed = unclosedUpTo(text, read.length);
  return lastUnclosed;
}

let lastRead = "";
let lastUnclosed = "";
let olderRead = "";
let olderUnclosed = "";

function unclosedUpTo(text: string, end: number): string {
  const quote = indexIn(text, '"');
  if (quote !== -1 && quote < end) return unclosedSlow(text, end);
  const bracket = indexIn(text, "(");
  if (bracket === -1 || bracket >= end) return "";
  let openBrackets = 0;
  let pastQuoteMark = false;
  for (let i = 0; i < end; i += 1) {
    const code = codeAt(text, i);
    if (code > 47 && code < 128) continue;
    if (code === 40) {
      if (pastQuoteMark) return unclosedSlow(text, end);
      // Only a bracket that starts a term opens one here; any other may be inside a name
      // word (nameWordEnd).
      if (!startsTermAt(text, i)) return unclosedSlow(text, end);
      openBrackets += 1;
    } else if (code === 41) {
      if (pastQuoteMark && openBrackets > 0) return unclosedSlow(text, end);
      if (openBrackets > 0) openBrackets -= 1;
    } else if (code === 39 || code === 47 || code >= 8216) {
      pastQuoteMark = true;
    }
  }
  return formatUnclosed(false, openBrackets);
}

// Whether a term starts at `i` for certain: at the start, after a space or a bracket, or
// after a minus sign, a hyphen or a non-breaking hyphen, that does.
function startsTermAt(text: string, i: number): boolean {
  if (i === 0) return true;
  const before = codeAt(text, i - 1);
  if (before === 45 || before === 8209) {
    return i === 1 || endsTermBefore(codeAt(text, i - 2));
  }
  return endsTermBefore(before);
}

function endsTermBefore(code: number): boolean {
  return code === 40 || code === 41 || isSpaceCode(code);
}

function unclosedSlow(text: string, len: number): string {
  const nonBreaking = indexIn(text, "\u2011");
  const s = nonBreaking === -1 || nonBreaking >= len ? text : textAsRead(sliceOf(text, 0, len));
  let pos = 0;
  let openQuote = false;
  let sawBareComparisonQuote = false;
  let openBrackets = 0;

  while (pos < len) {
    let first = codeAt(s, pos);
    if (
      (sawBareComparisonQuote && isUnpairedDoubleQuote(s, pos, len)) ||
      first === 47 ||
      isSpaceCode(first)
    ) {
      pos += 1;
      continue;
    }
    if (first === 41) {
      if (openBrackets > 0) openBrackets -= 1;
      pos += 1;
      continue;
    }

    let negated = false;
    if (isLoneHyphen(s, pos, len)) {
      negated = true;
      pos += 1;
      if (pos >= len) break;
      first = codeAt(s, pos);
    }
    if (first === 40) {
      openBrackets += 1;
      pos += 1;
      continue;
    }

    if (first === 33) {
      pos += 1;
      if (pos < len && codeAt(s, pos) === 40) {
        pos = nameWordEnd(s, pos, len);
        continue;
      }
      const next = scanPlainOrQuotedValue(s, pos, len);
      if (next === UNCLOSED_QUOTE) {
        openQuote = true;
        break;
      }
      pos = next;
      continue;
    }

    if (isWordChar(first) || isLoneHyphen(s, pos, len)) {
      let pureLower = first >= 97 && first <= 122;
      let spelling = pureLower ? spellingAfter(SPELLING_START, first) : NO_SPELLING;
      let wordEnd = pos + 1;
      while (wordEnd < len) {
        const code = codeAt(s, wordEnd);
        if (code < 128 && (CHAR_FLAGS[code]! & CHAR_WORD) !== 0) {
          if (code < 97) pureLower = false;
          else spelling = spellingAfter(spelling, code);
          wordEnd += 1;
        } else if (isLoneHyphen(s, wordEnd, len)) {
          pureLower = false;
          wordEnd += 1;
        } else {
          break;
        }
      }
      let opEnd = wordEnd;
      let comparison: Comparison | undefined;
      if (wordEnd < len) {
        const opCode = codeAt(s, wordEnd);
        const orEquals = wordEnd + 1 < len && codeAt(s, wordEnd + 1) === 61;
        if (
          (opCode === 58 && (wordEnd + 1 === len || codeAt(s, wordEnd + 1) !== 58)) ||
          opCode === 61
        ) {
          opEnd = wordEnd + 1;
          comparison = opCode === 58 ? ":" : "=";
        } else if (opCode === 60 || opCode === 62) {
          if (orEquals) {
            opEnd = wordEnd + 2;
            comparison = opCode === 60 ? "<=" : ">=";
          } else if (searchWordAt(s, pos, wordEnd, pureLower, spelling)) {
            opEnd = wordEnd + 1;
            comparison = opCode === 60 ? "<" : ">";
          }
        } else if (opCode === 33 && orEquals) {
          opEnd = wordEnd + 2;
          comparison = "!=";
        }
      }
      if (comparison !== undefined) {
        const valStart = opEnd;
        if (valStart >= len) break;
        const valFirst = codeAt(s, valStart);
        if (valFirst === 40) {
          pos = nameWordEnd(s, valStart, len);
          continue;
        }
        if (isPlainEndCode(valFirst)) {
          pos = valStart;
          continue;
        }
        if (valFirst === 34 || valFirst === 39 || valFirst >= 8216) {
          const quotedEnd = scanQuotedValue(s, valStart, valFirst, len);
          if (quotedEnd !== valStart && comparison !== ":" && comparison !== "=") {
            const spec = searchWordAt(s, pos, wordEnd, pureLower, spelling);
            const valueEnd = quotedEnd === UNCLOSED_QUOTE ? len : quotedEnd - 1;
            if (
              compiledReadsAsName(spec, sliceOf(s, valStart + 1, valueEnd), "quoted", comparison)
            ) {
              pos = nameWordEnd(s, valStart, len, true);
              sawBareComparisonQuote ||= bareComparisonLeavesDoubleQuote(valFirst, pos, quotedEnd);
              continue;
            }
          }
          if (quotedEnd === UNCLOSED_QUOTE) {
            openQuote = true;
            break;
          }
          if (quotedEnd > valStart) {
            pos = quotedEnd;
            continue;
          }
        }
        if (valFirst === 47) {
          const spec = searchWordAt(s, pos, wordEnd, pureLower, spelling);
          if (!spec?.plainValue) {
            const regexEnd = scanRegexValue(s, valStart, len);
            if (regexEnd > valStart) {
              pos = compiledReadsAsName(spec, "", "plain", comparison) ? valStart : regexEnd;
              continue;
            }
          }
        }
        let end = valStart + 1;
        let hasQuoteOrSlash = valFirst === 47;
        while (end < len) {
          const code = codeAt(s, end);
          if (code > 47 && code < 128) {
            end += 1;
            continue;
          }
          if (isPlainEndCode(code)) break;
          if (code === 34 || code === 39 || code === 47 || code >= 8216) hasQuoteOrSlash = true;
          end += 1;
        }
        const wordStart = pos;
        pos = end;
        // What a number word's or an is: value cuts off is read as more text, which runs on
        // as a name word through a bracket right after the value.
        if (hasQuoteOrSlash || (end < len && codeAt(s, end) === 40)) {
          const spec = searchWordAt(s, wordStart, wordEnd, pureLower, spelling);
          const leading =
            !negated && spec?.comparesNumbers ? leadingValue(sliceOf(s, valStart, end)) : undefined;
          if (leading !== undefined) {
            pos = valStart + leading.length;
          } else if (spec?.word === "is" && (comparison === ":" || comparison === "=")) {
            pos = cutIsValueEnd(s, valStart, end, len);
          } else {
            pos = comparedNameEnd(s, valStart, end, len, spec, comparison);
          }
        }
        continue;
      }
      pos =
        !negated && wordEnd < len && codeAt(s, wordEnd) === 40 && isConnector(s, pos, wordEnd)
          ? wordEnd
          : nameWordEnd(s, wordEnd, len, true);
      continue;
    }

    if (first === 34 || first === 39 || first >= 8216) {
      const quotedEnd = scanQuotedValue(s, pos, first, len);
      if (quotedEnd === UNCLOSED_QUOTE) {
        openQuote = true;
        break;
      }
      if (quotedEnd !== pos) {
        pos = quotedEnd;
        continue;
      }
    }
    const shorthand = shorthandAt(s, pos, len);
    pos = shorthand === undefined ? nameWordEnd(s, pos, len, true) : pos + shorthand.typed.length;
  }

  return formatUnclosed(openQuote, openBrackets);
}

// `not:x` is `-is:x`, so the word itself negates the term.
export function isNegatingWord(typed: string, comparison: Comparison): boolean {
  return (
    (comparison === ":" || comparison === "=") &&
    typed.length === 3 &&
    (codeAt(typed, 0) | 32) === 110 &&
    (codeAt(typed, 1) | 32) === 111 &&
    (codeAt(typed, 2) | 32) === 116
  );
}

type Item = Part | { type: "connector"; connector: Join; span: Span };

class Reader {
  pos = 0;
  terms: Term[] = [];
  skipped: Skipped[] | null = null;
  brackets: Span[] | null = null;
  openQuote = false;
  private sawBareComparisonQuote = false;
  openBrackets = 0;
  private valueForm: "plain" | "regex" | "quoted" = "plain";
  private valueQuote: Quote = '"';

  constructor(
    private readonly text: string,
    private readonly withTreatment: boolean,
  ) {}

  // Parts up to the end of the text, or the `)` that closes the current bracket.
  level(depth: number): Part | null {
    const { text, terms } = this;
    const len = text.length;
    let pos = this.pos;
    let firstPart: Part | null = null;
    let parts: Part[] | null = null;
    let items: Item[] | null = null;
    for (;;) {
      let first = 0;
      while (pos < len) {
        first = codeAt(text, pos);
        // Bare slashes separate terms, as in power/x/ and power/x (LCB-221).
        if (
          (this.sawBareComparisonQuote && isUnpairedDoubleQuote(text, pos, len)) ||
          first === 47
        ) {
          pos += 1;
          continue;
        }
        if (first > 32 && first < 128) break;
        if (
          first !== 32 &&
          (first < 128 ? (CHAR_FLAGS[first]! & CHAR_SPACE) === 0 : !isUnicodeSpace(first))
        ) {
          break;
        }
        pos += 1;
      }
      if (pos >= len) break;
      if (first === 41) {
        if (depth > 0) break;
        this.skip(pos, pos + 1, NO_OPENING_BRACKET);
        pos += 1;
        continue;
      }
      const start = pos;
      // Two hyphens together are no minus sign: Scryfall reads them as an em dash, so
      // `--blex` is a name word, as `—blex` is (Nov 24, 2026). A non-breaking hyphen pairs
      // with none, so it is a minus sign, and a hyphen before one too: `‑‑blex` and
      // `-‑blex` are `-blex` (Nov 27, 2026).
      let negated = false;
      if ((first === 45 || first === 8209) && isLoneHyphen(text, pos, len)) {
        negated = true;
        pos += 1;
        first = pos < len ? codeAt(text, pos) : -1;
      }
      let part: Part | null;
      if (first === -1) {
        // Nothing after a lone minus sign is a name word of nothing, negated, which matches
        // no name, as on Scryfall: t:dragon date<2026-11-01 `- dragon` and `(dragon -)` find
        // nothing (Nov 24, 2026; #620).
        this.pos = pos;
        part = this.makeTerm(start, "name", "", ":", "", "plain", '"', false, true, SEARCHED);
      } else if (first === 40) {
        this.pos = pos + 1;
        part = this.unary(start, negated, depth);
        pos = this.pos;
      } else if (
        isWordChar(first) ||
        ((first === 45 || first === 8209) && isLoneHyphen(text, pos, len))
      ) {
        // A search word and its comparison, e.g. `usd>=`. A hyphen after the word's first
        // character is part of it, as on Scryfall: `flavor-text:x` is `ft:x`, and `colo-r:b`
        // an unknown word (Nov 23, 2026; the words module says which words drop it). Two
        // together aren't: Scryfall reads `--` as an em dash, so `flavor--text:x` is a name
        // (Nov 24). A lone hyphen can start a term only after a minus sign that pairs with
        // none, a non-breaking hyphen, and starts the word there: `‑‑t:legendary` is
        // `-t:legendary`, and `‑‑c:r` the unknown word `-c` (Nov 27, 2026; LOC-27).
        let pureLower = first >= 97 && first <= 122;
        let spelling = pureLower ? spellingAfter(SPELLING_START, first) : NO_SPELLING;
        let wordEnd = pos + 1;
        let opCode = -1;
        while (wordEnd < len) {
          const code = codeAt(text, wordEnd);
          if (code >= 97 && code <= 122) {
            spelling = spellingAfter(spelling, code);
            wordEnd += 1;
            continue;
          }
          if (code < 128 && (CHAR_FLAGS[code]! & CHAR_WORD) !== 0) {
            pureLower = false;
            wordEnd += 1;
            continue;
          }
          if ((code === 45 || code === 8209) && isLoneHyphen(text, wordEnd, len)) {
            pureLower = false;
            wordEnd += 1;
            continue;
          }
          opCode = code;
          break;
        }
        // "or" and "and" as words of their own, not the start of a longer word.
        const wordLength = wordEnd - pos;
        if (
          !negated &&
          (wordLength === 2 || wordLength === 3) &&
          (opCode === -1 || endsBareTerm(opCode)) &&
          isConnector(text, pos, wordEnd)
        ) {
          if (!items) {
            items = parts ?? (firstPart ? [firstPart] : []);
            parts = null;
          }
          const span = { start: pos, end: wordEnd };
          items.push({ type: "connector", connector: wordLength === 2 ? "or" : "and", span });
          pos = wordEnd;
          continue;
        }
        let comparison: Comparison | undefined;
        let opEnd = wordEnd;
        // Two colons together are no comparison: on Scryfall t:dragon date<2026-11-01
        // name::dragon, drag::on and c::r are name words, which no name matches (Nov 27,
        // 2026; #651).
        if (opCode === 58 && (wordEnd + 1 === len || codeAt(text, wordEnd + 1) !== 58)) {
          comparison = ":";
          opEnd = wordEnd + 1;
        } else if (opCode === 61) {
          comparison = "=";
          opEnd = wordEnd + 1;
        } else if (opCode === 60) {
          if (wordEnd + 1 < len && codeAt(text, wordEnd + 1) === 61) {
            comparison = "<=";
            opEnd = wordEnd + 2;
          } else {
            comparison = "<";
            opEnd = wordEnd + 1;
          }
        } else if (opCode === 62) {
          if (wordEnd + 1 < len && codeAt(text, wordEnd + 1) === 61) {
            comparison = ">=";
            opEnd = wordEnd + 2;
          } else {
            comparison = ">";
            opEnd = wordEnd + 1;
          }
        } else if (opCode === 33 && wordEnd + 1 < len && codeAt(text, wordEnd + 1) === 61) {
          comparison = "!=";
          opEnd = wordEnd + 2;
        }
        let typed = "";
        let spec: CompiledWord | undefined;
        if (comparison !== undefined) {
          const known = pureLower ? lowerSpellingAt(spelling) : undefined;
          typed =
            known?.typed ??
            (pureLower && wordLength === 1
              ? SINGLE_LETTERS[first - 97]!
              : sliceOf(text, pos, wordEnd));
          spec = pureLower ? known?.spec : resolveSearchWord(typed);
          if (readsAsNameWord(comparison, spec)) comparison = undefined;
        }
        if (comparison === undefined) {
          const end = nameWordEnd(text, wordEnd, len, true);
          const value =
            end === pos + 1 && pureLower ? SINGLE_LETTERS[first - 97]! : sliceOf(text, pos, end);
          const term: Term = {
            type: "term",
            word: "name",
            typed: "",
            comparison: ":",
            value,
            exact: false,
            negated,
            form: "plain",
            span: { start, end },
            treatment: SEARCHED,
          };
          terms.push(term);
          part = term;
          pos = end;
        } else {
          const word = spec ? spec.word : pureLower ? typed : typed.toLowerCase();
          const valFirst = opEnd < len ? codeAt(text, opEnd) : -1;
          if (valFirst > 47 && valFirst < 128) {
            let end = opEnd + 1;
            while (end < len) {
              const c = codeAt(text, end);
              if (c > 41 && c < 128) {
                end += 1;
                continue;
              }
              if (c < 128 ? (CHAR_FLAGS[c]! & CHAR_PLAIN_END) !== 0 : isUnicodeSpace(c)) break;
              end += 1;
            }
            let value = sliceOf(text, opEnd, end);
            const leading = !negated && spec?.comparesNumbers ? leadingValue(value) : undefined;
            if (leading !== undefined) {
              end -= value.length - leading.length;
              value = leading;
            } else {
              const cut = comparedNameEnd(text, opEnd, end, len, spec, comparison);
              if (cut !== end) {
                end = cut;
                value = sliceOf(text, opEnd, end);
              }
            }
            let flipped = negated;
            if (word === "is" && (comparison === ":" || comparison === "=")) {
              if (isNegatingWord(typed, comparison)) flipped = !negated;
              const cutEnd = cutIsValueEnd(value, 0, value.length);
              if (cutEnd !== value.length) {
                end -= value.length - cutEnd;
                value = cutIsValue(value, cutEnd);
              }
            }
            const treatment =
              !this.withTreatment ||
              (spec?.alwaysSearchedOnEquals && (comparison === ":" || comparison === "="))
                ? SEARCHED
                : treatTerm(word, spec, comparison, value, "plain");
            const term: Term = {
              type: "term",
              word,
              typed,
              comparison,
              value,
              exact: false,
              negated: flipped,
              form: "plain",
              span: { start, end },
              treatment,
            };
            terms.push(term);
            part = term;
            pos = end;
          } else {
            part = this.keyedSlow(start, pos, opEnd, negated, typed, spec, word, comparison);
            pos = this.pos;
          }
        }
      } else {
        this.pos = pos;
        part = this.nonWordTerm(start, negated, first);
        pos = this.pos;
      }
      if (part) {
        if (items) items.push(part);
        else if (parts) parts.push(part);
        else if (firstPart) parts = [firstPart, part];
        else firstPart = part;
      }
    }
    this.pos = pos;
    if (items) return this.combine(items);
    if (parts) return group("and", parts);
    return firstPart;
  }

  // "or" splits the items into alternatives; within one, parts are joined by "and".
  // A connector with nothing on one side is skipped.
  private combine(items: Item[]): Part | null {
    let alternatives: Part[] | undefined;
    let current: Part[] = [];
    let lastOr: Span | undefined;
    let pendingAnd: Span | undefined;

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]!;
      if (item.type !== "connector") {
        current.push(item);
        pendingAnd = undefined;
      } else if (item.connector === "and") {
        if (current.length === 0 || pendingAnd) {
          this.skip(item.span.start, item.span.end, "has nothing on one side");
        } else {
          pendingAnd = item.span;
        }
      } else {
        if (pendingAnd) {
          this.skip(pendingAnd.start, pendingAnd.end, "has nothing on one side");
          pendingAnd = undefined;
        }
        if (current.length === 0) {
          this.skip(item.span.start, item.span.end, "has nothing on one side");
        } else {
          const grouped = group("and", current)!;
          if (alternatives) alternatives.push(grouped);
          else alternatives = [grouped];
          current = [];
          lastOr = item.span;
        }
      }
    }
    if (pendingAnd) {
      this.skip(pendingAnd.start, pendingAnd.end, "has nothing on one side");
    }
    if (!alternatives) return group("and", current);
    if (current.length > 0) alternatives.push(group("and", current)!);
    else if (lastOr) {
      this.skip(lastOr.start, lastOr.end, "has nothing on one side");
    }
    return group("or", alternatives);
  }

  private unary(start: number, negated: boolean, depth: number): Part | null {
    const { text } = this;
    const len = text.length;
    const inner = this.level(depth + 1);
    if (this.pos < len && codeAt(text, this.pos) === 41) this.pos += 1;
    else this.openBrackets += 1;
    if (!inner) {
      this.skip(start, this.pos, "has nothing inside");
      return null;
    }
    // The brackets and the minus sign belong to the part's stretch of text.
    const span = { start, end: this.pos };
    if (this.brackets === null) this.brackets = [span];
    else this.brackets.push(span);
    inner.negated = inner.negated !== negated;
    inner.span = span;
    return inner;
  }

  private makeTerm(
    start: number,
    word: string,
    typed: string,
    comparison: Comparison,
    value: string,
    form: "plain" | "regex" | "quoted",
    quote: Quote,
    exact: boolean,
    negated: boolean,
    treatment: Treatment,
  ): Term {
    const span: Span = { start, end: this.pos };
    const term: Term =
      form === "quoted"
        ? {
            type: "term",
            word,
            typed,
            comparison,
            value,
            exact,
            negated,
            form: "quoted",
            quote,
            span,
            treatment,
          }
        : {
            type: "term",
            word,
            typed,
            comparison,
            value,
            exact,
            negated,
            form,
            span,
            treatment,
          };
    this.terms.push(term);
    return term;
  }

  private keyedSlow(
    start: number,
    pos: number,
    opEnd: number,
    negated: boolean,
    typed: string,
    spec: CompiledWord | undefined,
    word: string,
    comparison: Comparison,
  ): Term | null {
    this.pos = opEnd;
    const openQuote = this.openQuote;
    let rawValue = this.value(!spec?.plainValue);
    let form = this.valueForm;
    const quote = this.valueQuote;
    // When a comparison searches for a name, its quotes are part of the bare word.
    // f>"ire dragon" reads as fire dragon, and f>"ire"dragon reads as firedragon (LCB-168).
    if (form === "quoted" && compiledReadsAsName(spec, rawValue, form, comparison)) {
      const quotedEnd = this.openQuote ? UNCLOSED_QUOTE : this.pos;
      this.openQuote = openQuote;
      this.pos = nameWordEnd(this.text, opEnd, this.text.length, true);
      this.sawBareComparisonQuote ||= bareComparisonLeavesDoubleQuote(
        codeAt(this.text, opEnd),
        this.pos,
        quotedEnd,
      );
      rawValue = sliceOf(this.text, opEnd, this.pos);
      form = "plain";
    } else if (form === "regex" && compiledReadsAsName(spec, "", "plain", comparison)) {
      // A slash ends the bare word and leaves its contents to be read as more search text.
      this.pos = opEnd;
      rawValue = "";
      form = "plain";
    }
    // A word and a colon with nothing after them is a name word, as on Scryfall:
    // `protection: red` is `protection red`, `goblin t:` is `goblin t` (measured
    // Nov 4, 2026, #184). With a comparison that makes the term a name word
    // (compiledReadsAsName) it is the name word of the word and comparison: t:creature
    // date<2026-11-01 t> gives the 12,053 cards of t there, -t> 6,281, name> 21 and pow>
    // 19 (Nov 27, 2026; LOC-167). With another it is skipped, as goblin t= finds nothing
    // there. Each runs on through a bracket right after it, as a name word does:
    // t:dragon date<2026-11-01 t:( gives the 289 cards of t, and t:(t:legendary) and
    // t=(t:legendary) are refused there, the ) closing nothing (Nov 27, 2026; LOC-32).
    if (rawValue === "" && form === "plain") {
      if (this.pos < this.text.length && codeAt(this.text, this.pos) === 40) {
        this.pos = nameWordEnd(this.text, this.pos);
      }
      if (comparison !== ":") {
        const runOn = sliceOf(this.text, opEnd, this.pos);
        if (!compiledReadsAsName(spec, runOn, "plain", comparison)) {
          return this.skip(start, this.pos, "has no value");
        }
        return this.makeTerm(
          start,
          word,
          typed,
          comparison,
          runOn,
          "plain",
          quote,
          false,
          negated,
          SEARCHED,
        );
      }
      return this.makeTerm(
        start,
        "name",
        "",
        ":",
        sliceOf(this.text, pos, this.pos),
        "plain",
        '"',
        false,
        negated,
        SEARCHED,
      );
    }
    // Empty quotes or slashes are no value either, except in a term the words module reads
    // as a name word (compiledReadsAsName): t:creature date<2026-11-01 pow>"" gives the name
    // word pow's 19 cards on Scryfall, as pow>"." does, and t>"" the 12,053 of t, and
    // pow:"", pow="", t:"" and date>"" are ignored there (Nov 27, 2026; LOC-70, LOC-138).
    if (rawValue === "" && !compiledReadsAsName(spec, rawValue, form, comparison)) {
      return this.skip(start, this.pos, "has no value");
    }
    // A number word's plain value ends early (leadingValue), as Scryfall's reader
    // ends it, and what follows is read as more search text: `cn:84a` is `cn:84 a`,
    // `pow=0-1` is `pow=0 -1`, `pow=xx` is `pow=x x`, and `pow>toux` is `pow>tou x`.
    // Scryfall keeps every other word's value whole (`s:10e`, `date=2011e`,
    // `m:3ww`), and a number word's after its own minus sign (`-cn:84a`). Measured
    // Oct 30 and Nov 24, 2026 (research note §2, "Sets, collector numbers, set types
    // and oracle IDs" and "Where a number word's value ends").
    const leading =
      form === "plain" && !negated && spec?.comparesNumbers ? leadingValue(rawValue) : undefined;
    if (leading !== undefined) this.pos -= rawValue.length - leading.length;
    else if (form === "plain") {
      const end = comparedNameEnd(this.text, opEnd, this.pos, this.text.length, spec, comparison);
      if (end !== this.pos) {
        this.pos = end;
        rawValue = sliceOf(this.text, opEnd, end);
      }
    }
    let value = leading ?? rawValue;
    let flipped = negated;
    if (word === "is" && (comparison === ":" || comparison === "=")) {
      if (isNegatingWord(typed, comparison)) flipped = !negated;
      if (form === "plain") {
        const cutEnd = cutIsValueEnd(value, 0, value.length);
        if (cutEnd !== value.length) {
          this.pos -= value.length - cutEnd;
          value = cutIsValue(value, cutEnd);
        }
      }
    }
    const treatment =
      !this.withTreatment ||
      (spec?.alwaysSearchedOnEquals && (comparison === ":" || comparison === "="))
        ? SEARCHED
        : treatTerm(word, spec, comparison, value, form);
    return this.makeTerm(
      start,
      word,
      typed,
      comparison,
      value,
      form,
      quote,
      false,
      flipped,
      treatment,
    );
  }

  private nonWordTerm(start: number, negated: boolean, first: number): Term | null {
    const { text } = this;
    const pos = this.pos;

    // A lone `!` is a name word of nothing, which matches every name, as on Scryfall:
    // t:dragon date<2026-11-01 (! or t:legendary) gives its 428 cards. It ignores `!""`
    // (Nov 24, 2026; #620). With a bracket right after it, it is a name word that runs on
    // through it: there !( gives the 428 too, !(dragon the 151 of dragon, and
    // !(t:legendary) is refused (Nov 27, 2026; LOC-32).
    if (first === 33) {
      this.pos = pos + 1;
      if (this.pos < text.length && codeAt(text, this.pos) === 40) {
        this.pos = nameWordEnd(text, this.pos);
        const value = sliceOf(text, pos, this.pos);
        return this.makeTerm(start, "name", "", ":", value, "plain", '"', false, negated, SEARCHED);
      }
      const value = this.value(false);
      if (value === "" && this.valueForm === "quoted") {
        return this.skip(start, this.pos, "has no name after it");
      }
      return this.makeTerm(
        start,
        "name",
        "",
        ":",
        value,
        this.valueForm,
        this.valueQuote,
        true,
        negated,
        SEARCHED,
      );
    }

    const shorthand = shorthandAt(text, pos);
    if (shorthand !== undefined) {
      this.pos = pos + shorthand.typed.length;
      return this.makeTerm(
        start,
        shorthand.word,
        shorthand.typed,
        ":",
        shorthand.value,
        "plain",
        '"',
        false,
        negated,
        SEARCHED,
      );
    }

    // Nothing but quotes is no word, and nothing after a lone minus sign a name word of
    // nothing, negated, which matches no name.
    let value = this.value(false);
    if (value === "" && this.valueForm === "quoted") return this.skip(start, this.pos, "is empty");
    if (this.valueForm === "plain" && pos < text.length) {
      this.pos = nameWordEnd(text, pos, text.length, true);
      value = sliceOf(text, pos, this.pos);
    }
    return this.makeTerm(
      start,
      "name",
      "",
      ":",
      value,
      this.valueForm,
      this.valueQuote,
      false,
      negated,
      SEARCHED,
    );
  }

  // A value: in quotes, a pattern between slashes (where `patterns` allows one), or
  // everything up to the next space or bracket.
  private value(patterns: boolean): string {
    const { text } = this;
    const len = text.length;
    const start = this.pos;
    if (start >= len) {
      this.valueForm = "plain";
      return "";
    }
    const first = codeAt(text, start);
    if (first > 47 && first < 128) {
      let end = start + 1;
      while (end < len) {
        const c = codeAt(text, end);
        if (c > 41 && c < 128) {
          end += 1;
          continue;
        }
        if (c < 128 ? (CHAR_FLAGS[c]! & CHAR_PLAIN_END) !== 0 : isUnicodeSpace(c)) break;
        end += 1;
      }
      this.pos = end;
      this.valueForm = "plain";
      return sliceOf(text, start, end);
    }
    // The two kinds of quote mark, as Scryfall reads them (measured Nov 23, 2026,
    // research note §2, "Quote marks"): a value opened with any mark of a kind closes at
    // the next mark of the same kind, so `!“Lightning Bolt"` is an exact name and
    // `!'Urza's Saga'` ends after Urza. A mark of the other kind is part of the value,
    // and a mark no mark of its kind follows is part of a plain value: `'cause or bolt`
    // is `'cause` or `bolt`.
    if (first === 34 || first === 39 || first >= 8216) {
      if (first === 34 || first === 8220 || first === 8221) {
        let close = start + 1;
        while (close < len) {
          const code = codeAt(text, close);
          if (code > 34 && code < 8220) {
            close += 1;
            continue;
          }
          if (code === 34 || code === 8220 || code === 8221) break;
          close += 1;
        }
        // Unlike any other mark, a `"` with none of its kind after it runs to the end of
        // the text, which the writer and the display options module close (#165).
        if (close < len || first === 34) {
          if (close === len) this.openQuote = true;
          this.pos = close < len ? close + 1 : len;
          this.valueForm = "quoted";
          this.valueQuote = '"';
          return sliceOf(text, start + 1, close);
        }
      } else if (first === 39 || first === 8216 || first === 8217) {
        let close = start + 1;
        while (close < len) {
          const code = codeAt(text, close);
          if (code > 39 && code < 8216) {
            close += 1;
            continue;
          }
          if (code === 39 || code === 8216 || code === 8217) break;
          close += 1;
        }
        if (close < len) {
          this.pos = close + 1;
          this.valueForm = "quoted";
          this.valueQuote = "'";
          return sliceOf(text, start + 1, close);
        }
      }
    }
    if (patterns && first === 47) {
      // `\` escapes the next character, so `\/` doesn't end the pattern.
      for (let i = start + 1; i < len;) {
        const code = codeAt(text, i);
        if (code === 47) {
          this.pos = i + 1;
          this.valueForm = "regex";
          return sliceOf(text, start + 1, i);
        }
        i += code === 92 ? 2 : 1;
      }
    }
    if (isPlainEndCode(first)) {
      this.valueForm = "plain";
      return "";
    }
    let end = start + 1;
    while (end < len && !isPlainEndCode(codeAt(text, end))) end += 1;
    this.pos = end;
    this.valueForm = "plain";
    return sliceOf(text, start, end);
  }

  private skip(start: number, end: number, reason: string): null {
    const entry: Skipped = { text: sliceOf(this.text, start, end), span: { start, end }, reason };
    if (this.skipped === null) this.skipped = [entry];
    else this.skipped.push(entry);
    return null;
  }
}

// Parts joined into a group; a single part stands alone, and none makes nothing.
function group(join: Join, parts: Part[]): Part | null {
  if (parts.length <= 1) return parts[0] ?? null;
  const span = { start: parts[0]!.span.start, end: parts[parts.length - 1]!.span.end };
  return { type: "group", join, parts, negated: false, span };
}
