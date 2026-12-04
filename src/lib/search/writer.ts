import { isNegatingWord, readSyntax, SHORTHANDS, type Join, type Part, type Term } from "./reader";
import { startsWithOf } from "./string-methods";

export function writeSearch(root: Part | null): string {
  return root ? writePart(root, undefined) : "";
}

function writePart(part: Part, parentJoin: Join | undefined): string {
  if (part.type === "term") return writeTerm(part);
  const inner = part.parts
    .map((child) => writePart(child, part.join))
    .join(part.join === "or" ? " or " : " ");
  const bracketed =
    part.negated || (parentJoin !== undefined && !(part.join === "and" && parentJoin === "or"));
  return bracketed ? `${part.negated ? "-" : ""}(${inner})` : inner;
}

function writeTerm(term: Term): string {
  const bare = writeBare(term);
  const sign = startsWithOf(bare, "-") && !startsWithOf(bare, "--") ? "‑" : "-";
  const minus = term.negated !== isNegatingWord(term.typed, term.comparison) ? sign : "";
  const text = minus + bare;
  if (readsBackAs(text, term)) return text;
  return minus === "" ? `-(${sign}${bare})` : `-(${bare})`;
}

function writeBare(term: Term): string {
  if (SHORTHANDS.has(term.typed)) return term.typed;
  const head = term.exact ? "!" : term.typed === "" ? "" : term.typed + term.comparison;
  return head + writeValue(term);
}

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
