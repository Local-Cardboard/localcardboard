import { sql, type SQL } from "drizzle-orm";
import { escapesAsRead, foldAeLigature } from "@/db/fold";
import { cardPrinting, cardSet } from "@/db/schema";
import type { Term } from "@/lib/search/reader";
import { readValue } from "@/lib/search/read";
import { readNumberValue, type StatValue } from "@/lib/search/stats";
import { canonicalValue, setsNamed, valueAsRead } from "@/lib/search/words";
import { compared } from "./compare";
import {
  isCurrent,
  member,
  named,
  setLookupValue,
  setsOf,
  setTypeIs,
  squashedName,
} from "./set-lookup";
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

function setCodeCondition(term: Term): SQL {
  return setsNamedBy(readValue(setsNamed(term.value), "s"));
}

const setValueAsRead = (typed: string): string => foldAeLigature(valueAsRead("s", typed));

// The printings in any of these sets of an s: value, each read without the marks s:
// drops, whatever its capitals: by its code, its name squashed or one of Scryfall's
// nicknames, as `b:` and `g:` name one (set-lookup.ts; Scryfall's s:zendikar finds zen's
// printings, and s:zendi nothing). A set code no printing has finds nothing, with no
// warning, as on Scryfall (`t:pest or s:zzz` finds the 8 Pests; all Oct 30, 2026). Each
// way of naming a set is one list, compared once (LOC-155).
function setsNamedBy(typed: readonly string[]): SQL {
  const values = typed.map(setValueAsRead);
  const codes = sql.join(
    values.map((value) => sql`lower(${value})`),
    sql`, `,
  );
  const byName = setsOf(values, sql`${member.code} = ${named.code}`);
  return sql`(${cardPrinting.setCode} IN (${codes}) OR ${byName})`;
}

// The extras rule qualifies each value by its code as typed before applying the
// ordinary set lookup to that value. Printings can supply a code with no current set.
export function anyPrintingInSetsNamedByCode(
  typed: readonly string[],
  printingCondition: SQL,
): SQL {
  const values = typed.map((value) => {
    const printingCode = setValueAsRead(value);
    const { code, name, nicknameCode } = setLookupValue(printingCode);
    return sql`(lower(${value}), lower(${printingCode}), lower(${code}), ${name}::text, ${nicknameCode ?? null}::text)`;
  });
  const inputs = sql.join(values, sql`, `);
  return sql`EXISTS (
    WITH eligible AS MATERIALIZED (
      SELECT input.* FROM (VALUES ${inputs}) AS input
        (typed_code, printing_code, set_code, set_name, nickname_code)
      WHERE EXISTS (SELECT FROM ${cardSet} WHERE ${cardSet.code} = input.typed_code AND ${isCurrent(cardSet)})
        OR EXISTS (SELECT FROM ${cardPrinting} WHERE ${cardPrinting.setCode} = input.typed_code)
    )
    SELECT FROM ${cardPrinting}
    WHERE EXISTS (SELECT FROM eligible) AND (${printingCondition}) AND (
      ${cardPrinting.setCode} IN (SELECT printing_code FROM eligible)
      OR ${cardPrinting.setCode} IN (
        SELECT ${cardSet.code} FROM ${cardSet} WHERE ${isCurrent(cardSet)} AND (
          ${cardSet.code} IN (SELECT set_code FROM eligible)
          OR ${squashedName(cardSet)} IN (SELECT set_name FROM eligible)
          OR ${cardSet.code} IN (SELECT nickname_code FROM eligible)
        )
      )
    )
  )`;
}

// `cn` compares numbers when its value is a plain number, as Scryfall does (Oct 30,
// 2026; research note §2): a collector number's number is every digit in it, joined
// (s:unh cn=104 finds 104 and 104★, s:pjsc cn=20251 finds 2025-1), or 0 when it has
// none (!"Viscera Seer" s:sld cn>=0 finds VS). A lone star, X, Y or Z is 0 (t:creature
// date<2026-11-01 cn=x and cn=* find Viscera Seer alone, Nov 24, 2026, and cn=y and
// cn=z too, Nov 27, 2026; LOC-142). Any other value, or one in quotes, matches the
// whole collector number with : or =, whatever its capitals (s:unh cn:"104★" finds
// 104★ alone, s:pbro cn:"105S" finds 105s), with its escapes read (escapesAsRead:
// s:pbro cn:"105\S" and cn:\105s find 105s, and s:dmu cn:"1\\0" nothing; Nov 27,
// 2026). With any other comparison the engine searches such a
// value as a name word (asNameWord in the words module), in quotes or not: s:unh cn>abc
// and cn>="104" find nothing, with no warning, as no name holds "cnabc" or "cn=104", and
// t:creature date<2026-11-01 cn>"ish" and cn>ish find Arctic Nishoba (Nov 26 and 27,
// 2026; LOC-69). A plain number may have a minus sign or decimals, but not a plus sign:
// s:unh cn>-1 finds the whole set, s:unh cn=5.0 finds 5, and s:unh cn=+5 nothing. A
// stat's name compares the number with each face's stat: Scryfall's t:creature
// date<2026-11-01 cn:tou finds 195 cards, as ours does (Nov 24, 2026).
function collectorNumberCondition(term: Term): SQL {
  const number = collectorNumberCompared(term);
  if (number) return compared(collectorNumberValue, term.comparison, number);
  const typed = escapesAsRead(term.value);
  if (typed === null) return sql`false`;
  return sql`lower(${cardPrinting.collectorNumber}) = lower(${typed})`;
}

// What a cn term compares the collector number's number with: its plain number or the
// stat it names. Undefined when the term matches a whole collector number instead, as
// such a term shows extras (extras.ts; LOC-134).
export function collectorNumberCompared(term: Term): StatValue | undefined {
  if (term.form !== "plain") return undefined;
  const number = readNumberValue(term.value);
  return number.ok ? number.value : undefined;
}

const collectorNumberValue = sql`coalesce(nullif(regexp_replace(${cardPrinting.collectorNumber}, '[^0-9]', '', 'g'), '')::numeric, 0)`;

// `st:core` finds the printings whose set has that set type, by any spelling the words
// module takes for it (Scryfall's st:dueldeck and st:duel-deck find what st:duel_deck
// does; Oct 30 and Nov 23, 2026).
function setTypeCondition(term: Term): SQL {
  return setTypeIs(canonicalValue("st", term.value)!);
}

// `oracleid:` finds the card with that oracle ID, whatever its capitals. False for a
// printing with none (decision 47), through the oracle ID index.
function oracleIdCondition(term: Term): SQL {
  return sql`(${cardPrinting.oracleId} IS NOT NULL AND ${cardPrinting.oracleId} = ${term.value}::uuid)`;
}
