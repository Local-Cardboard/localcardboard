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
import { canonicalValue, isDisplayOption, isSwitchOption, readsComparisonAsName } from "./words";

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

export function displayOptionsOf(reading: SearchReading): DisplayOptions {
  // Each display option's last searched term, the one that counts. Every term of a
  // switch option (include:) counts instead.
  const counted = new Map<string, Term>();
  const unstocked: Term[] = [];
  const bracketed: Term[] = [];
  let extrasShown = false;
  for (const term of reading.terms) {
    if (!isDisplayOption(term.word) || readsComparisonAsName(term)) continue;
    if (term.comparison === ":" && isBracketed(reading, term)) bracketed.push(term);
    if (term.treatment.kind !== "searched") continue;
    const value = canonicalValue(term.word, term.value);
    if (isSwitchOption(term.word)) {
      if (value === "unstocked") unstocked.push(term);
      if (value === "extras") extrasShown = true;
    } else {
      counted.set(term.word, term);
      if (term.word === "unique" && value === "art") extrasShown = true;
    }
  }
  const valueOf = (word: string) => {
    const term = counted.get(word);
    return term && canonicalValue(word, term.value);
  };
  const order = valueOf("order") ?? "name";
  const undone = termsUnderMinus(reading.root);
  return {
    order,
    direction: (valueOf("direction") as Direction | undefined) ?? defaultDirection(order),
    prefer: valueOf("prefer"),
    unique: valueOf("unique") ?? "cards",
    unstockedShown: unstocked.some((term) => term.negated === undone.has(term)),
    extrasShown,
    replaced: reading.terms.filter(
      (term) => lastOneCounts(term) && counted.get(term.word) !== term,
    ),
    bracketed,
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
  return reading.brackets.some(
    ({ start, end }) => start <= term.span.start && term.span.end <= end,
  );
}

function listedValue(word: string, value: string): string {
  if (!isDisplayOption(word)) throw new Error(`${word}: is no display option`);
  const canonical = canonicalValue(word, value);
  if (canonical === undefined) throw new Error(`${word}:${value} is no listed value`);
  return canonical;
}

// The search with the display option set: its first term outside brackets rewritten,
// every other term for it deleted, or the term added at the end.
// @internal Tests set display options with it; no page does yet.
export function setDisplayOption(text: string, word: string, value: string): string {
  const canonical = listedValue(word, value);
  const reading = readSyntax(text);
  let first: SyntaxTerm | undefined;
  const doomed = new Set<SyntaxTerm>();
  for (const term of reading.terms) {
    if (!isFor(term, word, canonical)) continue;
    if (first === undefined && !isBracketed(reading, term)) first = term;
    else doomed.add(term);
  }
  if (!first) {
    const edited = edit(text, deletions(reading, doomed));
    return appendText(edited, unclosedOf(edited), `${word}:${canonical}`);
  }
  const typed = SHORTHANDS.has(first.typed) ? word : first.typed;
  const replacement = { span: first.span, text: `${typed}:${canonical}` };
  return edit(text, [replacement, ...deletions(reading, doomed)]);
}

// The search without the display option's terms, or without one value of a switch option.
// @internal Tests clear display options with it; no page does yet.
export function clearDisplayOption(text: string, word: string, value?: string): string {
  if (isSwitchOption(word) && value === undefined) {
    throw new Error(`clearing ${word}: needs the value to clear`);
  }
  const canonical = value === undefined ? undefined : listedValue(word, value);
  const reading = readSyntax(text);
  const doomed = new Set(reading.terms.filter((term) => isFor(term, word, canonical)));
  return edit(text, deletions(reading, doomed));
}

function isFor(term: SyntaxTerm, word: string, value: string | undefined): boolean {
  if (term.word !== word || readsComparisonAsName(term)) return false;
  return !isSwitchOption(word) || value === undefined || canonicalValue(word, term.value) === value;
}

interface Edit {
  span: Span;
  text: string;
}

function appendText(text: string, unclosed: string, termText: string): string {
  if (isBlank(text)) return termText;
  if (unclosed !== "") return `${text}${unclosed} ${termText}`;
  return isSpace(text.charAt(text.length - 1)) ? text + termText : `${text} ${termText}`;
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

// Applies the edits from the back, merging deletions that overlap.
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
  return merged.reduceRight(applyEdit, text);
}

// A space keeps an edit from running into the text beside it.
function applyEdit(text: string, { span, text: replacement }: Edit): string {
  const spaced =
    replacement === ""
      ? joins(text, span.start, span.end)
      : span.end < text.length && !endsPlainValue(text.charAt(span.end));
  const apart = replacement !== "" && /[A-Za-z0-9_\-\u2011]/.test(text.charAt(span.start - 1));
  const written = (apart ? " " : "") + replacement + (spaced ? " " : "");
  return text.slice(0, span.start) + written + text.slice(span.end);
}

function isSpace(char: string): boolean {
  return SPACE.test(char);
}

function isBlank(text: string): boolean {
  return /^[\s\u200b]*$/.test(text);
}

function endsPlainValue(char: string): boolean {
  return char === "(" || char === ")" || isSpace(char);
}

function joins(text: string, start: number, end: number): boolean {
  if (start === 0 || end >= text.length) return false;
  if (opensBracketAt(text, start - 1) || text.charAt(end) === ")") return false;
  return !isSpace(text.charAt(start - 1)) && !isSpace(text.charAt(end));
}

function opensBracketAt(text: string, index: number): boolean {
  return text.charAt(index) === "(" && unclosedOf(text, index + 1) !== unclosedOf(text, index);
}
