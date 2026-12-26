import { sql, type SQL } from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import { straightQuoteMarks } from "@/db/fold";
import { cardPrinting, cardSet } from "@/db/schema";
import { isShown } from "@/db/shown-printings";
import { inList } from "./sql-helpers";
import { setNicknameOf, squashed } from "./set-nicknames";

export const named = alias(cardSet, "named");
export const member = alias(cardSet, "member");

export function setsOf(values: readonly string[], related: SQL): SQL {
  return sql`${cardPrinting.setCode} IN (${setCodesOf(values, related)})`;
}

export function setCodesOf(values: readonly string[], related: SQL): SQL {
  return sql`SELECT ${member.code} FROM ${cardSet} AS member JOIN ${cardSet} AS named
    ON ${isNamed(named, values)} AND ${isCurrent(named)}
    WHERE ${isCurrent(member)} AND (${related})`;
}

// Whether one of the sets has one of `which`. Lists the sets, then looks each one up through
// the set code index. Keep both ARRAY and OFFSET 0. ARRAY makes Postgres pick the named sets
// first. Without it, most b: and g: checks took ten times as long, as every set was checked.
// OFFSET 0 stops Postgres from joining the two, when it can read every printing instead.
export function anyPrintingInSets(codes: SQL, which: SQL): SQL {
  return sql`EXISTS (SELECT FROM unnest(ARRAY(${codes})) AS listed(code)
    WHERE EXISTS (SELECT FROM ${cardPrinting}
      WHERE ${cardPrinting.setCode} = listed.code AND (${which}) OFFSET 0))`;
}

export function aSetNamed(value: string): SQL {
  return sql`EXISTS (SELECT FROM ${cardSet} WHERE ${isNamed(cardSet, [value])} AND ${isCurrent(cardSet)})`;
}

export function isCurrent(set: typeof cardSet | typeof named | typeof member): SQL {
  return sql`${set.missingSince} IS NULL`;
}

// A set's name squashed: lower-cased, without its spaces and the marks Scryfall drops
// from it, `&`, `'`, `,`, `-`, `.`, `/` and `:`, but with its brackets and `×`
// (s:duskmournhouseofhorror finds dsk).
export const squashedName = (set: typeof cardSet | typeof named): SQL =>
  sql`regexp_replace(lower(${set.name}), '[ &'',./:-]', '', 'g')`;

export function setLookupValue(value: string) {
  const code = straightQuoteMarks(value);
  return { code, name: squashed(code), nicknameCode: setNicknameOf(code) };
}

// A set's whole name matches only squashed (#167; set-nicknames.ts), so not as typed
// when it holds a mark the squashed name drops and a typed value keeps, as on Scryfall
// (#635). Whether one of the values names the set, each way a list, so a set code
// compares once with all of them, not once a value (LOC-155).
function isNamed(set: typeof cardSet | typeof named, values: readonly string[]): SQL {
  const lookups = values.map(setLookupValue);
  const codes = sql.join(
    lookups.map(({ code }) => sql`lower(${code})`),
    sql`, `,
  );
  const squashedValues = inList(lookups.map(({ name }) => name));
  const byName = sql`${set.code} IN (${codes}) OR ${squashedName(set)} IN (${squashedValues})`;
  const nicknamed = lookups.flatMap(({ nicknameCode }) => nicknameCode ?? []);
  if (nicknamed.length === 0) return sql`(${byName})`;
  const nicknameCodes = inList(nicknamed);
  return sql`(${byName} OR ${set.code} IN (${nicknameCodes}))`;
}

export function setTypeIs(...setTypes: string[]): SQL {
  const setTypeList = inList(setTypes);
  return ownSetIsOne(cardPrinting, sql`${cardSet.setType} IN (${setTypeList})`);
}

interface PrintingSet {
  setId: SQL | AnyPgColumn;
  setCode: SQL | AnyPgColumn;
}

export function ownSetIsOne(printing: PrintingSet, which: SQL): SQL {
  return sql`((${printing.setId} IS NOT NULL AND ${printing.setId} IN (
      SELECT ${cardSet.scryfallId} FROM ${cardSet} WHERE ${which}))
    OR (${printing.setId} IS NULL AND ${printing.setCode} IN (
      SELECT ${cardSet.code} FROM ${cardSet} WHERE ${which} AND ${heldAlone(cardSet)})))`;
}

// Whether one of the set's shown printings is one of `which`. Check the legacy
// set_id IS NULL lookup before heldAlone so sets with no unlinked printings skip
// scanning card_set for code holders.
export function setHasPrinting(set: typeof cardSet, which: SQL): SQL {
  const shown = sql`${isShown} AND ${which}`;
  return sql`(EXISTS (SELECT FROM ${cardPrinting} WHERE ${cardPrinting.setId} = ${set.scryfallId} AND ${shown})
    OR (EXISTS (SELECT FROM ${cardPrinting}
      WHERE ${cardPrinting.setId} IS NULL AND ${cardPrinting.setCode} = ${set.code} AND ${shown})
      AND ${heldAlone(set)}))`;
}

// Keep the holder lookup an equality join on code. Testing each set against every
// other set's array visits a million pairs on the development database.
const holders = sql`SELECT ${cardSet.scryfallId}, ${cardSet.code} FROM ${cardSet}
  UNION ALL SELECT ${cardSet.scryfallId}, unnest(${cardSet.formerCodes}) FROM ${cardSet}
    WHERE cardinality(${cardSet.formerCodes}) > 0`;

export function heldAlone(set: typeof cardSet): SQL {
  return sql`NOT EXISTS (SELECT FROM (${holders}) AS holder
    WHERE holder.code = ${set.code} AND holder.scryfall_id <> ${set.scryfallId})`;
}
