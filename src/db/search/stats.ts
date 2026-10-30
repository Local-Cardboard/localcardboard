import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { readValue } from "@/lib/search/read";
import type { Term } from "@/lib/search/reader";
import { readManaValue, readStatValue, type Stat } from "@/lib/search/stats";
import { operator } from "./compare";

// The mana value and stats words, as Scryfall matches them (research note §1.2, §1.4
// and §7): `mv` tests the whole card's mana value, so `!"Fire // Ice" mv=2` matches
// nothing; `pow`, `tou`, `pt` (their total) and `loy` test each face, so
// `!"Westvale Abbey" pow=9` matches its back, and a negated stat word rejects a card
// when any face matches. How the lookup columns read values that aren't numbers (*,
// 1+*, X, ?, ∞) is written beside their formula in src/db/schema.ts. The words module
// has already turned away any value these can't read.

export function statCondition(stat: Stat, term: Term): SQL {
  const value = readValue(readStatValue(term.value), "stat");
  // The number or the other stat on the same face, as in pow>tou.
  const against = value.kind === "stat" ? faceStat(value.stat) : sql`${value.number}::numeric`;
  const test = sql`${faceStat(stat)} ${operator(term.comparison)} ${against}`;
  return sql`EXISTS (SELECT 1 FROM unnest(${cardPrinting.facePower}, ${cardPrinting.faceToughness},
    ${cardPrinting.faceLoyalty}) AS face (pow, tou, loy) WHERE ${test})`;
}

export function manaValueCondition(term: Term): SQL {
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

// One face's stat; the total is null when either stat is.
function faceStat(stat: Stat): SQL {
  return stat === "pt" ? sql`(face.pow + face.tou)` : sql.raw(`face.${stat}`);
}
