import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import type { Comparison, Term } from "@/lib/search/reader";
import { readManaValue, readStatValue, type Stat } from "@/lib/search/stats";

// The mana value and stats words, as Scryfall matches them (research note §1.2, §1.4
// and §7): `mv` tests the whole card's mana value, so `!"Fire // Ice" mv=2` matches
// nothing; `pow`, `tou`, `pt` (their total), `loy` and `def` test each face, so
// `!"Westvale Abbey" pow=9` matches its back, and a negated stat word rejects a card
// when any face matches. How the lookup columns read values that aren't numbers (*,
// 1+*, X, ?, ∞) is written beside their formula in src/db/schema.ts. The words module
// has already turned away any value these can't read.
//
// Scryfall itself doesn't know `def`: it ignores def=4 with a warning, and def>=5
// matches nothing (research note q41, q42; Oct 30, 2026). Ours compares defense like
// the other stats.

export function statCondition(term: Term): SQL {
  if (term.word === "mv") return manaValueCondition(term);
  const value = read(readStatValue(term.value));
  const other = value.kind === "stat" ? faceStat(value.stat) : sql`${value.number}::numeric`;
  const test = sql`${faceStat(term.word as Stat)} ${operator(term.comparison)} ${other}`;
  return sql`EXISTS (SELECT 1 FROM unnest(${cardPrinting.facePower}, ${cardPrinting.faceToughness},
    ${cardPrinting.faceLoyalty}, ${cardPrinting.faceDefense}) AS face (pow, tou, loy, def)
    WHERE ${test})`;
}

function manaValueCondition(term: Term): SQL {
  const value = read(readManaValue(term.value, term.comparison));
  const test =
    value.kind === "number"
      ? sql`face.mv ${operator(term.comparison)} ${value.number}::numeric`
      : // A half is neither even nor odd, so mv!=even finds it.
        sql`mod(face.mv, 2) ${operator(term.comparison === "!=" ? "!=" : "=")} ${sql.raw(value.kind === "even" ? "0" : "1")}`;
  return sql`EXISTS (SELECT 1 FROM unnest(${cardPrinting.faceManaValue}) AS face (mv) WHERE ${test})`;
}

// One face's stat; the total is null when either stat is.
function faceStat(stat: Stat): SQL {
  return stat === "pt" ? sql`(face.pow + face.tou)` : sql.raw(`face.${stat}`);
}

function operator(comparison: Comparison): SQL {
  return sql.raw(comparison === ":" ? "=" : comparison === "!=" ? "<>" : comparison);
}

function read<T>(result: { ok: true; value: T } | { ok: false; problem: string }): T {
  if (!result.ok) throw new Error(`search has no stat condition: ${result.problem}`);
  return result.value;
}
