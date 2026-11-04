import { isNegatingWord, SHORTHANDS, type Join, type Part, type Term } from "./reader";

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
  if (SHORTHANDS.has(term.typed)) return minus + term.typed;
  const head = term.exact ? "!" : term.typed === "" ? "" : term.typed + term.comparison;
  return minus + head + writeValue(term.value, term.form);
}

function writeValue(value: string, form: Term["form"]): string {
  if (form === "quoted") return `"${value}"`;
  if (form === "regex") return `/${value}/`;
  return value;
}
