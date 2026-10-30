import { sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { cardPrinting, cardSet } from "@/db/schema";
import type { Term } from "@/lib/search/reader";
import { canonicalValue } from "@/lib/search/words";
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
  b: blockCondition,
  g: setGroupCondition,

  // Rarity and EDHREC rank (#72)
  r: rarityCondition,
  edhrec: edhrecRankCondition,

  // Formats and games (#73)
  f: (term) => legalityCondition(term, ["legal", "restricted"]),
  banned: (term) => legalityCondition(term, ["banned"]),
  restricted: (term) => legalityCondition(term, ["restricted"]),
  game: gameCondition,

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

// `b:` and `g:` name a set by its code or its name, whatever its capitals, as on
// Scryfall (b:"rise of the eldrazi" works as b:roe; Oct 30, 2026). A set the set list
// doesn't have finds nothing, with no warning (b:zzz and g:zzz on Scryfall).

// `b:wwk` finds the printings of every set in Worldwake's block. A set in no block
// stands for itself and its parent, but not its children, as on Scryfall (b:pecl finds
// pecl and ecl, b:ecl ecl alone; Oct 30, 2026).
function blockCondition(term: Term): SQL {
  return setsOf(
    term,
    sql`${member.blockCode} = ${named.blockCode}
      OR (${named.blockCode} IS NULL AND ${member.code} IN (${named.code}, ${named.parentSetCode}))`,
  );
}

// `g:ecc` finds the set, its parent, its siblings and its children: ecl, pecl, aecl,
// tecl, tecc and ecc on Scryfall (Oct 30, 2026), but neither a grandchild (g:ecl leaves
// out tecc) nor a grandparent (g:tecc leaves out ecl).
function setGroupCondition(term: Term): SQL {
  return setsOf(
    term,
    sql`${member.code} IN (${named.code}, ${named.parentSetCode})
      OR ${member.parentSetCode} IN (${named.code}, ${named.parentSetCode})`,
  );
}

const named = alias(cardSet, "named");
const member = alias(cardSet, "member");

// The printings whose set is a `member` that `related` ties to the set `term` names.
function setsOf(term: Term, related: SQL): SQL {
  return sql`${cardPrinting.setCode} IN (SELECT ${member.code} FROM ${cardSet} AS member JOIN ${cardSet} AS named
    ON ${named.code} = lower(${term.value}) OR lower(${named.name}) = lower(${term.value})
    WHERE ${related})`;
}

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

// `f:modern` finds the printings legal in Modern, a card restricted there counting as
// legal (Scryfall's !"Sol Ring" f:vintage finds it; Oct 30, 2026); `banned:` and
// `restricted:` those banned or restricted there. The format may be one of Scryfall's
// shortcuts (f:edh is f:commander), which the words module has already checked.
function legalityCondition(term: Term, legalities: string[]): SQL {
  const format = canonicalValue(term.word, term.value) ?? term.value;
  return sql`${cardPrinting.legalities}->>${format} IN (${sql.join(
    legalities.map((legality) => sql`${legality}`),
    sql`, `,
  )})`;
}

// `game:arena` finds the paper printings that are also on Arena: we keep no other
// printings (decision 31).
function gameCondition(term: Term): SQL {
  return sql`${cardPrinting.games} ? ${term.value.toLowerCase()}`;
}

// ---- Dates (#74) ----
