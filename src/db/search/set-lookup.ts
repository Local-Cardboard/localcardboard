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
// Set fields come from the set table (decision 52).

// The set the term names, and a set tied to it.
export const named = alias(cardSet, "named");
export const member = alias(cardSet, "member");

// The printings whose set is a `member` that `related` ties to the set `value` names.
export function setsOf(value: string, related: SQL): SQL {
  return sql`${cardPrinting.setCode} IN (SELECT ${member.code} FROM ${cardSet} AS member JOIN ${cardSet} AS named
    ON ${isNamed(named, value)}
    WHERE ${related})`;
}

// True when the set table lists a set `value` names.
export function aSetNamed(value: string): SQL {
  return sql`EXISTS (SELECT FROM ${cardSet} WHERE ${isNamed(cardSet, value)})`;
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
// Series Jiang Yanggu & Mu Yanling" nothing (Nov 24, 2026; #635).
function isNamed(set: typeof cardSet | typeof named, value: string): SQL {
  const straight = straightQuoteMarks(value);
  const squashedValue = squashed(straight);
  const byName = sql`${set.code} = lower(${straight}) OR ${squashedName(set)} = ${squashedValue}`;
  const nicknamed = setNicknameOf(straight);
  return nicknamed === undefined
    ? sql`(${byName})`
    : sql`(${byName} OR ${set.code} = ${nicknamed})`;
}

// The printings whose set has one of these set types. A printing whose set the set
// table doesn't list has none.
export function setTypeIs(...setTypes: string[]): SQL {
  const setTypeList = inList(setTypes);
  return sql`EXISTS (SELECT FROM ${cardSet} WHERE ${cardSet.code} = ${cardPrinting.setCode}
    AND ${cardSet.setType} IN (${setTypeList}))`;
}

// The codes of the sets with one of these set types, as a subquery, for a set code read
// from a column other than card_printing's: the representative printing's pick reads
// `matching`'s (representative.ts).
export function setCodesOfType(...setTypes: string[]): SQL {
  const setTypeList = inList(setTypes);
  return sql`SELECT ${cardSet.code} FROM ${cardSet} WHERE ${cardSet.setType} IN (${setTypeList})`;
}
