import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { readValue } from "@/lib/search/read";
import type { Term } from "@/lib/search/reader";
import { isStat, readManaValue, readStatValue, STAT_WORDS, type Stat } from "@/lib/search/stats";
import { operator } from "./compare";
import { frontTotal } from "./front-stats";
import type { WordGroup } from "./word-group";

// The mana value and stats words, as Scryfall matches them (research note §1.2, §1.4,
// §7, and §2 "One stat against another"): `mv` tests the whole card's mana value, so
// `!"Fire // Ice" mv=2` matches nothing; `pow`, `tou` and `loy` test each face, so
// `!"Westvale Abbey" pow=9` matches its back, and `pt` (their total) the front face
// alone, so `!"Westvale Abbey" pt=16` matches nothing. One stat against another tests
// every pair of faces: `pow>tou` finds Akki Lavarunner (1/1, flipped 2/2). A negated
// stat word rejects a card when any face, or pair, matches. How the lookup columns read
// values that aren't numbers (*, 1+*, X, ?, ∞) is written beside their formula in
// src/db/schema.ts. The words module has already turned away any value these can't read.
export const statWords: WordGroup = {
  conditions: {
    mv: manaValueCondition,
    ...Object.fromEntries(
      Object.keys(STAT_WORDS)
        .filter(isStat)
        .map((stat) => [stat, (term: Term) => statCondition(stat, term)]),
    ),
  },
};

function statCondition(stat: Stat, term: Term): SQL {
  const value = readValue(readStatValue(term.value, stat), "stat");
  const compare = operator(term.comparison);
  if (value.kind === "number") {
    return sql`EXISTS (SELECT 1 FROM unnest(${statsOf(stat)}) AS one (stat)
      WHERE one.stat ${compare} ${value.number}::numeric)`;
  }
  return sql`EXISTS (SELECT 1 FROM unnest(${statsOf(stat)}) AS one (stat),
    unnest(${statsOf(value.stat)}) AS other (stat) WHERE one.stat ${compare} other.stat)`;
}

// A stat's values on a card: power, toughness or loyalty for the card and each face,
// or pt, one value, the front face's total (front-stats.ts); null where there is none.
function statsOf(stat: Stat): SQL {
  if (stat === "pow") return sql`${cardPrinting.facePower}`;
  if (stat === "tou") return sql`${cardPrinting.faceToughness}`;
  if (stat === "loy") return sql`${cardPrinting.faceLoyalty}`;
  return sql`ARRAY[${frontTotal}]`;
}

function manaValueCondition(term: Term): SQL {
  const value = readValue(readManaValue(term.value, term.comparison), "mana value");
  const test =
    value.kind === "number"
      ? sql`face.mv ${operator(term.comparison)} ${value.number}::numeric`
      : parityTest(term.comparison === "!=", value.kind);
  return sql`EXISTS (SELECT 1 FROM unnest(${cardPrinting.faceManaValue}) AS face (mv) WHERE ${test})`;
}

// mv:even, mv=odd and mv!=even. A half is neither even nor odd, so mv!=even finds it.
function parityTest(negated: boolean, parity: "even" | "odd"): SQL {
  const remainder = sql.raw(parity === "even" ? "0" : "1");
  const equals = operator(negated ? "!=" : "=");
  return sql`mod(face.mv, 2) ${equals} ${remainder}`;
}
