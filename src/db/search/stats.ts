import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { readValue } from "@/lib/search/read";
import type { Comparison, Term } from "@/lib/search/reader";
import {
  isStat,
  readManaValue,
  readNumberValue,
  readStatValue,
  STAT_WORDS,
  type Side,
  type Stat,
  type StatValue,
} from "@/lib/search/stats";
import { operator } from "./compare";
import { frontTotal } from "./front-stats";
import type { WordGroup } from "./word-group";

// The mana value and stats words, as Scryfall matches them (research note §1.2, §1.4,
// §7, and §2 "One stat against another"): `mv` tests the whole card's mana value, so
// `!"Fire // Ice" mv=2` matches nothing; `pow`, `tou` and `loy` test each face, so
// `!"Westvale Abbey" pow=9` matches its back, and `pt` (their total) the front face
// alone, so `!"Westvale Abbey" pt=16` matches nothing. One stat against another tests
// every pair of faces: `pow>tou` finds Akki Lavarunner (1/1, flipped 2/2); one against
// the mana value too, either way round, so `pow>mv` and `mv<pow` find Delver of Secrets
// (mana value 1, 1/1, back 3/2; Nov 23, 2026). A negated stat word rejects a card when
// any face, or pair, matches. How the lookup columns read values that aren't numbers
// (*, 1+*, X, ?, ∞) is written beside their formula in src/db/schema.ts.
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
  return sideCondition(stat, value, term.comparison);
}

function sideCondition(side: Side, value: StatValue, comparison: Comparison): SQL {
  const faceMeets = compared(sql`one.stat`, comparison, value);
  return sql`EXISTS (SELECT 1 FROM unnest(${valuesOf(side)}) AS one (stat) WHERE ${faceMeets})`;
}

// A number word's value, as the words module has checked it: a number, or a stat or the
// mana value (readNumberValue).
export function numberValue(term: Term): StatValue {
  return readValue(readNumberValue(term.value), "number");
}

// `left` against a number word's value: against a stat, met when it meets any face's
// value of it, read through cardPrinting (usd>tou: the printing's price against each
// face's toughness), and never null.
export function compared(left: SQLWrapper, comparison: Comparison, value: StatValue): SQL {
  const compare = operator(comparison);
  if (value.kind === "number") return sql`${left} ${compare} ${value.number}::numeric`;
  return sql`(${left} ${compare} ANY(${valuesOf(value.stat)})) IS TRUE`;
}

// A side's values on a card: power, toughness or loyalty for the card and each face;
// pt, one value, the front face's total (front-stats.ts); the mana value, the card's
// own, or each side's for a reversible card. Null where there is none.
function valuesOf(side: Side): SQL {
  if (side === "pow") return sql`${cardPrinting.facePower}`;
  if (side === "tou") return sql`${cardPrinting.faceToughness}`;
  if (side === "loy") return sql`${cardPrinting.faceLoyalty}`;
  if (side === "mv") return sql`${cardPrinting.faceManaValue}`;
  return sql`ARRAY[${frontTotal}]`;
}

function manaValueCondition(term: Term): SQL {
  const value = readValue(readManaValue(term.value, term.comparison), "mana value");
  if (value.kind === "number" || value.kind === "stat") {
    return sideCondition("mv", value, term.comparison);
  }
  const test = parityTest(term.comparison === "!=", value.kind);
  return sql`EXISTS (SELECT 1 FROM unnest(${cardPrinting.faceManaValue}) AS face (mv) WHERE ${test})`;
}

// mv:even, mv=odd and mv!=even. A half is neither even nor odd, so mv!=even finds it.
function parityTest(negated: boolean, parity: "even" | "odd"): SQL {
  const remainder = sql.raw(parity === "even" ? "0" : "1");
  const equals = operator(negated ? "!=" : "=");
  return sql`mod(face.mv, 2) ${equals} ${remainder}`;
}
