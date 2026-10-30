import { readAnyLength, type Part, type SearchReading, type Span, type Term } from "./reader";

// Writes parts back as search text. writeSearch writes a whole search from parts;
// setTerm, addTerm and removeTerm change one search word in the player's own text and
// leave the rest of it as typed, for M5's sort selector and in-stock switch (decision 73).

export function writeSearch(root: Part | null): string {
  return root ? writePart(root, undefined) : "";
}

function writePart(part: Part, parentJoin: "and" | "or" | undefined): string {
  if (part.type === "term") return writeTerm(part);
  const inner = part.parts
    .map((child) => writePart(child, part.join))
    .join(part.join === "or" ? " or " : " ");
  // "And" binds tighter than "or", so only an and-group inside an or-group goes without
  // brackets; everywhere else they keep the parts together as they were read.
  const bracketed =
    part.negated || (parentJoin !== undefined && !(part.join === "and" && parentJoin === "or"));
  return bracketed ? `${part.negated ? "-" : ""}(${inner})` : inner;
}

function writeTerm(term: Term): string {
  // `not:x` is itself negated, so it takes a minus sign only when the term isn't.
  const minus = term.negated !== (term.typed.toLowerCase() === "not") ? "-" : "";
  if (term.typed === "++" || term.typed === "@@") return minus + term.typed;
  const head = term.exact ? "!" : term.typed === "" ? "" : term.typed + term.comparison;
  return minus + head + writeValue(term.value, term.form);
}

function writeValue(value: string, form: Term["form"]): string {
  if (form === "quoted") return `"${value}"`;
  if (form === "regex") return `/${value}/`;
  return value;
}

// A new value: as it is when it reads back as one value, in quotes otherwise.
function newValue(value: string): string {
  if (/^[^\s()"/][^\s()"]*$/.test(value)) return value;
  if (value.includes('"')) throw new Error(`can't write a value with a quote in it: ${value}`);
  return `"${value}"`;
}

// Sets `word` (canonical, e.g. "order") to `value`: the first term for it takes the
// value, keeping the word as the player typed it, and any others go. Without one, the
// term is added at the end.
export function setTerm(text: string, word: string, value: string): string {
  const reading = readAnyLength(text);
  const [first, ...others] = reading.terms.filter((term) => term.word === word);
  if (!first) return append(reading, `${word}:${newValue(value)}`);
  const typed = first.typed === "++" || first.typed === "@@" ? word : first.typed;
  const replacement = { span: first.span, text: `${typed}${first.comparison}${newValue(value)}` };
  return edit(text, [replacement, ...deletions(reading, new Set(others))]);
}

// Adds `word:value` at the end, unless the search already has it.
export function addTerm(text: string, word: string, value: string): string {
  const reading = readAnyLength(text);
  const has = reading.terms.some((term) => matches(term, word, value));
  return has ? text : append(reading, `${word}:${newValue(value)}`);
}

// Removes every term for `word`, or only those with `value`, along with the "or" or
// spaces that joined each to its neighbours.
export function removeTerm(text: string, word: string, value?: string): string {
  const reading = readAnyLength(text);
  const doomed = reading.terms.filter((term) => matches(term, word, value));
  return edit(text, deletions(reading, new Set(doomed)));
}

function matches(term: Term, word: string, value?: string): boolean {
  return (
    term.word === word && (value === undefined || term.value.toLowerCase() === value.toLowerCase())
  );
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
function deletions(reading: SearchReading, doomed: Set<Term>): { span: Span; text: string }[] {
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

// Applies replacements of stretches of `text`, merging deletions that overlap.
function edit(text: string, edits: { span: Span; text: string }[]): string {
  const merged: { span: Span; text: string }[] = [];
  for (const next of [...edits].sort((a, b) => a.span.start - b.span.start)) {
    const last = merged.at(-1);
    if (last && last.text === "" && next.text === "" && next.span.start <= last.span.end) {
      last.span = { start: last.span.start, end: Math.max(last.span.end, next.span.end) };
    } else {
      merged.push({ span: { ...next.span }, text: next.text });
    }
  }
  return merged.reduceRight(
    (result, { span, text: replacement }) =>
      result.slice(0, span.start) + replacement + result.slice(span.end),
    text,
  );
}
