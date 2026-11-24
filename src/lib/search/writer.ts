import {
  isNegatingWord,
  readAnyLength,
  SHORTHANDS,
  type Join,
  type Part,
  type Term,
} from "./reader";

// Writes a whole search from its parts. Changing one display option in the player's own
// text, leaving the rest as typed, is the display options module's
// (src/lib/search/display-options.ts).

export function writeSearch(root: Part | null): string {
  return root ? writePart(root, undefined) : "";
}

function writePart(part: Part, parentJoin: Join | undefined): string {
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
  const minus = term.negated !== isNegatingWord(term.typed) ? "-" : "";
  const text = minus + writeBare(term);
  // After a minus sign the reader reads some text as it reads it nowhere else (`-or` is
  // the name word or, `-cn:8a` collector number 8a), and a minus sign before brackets
  // can undo that one: `-(-or)`. Written bare, such a term reads as something else, so
  // it's written as it can only have been typed.
  if (minus !== "" || readsBackAs(text, term)) return text;
  return `-(-${text})`;
}

function writeBare(term: Term): string {
  if (SHORTHANDS.has(term.typed)) return term.typed;
  const head = term.exact ? "!" : term.typed === "" ? "" : term.typed + term.comparison;
  return head + writeValue(term);
}

function readsBackAs(text: string, term: Term): boolean {
  const { root } = readAnyLength(text);
  return root?.type === "term" && TERM_FIELDS.every((field) => root[field] === term[field]);
}

// What a term reads as; its treatment follows from these.
const TERM_FIELDS = [
  "word",
  "typed",
  "comparison",
  "value",
  "form",
  "quote",
  "exact",
  "negated",
] as const;

// A quoted value in its own kind of quote mark: which marks close it, and which plain
// values before it start a quote, depend on the kind.
function writeValue({ value, form, quote }: Term): string {
  if (form === "quoted") return `${quote}${value}${quote}`;
  if (form === "regex") return `/${value}/`;
  return value;
}
