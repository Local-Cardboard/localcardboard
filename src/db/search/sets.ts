import { sql, type SQL } from "drizzle-orm";
import { cardPrinting, cardSet } from "@/db/schema";
import type { Term } from "@/lib/search/reader";
import { operator } from "./compare";

// The set, rarity, format and date words (#40, built in five parts: #70 to #74), as
// Scryfall matches them (research note §1.5–§1.7, §1.11, §1.14 and §2). A word that
// reads the set (its type, block, parent or release date) reads it from the set table
// (decision 52), by the printing's set code. The words module has already turned away
// any value or comparison these can't take. Each part keeps to its own section below,
// and adds its words to SET_WORD_CONDITIONS in its own place.

export function setWordCondition(term: Term): SQL | undefined {
  return SET_WORD_CONDITIONS[term.word]?.(term);
}

const SET_WORD_CONDITIONS: Record<string, (term: Term) => SQL> = {
  // Sets, collector numbers, set types and oracle IDs (#70)
  s: setCodeCondition,
  cn: collectorNumberCondition,
  st: setTypeCondition,
  oracleid: oracleIdCondition,

  // Blocks and set groups (#71)

  // Rarity and EDHREC rank (#72)
  r: rarityCondition,
  edhrec: edhrecRankCondition,

  // Formats and games (#73)

  // Dates (#74)
};

// ---- Sets, collector numbers, set types and oracle IDs (#70) ----

// `s:m11` finds the printings in that set, whatever its capitals. A set code no
// printing has finds nothing, with no warning, as on Scryfall (`t:pest or s:zzz`
// finds the 8 Pests; Oct 30, 2026).
function setCodeCondition(term: Term): SQL {
  return sql`${cardPrinting.setCode} = lower(${term.value})`;
}

// `cn` compares numbers when its value is a plain number, as Scryfall does (Oct 30,
// 2026; research note §2): a collector number's number is every digit in it, joined
// (s:unh cn=104 finds 104 and 104★, s:pjsc cn=20251 finds 2025-1), or 0 when it has
// none (!"Viscera Seer" s:sld cn>=0 finds VS). Any other value, or one in quotes,
// matches the whole collector number, whatever its capitals (s:unh cn:"104★" finds
// 104★ alone, s:pbro cn:"105S" finds 105s), and finds nothing with any other
// comparison (s:unh cn>="104" and s:unh cn>abc find nothing, with no warning).
function collectorNumberCondition(term: Term): SQL {
  if (term.form === "plain" && /^\d+$/.test(term.value)) {
    return sql`${collectorNumberValue} ${operator(term.comparison)} ${term.value}::numeric`;
  }
  if (term.comparison !== ":" && term.comparison !== "=") return sql`false`;
  return sql`lower(${cardPrinting.collectorNumber}) = lower(${term.value})`;
}

const collectorNumberValue = sql`coalesce(nullif(regexp_replace(${cardPrinting.collectorNumber}, '[^0-9]', '', 'g'), '')::numeric, 0)`;

// `st:core` finds the printings whose set has that set type, with or without its
// underscores (Scryfall's st:dueldeck finds what st:duel_deck does; Oct 30, 2026). A
// printing whose set the set table doesn't list has no set type.
function setTypeCondition(term: Term): SQL {
  const wanted = sql`replace(lower(${term.value}), '_', '')`;
  return sql`EXISTS (SELECT FROM ${cardSet} WHERE ${cardSet.code} = ${cardPrinting.setCode}
    AND replace(${cardSet.setType}, '_', '') = ${wanted})`;
}

// `oracleid:` finds the card with that oracle ID, whatever its capitals.
function oracleIdCondition(term: Term): SQL {
  return sql`${cardPrinting.oracleId} = ${term.value}::uuid`;
}

// ---- Blocks and set groups (#71) ----

// ---- Rarity and EDHREC rank (#72) ----

// Scryfall's rarities in the order r> and r< compare them: special between rare and
// mythic, and bonus above mythic (r>rare r<mythic finds the 358 special printings, r>mythic
// the 9 bonus ones; Oct 30, 2026; research note §2). Each also goes by its first letter.
const RARITIES = ["common", "uncommon", "rare", "special", "mythic", "bonus"];

// `r>=r` finds the printings whose rarity compares so with the one named. The words
// module has already turned away a rarity Scryfall doesn't have.
function rarityCondition(term: Term): SQL {
  const typed = term.value.toLowerCase();
  const named = RARITIES.findIndex((rarity) => rarity === typed || rarity[0] === typed);
  const wanted = RARITIES.filter((_, index) => compares(index, term.comparison, named));
  if (wanted.length === 0) return sql`false`;
  return sql`${cardPrinting.rarity} IN (${sql.join(
    wanted.map((rarity) => sql`${rarity}`),
    sql`, `,
  )})`;
}

function compares(a: number, comparison: Term["comparison"], b: number): boolean {
  switch (comparison) {
    case ":":
    case "=":
      return a === b;
    case "!=":
      return a !== b;
    case "<":
      return a < b;
    case "<=":
      return a <= b;
    case ">":
      return a > b;
    case ">=":
      return a >= b;
  }
}

// `edhrec<100` compares the printing's EDHREC rank (1 is the most played). A card
// without one, a basic land among them, matches no comparison, though a minus sign
// still rejects nothing: Scryfall's !"Plains" edhrec>=0 finds nothing, and
// !"Plains" -edhrec<1 finds Plains (Oct 30, 2026).
function edhrecRankCondition(term: Term): SQL {
  return sql`coalesce(${cardPrinting.edhrecRank} ${operator(term.comparison)} ${term.value}::numeric, false)`;
}

// ---- Formats and games (#73) ----

// ---- Dates (#74) ----
