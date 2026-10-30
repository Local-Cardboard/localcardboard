import { sql, type SQL } from "drizzle-orm";
import { cardPrinting, cardSet } from "@/db/schema";
import type { Part, Term } from "@/lib/search/reader";
import { canonicalValue } from "@/lib/search/words";
import { blockWords } from "./blocks";
import { inList } from "./compare";
import { tokenCondition } from "./layouts";
import { funnyPrinting } from "./set-kinds";
import { setWords } from "./sets";

// Extras are left out of results unless the search names them, as on Scryfall (decision
// 59; research note §2, "Extras", measured Oct 30, 2026), or says include:extras, which
// the engine reads (#99).

// The layouts of emblems, art-series cards, planes and phenomena, schemes and
// vanguards. Tokens are is:token's (layouts.ts): Mechtitan's reversible Secret Lair
// printing (sld 1969) is hidden.
const EXTRA_LAYOUTS = inList(["emblem", "art_series", "planar", "scheme", "vanguard"]);

const token = tokenCondition();

// Set types whose every printing is an extra.
const EXTRA_SET_TYPES = inList(["memorabilia", "token", "minigame"]);

// The Un-sets, whose joke cards Scryfall shows: Unglued, Unhinged, Unstable,
// Unsanctioned, Unfinity, Unfinity's sticker sheets and Ponies: The Galloping. Its
// other funny sets (playtest cards, Happy Holidays, Heroes of the Realm, HasCon, The
// List's Unfinity cards) are hidden; no field we hold sets the two apart.
const UN_SETS = inList(["ugl", "unh", "ust", "und", "unf", "sunf", "ptg"]);

// A printing in a set of these set types; none when the set table doesn't list its set.
function inSetOf(setTypes: SQL): SQL {
  return sql`EXISTS (SELECT FROM ${cardSet} WHERE ${cardSet.code} = ${cardPrinting.setCode}
    AND ${cardSet.setType} IN (${setTypes}))`;
}

const FUNNY = inList(["funny"]);
const inExtraSet = inSetOf(EXTRA_SET_TYPES);
const inFunnySet = inSetOf(FUNNY);

// A Dungeon (its own type, not a Dungeon Master) is shown, though its set is a token
// or memorabilia one (tafr, oafr) and Undercity's layout is a double-faced token's.
const dungeon = sql`${cardPrinting.typeLine} ~ '^[^—]*\\mDungeon\\M'`;

// A helper card typed Card alone, such as Secret Lair's Storm Counter (sld 2422).
const helperCard = sql`${cardPrinting.typeLine} ~ '(^|// )Card( |$)'`;

// A joke printing outside the Un-sets is hidden, unless it is silver-bordered and not
// a promo: the Secret Lair Ponies show, the joke promos (Rules Lawyer j17, Booster
// Tutor pal04) and Blacker Lotus's Secret Lair printing don't.
const jokeElsewhere = sql`${funnyPrinting}
  AND NOT (${cardPrinting.borderColor} = 'silver' AND NOT ${cardPrinting.promo})`;

// Whether a printing is an extra, left out unless the search names extras. Never null:
// a reversible card has no oracle ID for funnyPrinting to read.
export const extraPrinting: SQL = sql`COALESCE(NOT (${dungeon}) AND (
  ${token}
  OR ${cardPrinting.layout} IN (${EXTRA_LAYOUTS})
  OR ${helperCard}
  OR ${inExtraSet}
  OR (${cardPrinting.setCode} NOT IN (${UN_SETS}) AND (${inFunnySet} OR ${jokeElsewhere}))),
  false)`;

// The type words that show extras: t:token, emblem, plane, phenomenon, scheme, vanguard
// and card, whatever their capitals, but not negated, as a pattern, or as part of a
// type (t:tok and t:"token creature" don't).
const EXTRA_TYPES = new Set([
  "token",
  "emblem",
  "plane",
  "phenomenon",
  "scheme",
  "vanguard",
  "card",
]);

// The is: words that show extras, negated too (-is:token shows them), but for is:funny,
// which shows them only unnegated. is:doublesided is is:dfc on Scryfall.
const EXTRA_IS_WORDS = new Set([
  "token",
  "artseries",
  "planar",
  "dfc",
  "doublesided",
  "oversized",
  "playtest",
]);

// The set words that show extras when the set they name by code has an extra printing
// (s:hho, b:dmu, -s:tdmu), negated too; by name they don't (s:"Happy Holidays").
const SET_WORDS: Record<string, (term: Term) => SQL> = {
  s: setWords.conditions!.s!,
  b: blockWords.conditions!.b!,
  g: blockWords.conditions!.g!,
};

// The condition that leaves extras out of the part's results, unless the part names
// them. One term that names them anywhere shows them for the whole search, as on
// Scryfall (t:pest (t:token or t:creature) finds the playtest Pest too).
export function extrasCondition(part: Part): SQL {
  const shows = showingTerms(part, false);
  if (shows === true) return sql`true`;
  const shown = [sql`NOT ${extraPrinting}`, ...shows];
  return sql`(${sql.join(shown, sql` OR `)})`;
}

// true when a term shows extras whatever the database holds; else the conditions, one
// a set word, under which a term shows them.
function showingTerms(part: Part, negated: boolean): true | SQL[] {
  const isNegated = negated !== part.negated;
  if (part.type === "term") return termShows(part, isNegated);
  const found: SQL[] = [];
  for (const inner of part.parts) {
    const shows = showingTerms(inner, isNegated);
    if (shows === true) return true;
    found.push(...shows);
  }
  return found;
}

function termShows(term: Term, negated: boolean): true | SQL[] {
  const value = term.value.toLowerCase();
  const plain = term.form !== "regex";
  if (term.word === "t" && plain && !negated && EXTRA_TYPES.has(value)) return true;
  if (term.word === "border" && !negated && value === "silver") return true;
  if (term.word === "is") {
    const isValue = canonicalValue("is", term.value);
    if (isValue === "funny" && !negated) return true;
    if (isValue !== undefined && EXTRA_IS_WORDS.has(isValue)) return true;
  }
  const setCondition = SET_WORDS[term.word];
  if (setCondition && plain) return [namedSetShows(term, setCondition(term))];
  return [];
}

// Whether the set the term names by its code has an extra printing among those the
// term matches. A set code is the set table's, or a printing's when the set table
// doesn't list it.
function namedSetShows(term: Term, matches: SQL): SQL {
  const code = sql`lower(${term.value})`;
  const byCode = sql`(EXISTS (SELECT FROM ${cardSet} WHERE ${cardSet.code} = ${code})
    OR EXISTS (SELECT FROM ${cardPrinting} WHERE ${cardPrinting.setCode} = ${code}))`;
  const hasExtra = sql`EXISTS (SELECT FROM ${cardPrinting} WHERE (${matches}) AND ${extraPrinting})`;
  return sql`(${byCode} AND ${hasExtra})`;
}
