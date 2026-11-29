import { sql, type SQL } from "drizzle-orm";
import { cardPrinting, cardSet } from "@/db/schema";
import { readValue } from "@/lib/search/read";
import type { Part, Term } from "@/lib/search/reader";
import { asNameWord, canonicalValue, setsNamed } from "@/lib/search/words";
import { blockCondition, setGroupCondition } from "./blocks";
import { inList } from "./compare";
import { funnyPrinting } from "./joke-printings";
import { layoutIn, token } from "./layout-lookup";
import { isCurrent, setTypeIs } from "./set-lookup";
import { collectorNumberCompared, setNamed } from "./sets";

// Extras are left out of results unless the search names them, as on Scryfall (decision
// 59; research note §2, "Extras", measured Oct 30, 2026), or says include:extras, which
// the engine reads (#99).
//
// Which words show extras stays in this one file, not spread among the word groups:
// decision 59 changed five times from Oct 30 to Nov 3, 2026, each change one edit here
// (Ronny, Nov 3, after the architecture review of M8's search code).

// The layouts of emblems, art-series cards, planes and phenomena, schemes and
// vanguards. Tokens are is:token's (layout-lookup.ts): Mechtitan's reversible Secret
// Lair printing (sld 1969) is hidden.
const extraLayout = layoutIn(["emblem", "art_series", "planar", "scheme", "vanguard"]);

// The Un-sets, whose joke cards Scryfall shows: Unglued, Unhinged, Unstable,
// Unsanctioned, Unfinity, Unfinity's sticker sheets and Ponies: The Galloping. Its
// other funny sets (playtest cards, Happy Holidays, Heroes of the Realm, HasCon, The
// List's Unfinity cards) are hidden; no field we hold sets the two apart.
const UN_SETS = inList(["ugl", "unh", "ust", "und", "unf", "sunf", "ptg"]);

// A set whose every printing is an extra.
const inExtraSet = setTypeIs("memorabilia", "token", "minigame");
const inFunnySet = setTypeIs("funny");

// A type line with the word in it that matches the pattern, which must need the word,
// capitals and all. The plain LIKE passes over nearly every printing: extraPrinting tests
// every printing a search reads, and the three patterns alone cost it 150 ms of f:commander.
const typedAs = (word: string, pattern: string): SQL =>
  sql`(${cardPrinting.typeLine} LIKE ${sql.raw(`'%${word}%'`)}
    AND ${cardPrinting.typeLine} ~ ${sql.raw(`'${pattern}'`)})`;

// A Dungeon (its own type, not a Dungeon Master) is shown, though its set is a token
// or memorabilia one (tafr, oafr) and Undercity's layout is a double-faced token's.
const dungeon = typedAs("Dungeon", "^[^—]*\\mDungeon\\M");

// A helper card typed Card alone, such as Secret Lair's Storm Counter (sld 2422).
const helperCard = typedAs("Card", "(^|// )Card( |$)");

// A sticker sheet outside the Un-sets, such as Secret Lair's Sticker sheet (sld
// 335–339), typed Stickers alone as a helper card is typed Card (#158). Unfinity's
// (sunf) are shown; Enhancement Stickers (thp3) is hidden by its memorabilia set.
const stickerSheet = typedAs("Stickers", "(^|// )Stickers( |$)");

// A joke printing outside the Un-sets is hidden, unless it is silver-bordered and not
// a promo: the Secret Lair Ponies show, the joke promos (Rules Lawyer j17, Booster
// Tutor pal04) and Blacker Lotus's Secret Lair printing don't.
const jokeElsewhere = sql`${funnyPrinting}
  AND NOT (${cardPrinting.borderColor} = 'silver' AND NOT ${cardPrinting.promo})`;

