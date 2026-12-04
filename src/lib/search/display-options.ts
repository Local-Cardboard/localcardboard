import {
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
import {
  canonicalValue,
  isDisplayOption,
  isSwitchOption,
  readsComparisonAsName,
  searchWords,
} from "./words";

export type Direction = "asc" | "desc";

export interface DisplayOptions {
  order: string;
  direction: Direction;
  prefer: string | undefined;
  unique: string;
  unstockedShown: boolean;
  // Whether extras are shown (decision 55): by include:extras, wherever it sits, or by
  // unique:art, as Scryfall's are (Nov 2, 2026, #139), even one a later unique:
  // replaces (Ronny, Nov 2: t:pest unique:art unique:prints gives 23 there). Scryfall
  // reads -include:extras as include:extras, with no warning (Oct 30, 2026).
  extrasShown: boolean;
  replaced: readonly Term[];
  // The display option terms inside brackets, in the order of the text, which refuse
  // the whole search, as on Scryfall: at any depth, negated or not, whatever the value,
  // by an alias or shorthand too (`sort:`, `++`). Not one typed with another comparison
  // than :, which Scryfall doesn't read as one (Nov 2, 2026), nor cheapest:, a test of
  // the printing.
  bracketed: readonly Term[];
}

const DEFAULT_DIRECTIONS: Record<string, Direction> = {
  name: "asc",
  cmc: "asc",
  released: "desc",
  power: "asc",
  toughness: "asc",
  edhrec: "asc",
  rarity: "desc",
  set: "asc",
  artist: "asc",
  penny: "asc",
  spoiled: "desc",
  color: "asc",
  usd: "desc",
  shopprice: "asc",
};

export function defaultDirection(order: string): Direction {
  const direction = Object.hasOwn(DEFAULT_DIRECTIONS, order)
    ? DEFAULT_DIRECTIONS[order]
    : undefined;
  if (!direction) throw new Error(`order:${order} has no direction`);
  return direction;
}

function spellingPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll("-", "[-\\u2011]");
}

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

const NO_TERMS: readonly Term[] = [];
Object.freeze(NO_TERMS);

export function displayOptionsOf(reading: SearchReading): DisplayOptions {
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
    if (!info || readsComparisonAsName(term)) continue;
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
    !isSwitchOption(term.word) &&
    isDisplayOption(term.word) &&
    term.treatment.kind === "searched" &&
    !readsComparisonAsName(term)
  );
}

// The part without its display option terms, which match no printing themselves; null
// when nothing is left. Display options alone leave nothing to search, as on Scryfall,
// which answers each with "All of your terms were ignored." (Nov 2, 2026).
export function withoutDisplayOptions(part: Part | null): Part | null {
  if (!part) return null;
  if (part.type === "term") {
    return isDisplayOption(part.word) && !readsComparisonAsName(part) ? null : part;
  }
  const parts = part.parts.map(withoutDisplayOptions).filter((kept) => kept !== null);
  return parts.length > 0 ? { ...part, parts } : null;
}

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

function mayOpenQuoteOrPattern(text: string, end: number): boolean {
  for (let i = 0; i < end; i += 1) {
    const code = codeAt(text, i);
    if (code === 39 || code === 47 || code >= 8216) return true;
  }
  return false;
}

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

function syntaxOf(text: string): SyntaxReading {
  if (text === lastSyntaxText) return lastSyntaxReading;
  const reading = text === olderSyntaxText ? olderSyntaxReading : readSyntax(text);
  olderSyntaxText = lastSyntaxText;
  olderSyntaxReading = lastSyntaxReading;
  lastSyntaxText = text;
  lastSyntaxReading = reading;
  return reading;
}

let lastSyntaxText = "";
let lastSyntaxReading = readSyntax("");
let olderSyntaxText = "";
let olderSyntaxReading = lastSyntaxReading;

function isFor(
  term: SyntaxTerm,
  word: string,
  info: DisplayOptionInfo | undefined,
  value: string | undefined,
): boolean {
  if (term.word !== word || readsComparisonAsName(term)) return false;
  if (!info?.switches || value === undefined) return true;
  return (info.fastValues.get(term.value)?.canonical ?? canonicalValue(word, term.value)) === value;
}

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

function goes(part: SyntaxPart, doomed: Set<SyntaxTerm>): boolean {
  return part.type === "term" ? doomed.has(part) : part.parts.every((child) => goes(child, doomed));
}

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

function opensBracketAt(text: string, index: number): boolean {
  return codeAt(text, index) === 40 && unclosedOf(text, index + 1) !== unclosedOf(text, index);
}
