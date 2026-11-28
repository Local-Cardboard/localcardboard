import { isNegatingWord, readSyntax, SHORTHANDS, type Join, type Part, type Term } from "./reader";
import { startsWithOf } from "./string-methods";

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
  const bare = writeBare(term);
  // A term that starts with a hyphen with no hyphen after it was read after a
  // non-breaking hyphen's minus sign, the one that doesn't pair with it into an em dash
  // (LOC-27): `‑-blex` is the name word -blex, negated.
  const sign = startsWithOf(bare, "-") && !startsWithOf(bare, "--") ? "‑" : "-";
  const minus = term.negated !== isNegatingWord(term.typed) ? sign : "";
  const text = minus + bare;
  // After a minus sign the reader reads some text as it reads it nowhere else (`-or` is
  // the name word or, `-cn:8a` collector number 8a), and a minus sign before brackets
  // can undo that one: `-(-or)`. A minus sign before a term that starts with `--` would
  // make it longer, not negated, so that one goes in brackets: `-(--a)`. Written bare,
  // such a term reads as something else, so it's written as it can only have been typed.
  if (readsBackAs(text, term)) return text;
  return minus === "" ? `-(${sign}${bare})` : `-(${bare})`;
}

function writeBare(term: Term): string {
  if (SHORTHANDS.has(term.typed)) return term.typed;
  const head = term.exact ? "!" : term.typed === "" ? "" : term.typed + term.comparison;
  return head + writeValue(term);
}

// Whether the text reads back as the term: as a term with the same word, typed word,
// comparison, value, form, exactness and negation. Its treatment follows from these.
function readsBackAs(text: string, term: Term): boolean {
  const { root } = readSyntax(text);
  return (
    root?.type === "term" &&
    root.word === term.word &&
    root.typed === term.typed &&
    root.comparison === term.comparison &&
    root.value === term.value &&
    root.form === term.form &&
    root.exact === term.exact &&
    root.negated === term.negated
  );
}

function writeValue(term: Term): string {
  if (term.form === "quoted") return `${term.quote}${term.value}${term.quote}`;
  if (term.form === "regex") return `/${term.value}/`;
  return term.value;
}