// Whether a printing is an extra, left out unless the search names extras. Never null:
// a reversible card has no oracle ID for funnyPrinting to read.
export const extraPrinting: SQL = sql`COALESCE(NOT (${dungeon}) AND (
  ${token}
  OR ${extraLayout}
  OR ${helperCard}
  OR ${inExtraSet}
  OR (${cardPrinting.setCode} NOT IN (${UN_SETS}) AND (${inFunnySet} OR ${jokeElsewhere} OR ${stickerSheet}))),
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
// which shows them only unnegated. is:doublesided is is:dfc on Scryfall. is:extra finds
// them, and -is:fbb shows them though is:fbb finds none (#132). Of the promo types,
// is:playtest, is:thick, is:surgefoil, is:glossy and is:draculaseries do, and no other
// does with a minus sign: t:pest or is:thick gives is:thick's 89 cards and t:pest's 11
// with extras, and t:pest -is:thick 11 (#559); with date<2026-11-01, t:dragon
// -is:surgefoil gives t:dragon's 467 with extras (428 without), and t:pest -is:glossy
// and -is:draculaseries t:pest's 11 with extras (#605, #621). Six field words do too,
// as has: and not: (has:watermark, not:related), though the other field words don't
// (has:flavor, has:artist; #159, #163).
const EXTRA_IS_WORDS = new Set([
  "token",
  "artseries",
  "planar",
  "dfc",
  "doublesided",
  "oversized",
  "playtest",
  "thick",
  "surgefoil",
  "glossy",
  "draculaseries",
  "extra",
  "fbb",
  "watermark",
  "flavorname",
  "related",
  "back",
  "tcgplayer",
  "cardmarket",
]);

// The words that show extras whatever their value, negated too: watermarks, artists
// and layouts (wm:nothing, -a:zzzzq; #159, #162; t:pest layout:normal finds the playtest
// Bin Chicken, and t:pest -layout:token too, #559). artists>=1 doesn't.
const EXTRA_WORDS = new Set(["wm", "a", "layout"]);

// The block and set group words show extras when the set they name, by any name, has an
// extra printing, negated too (b:dmu); s: is setCodesShow. Scryfall's b:sld, b:secretlair
// and b:"secret lair drop" give 1,827 cards, and g:sld, g:secretlair and g:"secret lair
// drop" 1,941 (Nov 3, 2026; #167).
const SET_WORDS: Record<string, (term: Term) => SQL> = {
  b: blockCondition,
  g: setGroupCondition,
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
  // A term searched as a name word shows what a name word shows: t>token is the name word
  // ttoken, which shows no extras (LOC-138).
  if (part.type === "term") return termShows(asNameWord(part) ?? part, isNegated);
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
  if (EXTRA_WORDS.has(term.word)) return true;
  // A collector number word with : or = whose value is matched as a whole collector
  // number, whatever minus signs come before it (cn:"zzz", cn:t1, -(cn:"zzz" t:goblin);
  // LOC-134), or with its own minus sign, whatever its value (-cn:1a; LOC-34). A number
  // negated only by a minus sign before brackets around it shows none (-(cn:5
  // t:goblin)): that sign is negated's, not term.negated. The reader gives a term alone
  // in brackets their minus sign, so -(cn:5) shows them.
  const cnWord = term.word === "cn" && (term.comparison === ":" || term.comparison === "=");
  if (cnWord && (term.negated || !collectorNumberCompared(term))) return true;
  // A name: pattern, negated too, but not a plain name, an exact one or another word's
  // pattern (name:/./ does, name:bird, !bird and o:/./ don't; #160).
  if (term.word === "name" && term.form === "regex") return true;
  if (term.word === "is") {
    const isValue = canonicalValue("is", term.value);
    if (isValue === "funny" && !negated) return true;
    if (isValue !== undefined && EXTRA_IS_WORDS.has(isValue)) return true;
  }
  if (term.word === "s" && plain) return setCodesShow(term.value);
  const setCondition = SET_WORDS[term.word];
  if (setCondition && plain) return [hasExtra(setCondition(term))];
  return [];
}

function hasExtra(matches: SQL): SQL {
  return sql`EXISTS (SELECT FROM ${cardPrinting} WHERE (${matches}) AND ${extraPrinting})`;
}

// s: shows the extras of each set it names (setsNamed) by its code as typed, never by its
// name, negated too (s:hho, -s:tdmu). Scryfall's s:sld gives 1,827 cards and
// s:secretlair and s:"secret lair drop" 1,793 (1,827 with extras; Nov 3, 2026; #167).
// s:SLD and s:"sld" give s:sld's 1,859 cards, and s:s_ld, which finds sld's printings,
// 1,822; s:sld,m19 gives 2,125, and s:secretlair,m19 2,088; t:pest s:"stx, tstx" gives 2
// cards, as s:stx,tstx does, and s:" tstx" 1 (Nov 24, 2026; #635).
function setCodesShow(value: string): SQL[] {
  return readValue(setsNamed(value), "s").map((typed) => {
    const code = sql`lower(${typed})`;
    const byCode = sql`(EXISTS (SELECT FROM ${cardSet} WHERE ${cardSet.code} = ${code} AND ${isCurrent(cardSet)})
      OR EXISTS (SELECT FROM ${cardPrinting} WHERE ${cardPrinting.setCode} = ${code}))`;
    const shows = hasExtra(setNamed(typed));
    return sql`(${byCode} AND ${shows})`;
  });
}
