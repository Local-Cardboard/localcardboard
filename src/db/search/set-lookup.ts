import { sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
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
// set is the one its set ID names (decision 145).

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
const squashedName = (set: typeof cardSet | typeof named): SQL =>
  sql`regexp_replace(lower(${set.name}), '[ &'',./:-]', '', 'g')`;

// A set's whole name matches only squashed (#167; set-nicknames.ts), so not as typed
// when it holds a mark the squashed name drops and a typed value keeps: t:elf b:"Duel
// Decks Elves vs Goblins" gives dd1's 19 cards on Scryfall, and b:"Duel Decks: Elves vs.
// Goblins", g:"Warhammer 40,000 Commander", b:"URL/Convention Promos" and b:"Global
// Series Jiang Yanggu & Mu Yanling" nothing (Nov 24, 2026; #635). Whether one of the
// values names the set, each way a list, so a set code compares once with all of them:
// 230 set codes in s:, each compared on its own, took 2.6 s (LOC-155).
function isNamed(set: typeof cardSet | typeof named, values: readonly string[]): SQL {
  const straight = values.map(straightQuoteMarks);
  const codes = sql.join(
    straight.map((value) => sql`lower(${value})`),
    sql`, `,
  );
  const squashedValues = inList(straight.map(squashed));
  const byName = sql`${set.code} IN (${codes}) OR ${squashedName(set)} IN (${squashedValues})`;
  const nicknamed = straight.flatMap((value) => setNicknameOf(value) ?? []);
  if (nicknamed.length === 0) return sql`(${byName})`;
  const nicknameCodes = inList(nicknamed);
  return sql`(${byName} OR ${set.code} IN (${nicknameCodes}))`;
}

// The printings whose own set has one of these set types, missing or not. A printing
// whose set the set table doesn't list has none.
export function setTypeIs(...setTypes: string[]): SQL {
  const setTypeList = inList(setTypes);
  return sql`EXISTS (SELECT FROM ${cardSet} WHERE ${cardSet.scryfallId} = ${cardPrinting.setId}
    AND ${cardSet.setType} IN (${setTypeList}))`;
}

// The IDs of the sets with one of these set types, as a subquery, for a set ID read from
// a column other than card_printing's: the representative printing's pick reads
// `matching`'s (representative.ts).
export function setIdsOfType(...setTypes: string[]): SQL {
  const setTypeList = inList(setTypes);
  return sql`SELECT ${cardSet.scryfallId} FROM ${cardSet} WHERE ${cardSet.setType} IN (${setTypeList})`;
}
