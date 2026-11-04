import { readAnyLength, type Part, type SearchReading, type Term } from "./reader";
import { canonicalValue, isDisplayOption } from "./words";

// The display options in a search text (spec #174): the search words that change how
// results are shown, not which cards match (GLOSSARY.md, "Display option"). Beside the
// reader and writer, and like them with no database, so the search page's controls
// (M5) read them in the browser as the search engine does on the server.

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
  // it sits, after an `or` too. -include:unstocked is off.
  unstockedShown: boolean;
  // Whether extras are shown (decision 59): by include:extras, wherever it sits, or by
  // unique:art, as Scryfall's are (Nov 2, 2026, #139), even one a later unique:
  // replaces (Ronny, Nov 2: t:pest unique:art unique:prints gives 23 there). Scryfall
  // reads -include:extras as include:extras, with no warning (Oct 30, 2026).
  extrasShown: boolean;
  // The display option terms a later one of the same word replaces, in the order of the
  // text: search ignores them with a warning, where Scryfall ignores them with none
  // (Nov 2, 2026; #136, #138, #140).
  replaced: Term[];
  // The display option terms inside brackets, in the order of the text, which refuse
  // the whole search, as on Scryfall: at any depth, negated or not, whatever the value,
  // by an alias or shorthand too (`sort:`, `++`). Not one typed with another comparison
  // than :, which Scryfall doesn't read as one (Nov 2, 2026), nor cheapest:, a test of
  // the printing.
  bracketed: Term[];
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
  const reading = readAnyLength(text);
  // Each word's last term, the one that counts.
  const counted = new Map<string, Term>();
  for (const term of reading.terms.filter(lastOneCounts)) counted.set(term.word, term);
  const value = (word: string) => {
    const term = counted.get(word);
    return term && canonicalValue(word, term.value);
  };
  const order = value("order") ?? "name";
  const uniqueArt = reading.terms.some(
    (term) =>
      lastOneCounts(term) &&
      term.word === "unique" &&
      canonicalValue("unique", term.value) === "art",
  );
  return {
    order,
    direction: (value("direction") as Direction | undefined) ?? defaultDirection(order),
    prefer: value("prefer"),
    unique: value("unique") ?? "cards",
    unstockedShown: includes(reading, "unstocked").some((term) => !term.negated),
    extrasShown: includes(reading, "extras").length > 0 || uniqueArt,
    replaced: reading.terms.filter(
      (term) => lastOneCounts(term) && counted.get(term.word) !== term,
    ),
    bracketed: reading.terms.filter(
      (term) => isDisplayOption(term.word) && term.comparison === ":" && isBracketed(reading, term),
    ),
  };
}

// Whether the term is a searched display option of which the last one counts: each but
// include:, whose switches each count, wherever they sit, with a minus sign or without,
// as on Scryfall (#136, #138, #140). An ignored one counts for nothing.
function lastOneCounts(term: Term): boolean {
  return (
    term.word !== "include" && isDisplayOption(term.word) && term.treatment.kind === "searched"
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

// The search's include: terms with the value, by any of its spellings, with a minus
// sign or without.
function includes(reading: SearchReading, value: string): Term[] {
  return reading.terms.filter(
    (term) =>
      term.word === "include" &&
      term.treatment.kind === "searched" &&
      canonicalValue("include", term.value) === value,
  );
}

function isBracketed(reading: SearchReading, term: Term): boolean {
  return reading.brackets.some(
    ({ start, end }) => start <= term.span.start && term.span.end <= end,
  );
}
