import { sql, type SQL } from "drizzle-orm";
import { cardPrinting, cardSet } from "@/db/schema";
import type { Term } from "@/lib/search/reader";
import { NUMBER } from "@/lib/search/stats";
import { operator } from "./compare";
import { member, named, setsOf } from "./set-lookup";
import type { WordGroup } from "./word-group";

// Sets, collector numbers, set types and oracle IDs (#70), as Scryfall matches them
// (research note §1.6, §1.14 and §2). A word that reads the set reads it from the set
// table (decision 52), by the printing's set code.
export const setWords: WordGroup = {
  conditions: {
    s: setCodeCondition,
    cn: collectorNumberCondition,
    st: setTypeCondition,
    oracleid: oracleIdCondition,
  },
};

// `s:m11` finds the printings in that set, whatever its capitals. It takes the set's
// whole name, its name squashed and Scryfall's nicknames too, as `b:` and `g:` do
// (set-lookup.ts; Scryfall's s:zendikar finds zen's printings, and s:zendi nothing). A set code no printing has finds nothing, with no warning, as on
// Scryfall (`t:pest or s:zzz` finds the 8 Pests; all Oct 30, 2026).
export function setCodeCondition(term: Term): SQL {
  const byName = setsOf(term, sql`${member.code} = ${named.code}`);
  return sql`(${cardPrinting.setCode} = lower(${term.value}) OR ${byName})`;
}

// `cn` compares numbers when its value is a plain number, as Scryfall does (Oct 30,
// 2026; research note §2): a collector number's number is every digit in it, joined
// (s:unh cn=104 finds 104 and 104★, s:pjsc cn=20251 finds 2025-1), or 0 when it has
// none (!"Viscera Seer" s:sld cn>=0 finds VS). Any other value, or one in quotes,
// matches the whole collector number, whatever its capitals (s:unh cn:"104★" finds
// 104★ alone, s:pbro cn:"105S" finds 105s), and finds nothing with any other
// comparison (s:unh cn>="104" and s:unh cn>abc find nothing, with no warning). A
// plain number may have a minus sign or decimals, but not a plus sign: s:unh cn>-1
// finds the whole set, s:unh cn=5.0 finds 5, and s:unh cn=+5 nothing.
function collectorNumberCondition(term: Term): SQL {
  if (term.form === "plain" && NUMBER.test(term.value)) {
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

// `oracleid:` finds the card with that oracle ID, whatever its capitals. False for a
// printing with none (decision 47), through the oracle ID index.
function oracleIdCondition(term: Term): SQL {
  return sql`(${cardPrinting.oracleId} IS NOT NULL AND ${cardPrinting.oracleId} = ${term.value}::uuid)`;
}
