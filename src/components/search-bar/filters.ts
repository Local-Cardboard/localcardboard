// What the search bar is told about the filters set in advanced search,
// written the way a player reads them (DESIGN.md, decisions log, Nov 9, 2026).

/** A value ("Legendary"), a negation, or values joined by and / or; these nest. */
export type Expr = string | { not: Expr } | { joiner: "and" | "or"; items: Expr[] };

/** One row of the ledger: a field and what it's filtered to. "Type: Creature AND Legendary". */
export interface FilterGroup {
  /** "Type", "Mana value"; "Any of" when an OR joins two different fields. */
  field: string;
  expr: Expr;
  /** Scryfall's words for it, which is what the search runs. Also the row's key. */
  syntax: string;
}
