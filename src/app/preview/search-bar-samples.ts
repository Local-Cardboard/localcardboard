import type { Expr, FilterGroup } from "@/components/search-bar/filters";

// What the search bar's frames are filled with: stand-ins for the filters
// advanced search (not designed yet) would set, and the typed text from
// DESIGN.md § Known hard content.

const and = (...items: Expr[]): Expr => ({ joiner: "and", items });
const or = (...items: Expr[]): Expr => ({ joiner: "or", items });
const not = (expr: Expr): Expr => ({ not: expr });

export const FILTER_SETS: { key: string; label: string; filters: FilterGroup[] }[] = [
  {
    key: "simple",
    label: "Simple",
    filters: [
      { field: "Type", expr: "Creature", syntax: "t:creature" },
      { field: "Color", expr: "Green", syntax: "c:g" },
      { field: "Price", expr: "Under $5", syntax: "usd<5" },
    ],
  },
  {
    key: "and-or",
    label: "And / or",
    filters: [
      { field: "Type", expr: and("Creature", "Legendary"), syntax: "t:creature t:legendary" },
      { field: "Identity", expr: or("Green", "Black"), syntax: "(id:g or id:b)" },
      { field: "Mana value", expr: "3 or less", syntax: "mv<=3" },
      { field: "Legal in", expr: "Commander", syntax: "f:commander" },
      { field: "Price", expr: "Under $5", syntax: "usd<5" },
    ],
  },
  {
    // The stress test: nested AND / OR / NOT, an OR across two different fields
    // ("Any of"), long values, and fifteen rows.
    key: "stress",
    label: "Long and complex",
    filters: [
      {
        field: "Type",
        expr: and(or("Creature", "Planeswalker"), "Legendary", not("Human")),
        syntax: "(t:creature or t:planeswalker) t:legendary -t:human",
      },
      {
        field: "Identity",
        expr: or("Green", "Black", "Blue"),
        syntax: "(id:g or id:b or id:u)",
      },
      { field: "Color", expr: not("Colorless"), syntax: "-c:c" },
      { field: "Mana value", expr: and("2 or more", "5 or less"), syntax: "mv>=2 mv<=5" },
      {
        field: "Any of",
        expr: or("Power: 4 or more", "Toughness: 5 or more"),
        syntax: "(pow>=4 or tou>=5)",
      },
      {
        field: "Text",
        expr: and(or("“enters the battlefield”", "“whenever this attacks”"), not("“sacrifice”")),
        syntax: '(o:"enters the battlefield" or o:"whenever ~ attacks") -o:sacrifice',
      },
      { field: "Keyword", expr: "Trample", syntax: "kw:trample" },
      { field: "Rarity", expr: or("Rare", "Mythic"), syntax: "(r:rare or r:mythic)" },
      {
        field: "Set",
        expr: or(
          "Modern Horizons 3",
          "Outlaws of Thunder Junction",
          "Bloomburrow",
          "Duskmourn: House of Horror",
        ),
        syntax: "(s:mh3 or s:otj or s:blb or s:dsk)",
      },
      { field: "Legal in", expr: and("Commander", not("Modern")), syntax: "f:commander -f:modern" },
      { field: "Year", expr: "2020 or later", syntax: "year>=2020" },
      { field: "Finish", expr: "Foil", syntax: "is:foil" },
      { field: "Printing", expr: not("Reprint"), syntax: "-is:reprint" },
      { field: "Language", expr: "English", syntax: "lang:en" },
      { field: "Price", expr: and("$1 or more", "Under $20"), syntax: "usd>=1 usd<20" },
    ],
  },
];

/** A sample set's filters by key. */
export const filterSet = (key: string): FilterGroup[] =>
  FILTER_SETS.find((s) => s.key === key)?.filters ?? [];

/** The stress set as a player would type it. */
export const STRESS_SYNTAX = filterSet("stress")
  .map((f) => f.syntax)
  .join(" ");

export const TWO_FACED_NAME = "Garruk, Veiled Butcher // Garruk, Curse Breaker";

export const LONGEST_NAME =
  "Our Market Research Shows That Players Like Really Long Card Names So We Made this Card to Have the Absolute Longest Card Name Ever Elemental";
