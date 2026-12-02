import { sql, type SQL } from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import { straightQuoteMarks } from "@/db/fold";
import { cardPrinting, cardSet } from "@/db/schema";
import { inList } from "./compare";
import { setNicknameOf, squashed } from "./set-nicknames";

// What the set words (sets.ts) and the block and set group words (blocks.ts) share:
// finding the sets tied to the set a term names. And what the kinds-of-set words
// (set-kinds.ts), is:default (default.ts), the extras hidden by default (extras.ts) and
// the representative printing's pick (representative.ts) share: a printing's set type.
// Set fields come from the set table (decision 52). A code or name a search types names
// a set that isn't missing, as one code may also be a missing set's; a printing's own
// set is the one its set ID names (decision 145, ownSetIsOne).

// The set the term names, and a set tied to it.
export const named = alias(cardSet, "named");
export const member = alias(cardSet, "member");

// The printings whose set is a `member` that `related` ties to a set one of `values`
// names.
export function setsOf(values: readonly string[], related: SQL): SQL {
  return sql`${cardPrinting.setCode} IN (SELECT ${member.code} FROM ${cardSet} AS member JOIN ${cardSet} AS named
    ON ${isNamed(named, values)} AND ${isCurrent(named)}
    WHERE ${isCurrent(member)} AND (${related}))`;
}

// True when the set table lists a set `value` names.
export function aSetNamed(value: string): SQL {
  return sql`EXISTS (SELECT FROM ${cardSet} WHERE ${isNamed(cardSet, [value])} AND ${isCurrent(cardSet)})`;
}

// A set Scryfall still lists: the one a code names, as the set table holds at most one
// for each code (card_set_current_code_idx).
export function isCurrent(set: typeof cardSet | typeof named | typeof member): SQL {
  return sql`${set.missingSince} IS NULL`;
}

// A set's name squashed: lower-cased, without its spaces and the marks Scryfall drops
// from it, `&`, `'`, `,`, `-`, `.`, `/` and `:`, but with its brackets and `×`
// (s:duskmournhouseofhorror finds dsk, s:urlconventionpromos purl, and
// s:"thelist(unfinityfoiledition)" ulst, but s:thelistunfinityfoiledition nothing;
// Nov 3, 2026).
export const squashedName = (set: typeof cardSet | typeof named): SQL =>
  sql`regexp_replace(lower(${set.name}), '[ &'',./:-]', '', 'g')`;

export function setLookupValue(value: string) {
  const code = straightQuoteMarks(value);
  return { code, name: squashed(code), nicknameCode: setNicknameOf(code) };
}

// A set's whole name matches only squashed (#167; set-nicknames.ts), so not as typed
// when it holds a mark the squashed name drops and a typed value keeps: t:elf b:"Duel
// Decks Elves vs Goblins" gives dd1's 19 cards on Scryfall, and b:"Duel Decks: Elves vs.
// Goblins", g:"Warhammer 40,000 Commander", b:"URL/Convention Promos" and b:"Global
// Series Jiang Yanggu & Mu Yanling" nothing (Nov 24, 2026; #635). Whether one of the
// values names the set, each way a list, so a set code compares once with all of them:
// 230 set codes in s:, each compared on its own, took 2.6 s (LOC-155).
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

// The printings whose own set has one of these set types, missing or not. A printing
// whose set the set table doesn't list has none.
export function setTypeIs(...setTypes: string[]): SQL {
  const setTypeList = inList(setTypes);
  return ownSetIsOne(cardPrinting, sql`${cardSet.setType} IN (${setTypeList})`);
}

// A printing's own set is the one its set ID names, missing or not (decision 145). An
// import from before decision 145 didn't check the set ID, so a printing it stored may
// have none that reads as one: its object is kept as stored, and its set_id is null. So
// has a digital-only printing until a run rebuilds them. Such a printing's own set is
// the set its code names while no other set has held that code, and none once one has,
// as which of the two it was is stored nowhere.
interface PrintingSet {
  setId: SQL | AnyPgColumn;
  setCode: SQL | AnyPgColumn;
}

// True when the printing's own set is one `which`, a condition on card_set, picks.
// Never null. Each list is looked up once a search, not once a printing.
export function ownSetIsOne(printing: PrintingSet, which: SQL): SQL {
  return sql`((${printing.setId} IS NOT NULL AND ${printing.setId} IN (
      SELECT ${cardSet.scryfallId} FROM ${cardSet} WHERE ${which}))
    OR (${printing.setId} IS NULL AND ${printing.setCode} IN (
      SELECT ${cardSet.code} FROM ${cardSet} WHERE ${which} AND ${heldAlone(cardSet)})))`;
}

// True when `set` (card_set) is the own set of a printing `which`, a condition on
// card_printing, picks. Never null.
export function setHasPrinting(set: typeof cardSet, which: SQL): SQL {
  return sql`(EXISTS (SELECT FROM ${cardPrinting} WHERE ${cardPrinting.setId} = ${set.scryfallId} AND ${which})
    OR (${heldAlone(set)} AND EXISTS (SELECT FROM ${cardPrinting}
      WHERE ${cardPrinting.setId} IS NULL AND ${cardPrinting.setCode} = ${set.code} AND ${which})))`;
}

// Keep the holder lookup an equality join on code. Testing each set against every
// other set's array visits a million pairs on the development database.
const holders = sql`SELECT ${cardSet.scryfallId}, ${cardSet.code} FROM ${cardSet}
  UNION ALL SELECT ${cardSet.scryfallId}, unnest(${cardSet.formerCodes}) FROM ${cardSet}
    WHERE cardinality(${cardSet.formerCodes}) > 0`;

// No other set has held this set's code.
export function heldAlone(set: typeof cardSet): SQL {
  return sql`NOT EXISTS (SELECT FROM (${holders}) AS holder
    WHERE holder.code = ${set.code} AND holder.scryfall_id <> ${set.scryfallId})`;
}
