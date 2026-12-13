import type { Part, SearchReading, Term } from "./reader";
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

function isBracketed(reading: SearchReading, term: Term): boolean {
  return reading.brackets.some(
    ({ start, end }) => start <= term.span.start && term.span.end <= end,
  );
}
