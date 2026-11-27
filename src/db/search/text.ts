import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import {
  escapesAsRead,
  foldAeLigature,
  foldLettersAndDigits,
  holdsControlCharacter,
  marksAsRead,
  nameLettersAsRead,
} from "@/db/fold";
import { cardKeyword, cardPrinting, cardType } from "@/db/schema";
import { postgresPattern } from "@/lib/search/patterns";
import type { Term } from "@/lib/search/reader";
import { hasType } from "./type-line";
import type { ValueCheck, WordGroup } from "./word-group";

// The type line and text words (#39, built in six parts: #63 to #68): t:, o:, fo:, kw:
// and ft:. kw:'s check ignores, with a warning, a keyword no printing lists (decision
// 56's note): `!"Llanowar Elves" kw:fly` finds the card, and says "Unknown keyword
// “fly”" (Oct 30, 2026).
export const textWords: WordGroup = {
  conditions: {
    t: typeCondition,
    o: rulesTextCondition,
    fo: rulesTextCondition,
    kw: keywordCondition,
    ft: flavourTextCondition,
  },
  checks: { kw: keywordCheck },
};

// The type line and text words, as Scryfall matches them (research note §1.3, §2 and
// §6). `t:` matches the whole type line across faces, so `!"Westvale Abbey"
// t:legendary` matches its back. A negated face-level word rejects a card if any face
// matches (`!"Westvale Abbey" -t:creature` matches nothing): the engine's NOT around a
// test that is true when any face matches gives exactly that, so each test here is
// "some face matches", never "every face".

// `t:legend` finds Legendary: a word or quoted phrase matches inside the type line,
// whatever its capitals, " // " and "—" included (Scryfall: t:"creature — elf" finds
// 644 cards, t:"creature elf" none; Oct 30, 2026). Type lines hold only ASCII and
// "—". A typed Æ reads as AE, and other letters stay as typed (LOC-86).
// A run of spaces counts as one, as on Scryfall (t:"legendary  creature" finds 3,617
// cards, as t:"legendary creature" does). A pattern runs over that same line (q12:
// `!"Westvale Abbey" t:/land.*creature/` matches).
//
// But a word or phrase that names a type Scryfall knows matches only that whole type:
// t:land doesn't find a Lander, t:bat no Battle, t:human no Inhuman (Scryfall: t:land
// gives 1,262 cards, t:lan 1,709; Oct 31, 2026; #101). Such a type is also one a
// card's rules text gives it: t:rogue finds Tajuru Paragon, "~ is also a Cleric,
// Rogue, Warrior, and Wizard." (#102). The known types are those in Scryfall's type
// catalogs, which each run of the Scryfall import stores in card_type, so a new set's
// types are known the night it comes out; the search reads them there and never asks
// Scryfall (decision 58; #106).
function typeCondition(term: Term): SQL {
  const inside = textMatches(cardPrinting.typeLine, term);
  if (term.form === "regex") return inside;
  const typed = escapesAsRead(foldAeLigature(marksAsRead(term.value)));
  if (typed === null) return sql`false`;
  // Whatever its capitals and however many spaces it has: t:"time  lord" is Time Lord.
  const type = typed.replace(/\s+/g, " ").trim().toLowerCase();
  const types = type === URZA ? [type, ...FOUND_BY_URZA] : [type];
  // With card_type empty (before the first import), no type is known, so t: matches
  // inside longer words, as before #101.
  const known = sql`EXISTS (SELECT 1 FROM ${cardType} WHERE ${cardType.lowered} = ${type})`;
  return sql`(CASE WHEN ${known} THEN ${hasType(types)} ELSE ${inside} END)`;
}

// Scryfall's one known type that finds others too: t:urza finds Urza's lands and the
// Urzan Automaton token, though t:"urza's" and t:urzan find only their own (Oct 31,
// 2026).
const URZA = "urza";
const FOUND_BY_URZA = ["urza's", "urzan"];

// `o:` and `fo:` match a word or quoted phrase inside one face's rules text, whatever
// its capitals, punctuation and accents as written but for the marks textMatches reads
// as Scryfall does (Scryfall: o:"flying haste" finds nothing, o:khârn finds Khârn the
// Betrayer and o:kharn nothing; Oct 30, 2026). A run of spaces counts as one, as on
// Scryfall (o:"draw  a card" finds what o:"draw a card" does). `o:` reads the text
// without reminder text, `fo:` with it. A pattern runs over one face at a time too,
// so it can't run from one face into the other (q38: `!"Westvale Abbey"
// o:/token(.|\n)*indestructible/` matches nothing).
function rulesTextCondition(term: Term): SQL {
  return someFaceMatches(rulesTextFaces(term), term);
}

// The faces' rules text an `o:` or `fo:` word, phrase or pattern reads. One holding ~
// reads the text with the card itself written ~ (its name, the part of its name
// before a comma, "of" or "the", or "this creature" and the like; research note §2,
// q16 and q39, and the schema's withCardAsTilde), so `o:"~ enters tapped"` finds
// "Alirios enters tapped" and "This land enters tapped", and `o:/^~ deals/` finds
// "Shock deals 2 damage": in a pattern ~ is a plain character, matched as written.
function rulesTextFaces(term: Term) {
  const tilde = term.value.includes("~");
  if (term.word === "fo") {
    return tilde ? cardPrinting.faceTildeFullOracleText : cardPrinting.faceFullOracleText;
  }
  return tilde ? cardPrinting.faceTildeOracleText : cardPrinting.faceOracleText;
}

// `ft:` matches a word or quoted phrase inside one face's flavour text, by the same
// rules as `o:` (Scryfall: ft:"weddings? how quaint" finds Voldaren Bloodcaster,
// whose back face has it, ft:"weddings how quaint" and ft:"lim-dul" nothing; Oct 30,
// 2026). A pattern reads the front face's flavour text only, as Scryfall's does
// (Oct 30, 2026: !"Westvale Abbey" ft:/griselbrand/, !"Voldaren Bloodcaster"
// ft:/doves/ and !"Reckless Waif" ft:/purse/ find nothing, though ft:griselbrand,
// ft:doves and ft:purse find them by their backs). An adventure card's flavour text
// is on its first face. A card without flavour text has nothing to match, so -ft:
// keeps it.
//
// Reading the front face's flavour text from the printing's JSON (`data`) for every
// printing took ft:/peat-filled/ past the 5-second limit with the server busy, so the
// JSON is read only where it can change the answer. The flavour text column's first
// entry is a card's own when the card has no faces, and is the front face's when that
// face has flavour text. A card with faces has none of its own beside its faces', but
// for adventures, whose own is the first face's. A printing whose layout is normal has
// one face ("A standard Magic card with one face", Scryfall's layout docs), so its first
// entry decides; any other has its front read from the JSON. In Nov 4, 2026's card data,
// 100,859 of 110,861 printings are normal, and ft:/./ reads the JSON of 1,140. This way
// it took under a second with the server fully busy, where asking every printing's JSON
// whether it has faces took 2 seconds (Nov 24, 2026).
function flavourTextCondition(term: Term): SQL {
  if (term.form !== "regex") return someFaceMatches(cardPrinting.faceFlavorText, term);
  const firstFace = sql`${cardPrinting.data}->'card_faces'->0->>'flavor_text'`;
  const wholeCard = sql`${cardPrinting.data}->>'flavor_text'`;
  const front = sql`coalesce(${firstFace}, ${wholeCard})`;
  const firstEntry = textMatches(sql`(${cardPrinting.faceFlavorText})[1]`, term);
  return sql`(CASE WHEN NOT COALESCE(${firstEntry}, false) THEN false
    WHEN ${cardPrinting.layout} = 'normal' THEN true
    ELSE COALESCE(${textMatches(front, term)}, false) END)`;
}

// True when one face's text, from a column holding each face's text, matches the
// term. Nineteen printings in twenty have one face, tested as it stands: going through
// the faces of every printing took 50 ms more in each of three searches with an o: word
// (o:/draw (a|two) cards?/ 362 ms to 311).
function someFaceMatches(faces: SQLWrapper, term: Term): SQL {
  const onlyFace = textMatches(sql`(${faces})[1]`, term);
  const match = textMatches(sql`face.text`, term);
  return sql`(CASE WHEN cardinality(${faces}) = 1 THEN COALESCE(${onlyFace}, false)
    ELSE EXISTS (SELECT FROM unnest(${faces}) AS face (text) WHERE ${match}) END)`;
}

export function textPattern(value: string): string {
  // A literal Æ expands before pattern parsing, so [æ] reads as [ae] (LOC-86).
  return postgresPattern(foldAeLigature(marksAsRead(value)));
}

// True when the text matches the term: a pattern runs over it as written, and a word
// or phrase matches inside it, whatever its capitals, a run of spaces counting as one.
// In both, a typed mark is read as Scryfall reads it (marksAsRead): on Scryfall
// o:don’t t:instant date<2026-11-01 finds the 88 cards o:don't does (Nov 23, 2026), and
// o:"landfall – whenever" date<2026-11-01 the 185 of o:"landfall — whenever". And o:
// reads the text's minus signs as hyphens, so o:"-3:" date<2026-11-01 finds 103 cards
// and o:"−3:" none, where fo:"−3:" finds the 103 and fo:"-3:" none (Nov 24, 2026). Only
// a pattern, or a word or phrase holding a hyphen or a minus sign, reads the text so, as
// replace() over every printing's rules text costs about 20 ms (translate() about 115;
// Nov 24, 2026). No other word or phrase can tell the two apart, but a pattern can
// without holding either: on Scryfall o:/\u002d3:/ date<2026-11-01 finds the 103 cards
// and o:/\u22123:/ date<2026-11-01 none (Nov 24, 2026). A word or phrase is read with its
// escapes after its marks (escapesAsRead): o:dr\aw is o:draw, and ft:"/\" matches nothing.
function textMatches(text: SQLWrapper, term: Term): SQL {
  const value =
    term.form === "regex" ? textPattern(term.value) : foldAeLigature(marksAsRead(term.value));
  const reachesMinusSigns = term.form === "regex" || /[-−]/.test(value);
  const searched = term.word === "o" && reachesMinusSigns ? sql`replace(${text}, '−', '-')` : text;
  if (term.form === "regex") return sql`${searched} ~ ${value}`;
  const typed = escapesAsRead(value);
  if (typed === null) return sql`false`;
  const inside = `%${likeEscaped(typed.replace(/\s+/g, " "))}%`;
  return sql`${searched} ILIKE ${inside}`;
}

// `kw:` matches a whole keyword ability, ignoring capitals, accents, spaces and
// marks, as the folded keywords column holds them (Scryfall: kw:firststrike finds
// First strike). Typed letters read as in a name word (LOC-86). The engine first drops
// a keyword no printing lists (keywordCheck), so kw:first never gets here.
function keywordCondition(term: Term): SQL {
  const folded = typedKeywordFolded(term.value);
  return sql`(${folded} <> '' AND ${cardPrinting.foldedKeywords} LIKE '%|' || ${folded} || '|%')`;
}

// Whether the term's keyword is one Scryfall knows: one some printing in its card
// file lists, digital-only printings included (research note §2). kw:specialize is
// known though no paper card has it, so it finds nothing; kw:fly is unknown.
function keywordCheck(term: Term): ValueCheck {
  const folded = typedKeywordFolded(term.value);
  const listed = sql`EXISTS (SELECT 1 FROM ${cardKeyword} WHERE ${cardKeyword.folded} = ${folded} AND ${folded} <> '')`;
  return {
    known: holdsControlCharacter(term.value) ? sql`FALSE` : listed,
    reason: `unknown keyword "${term.value}"`,
  };
}

function typedKeywordFolded(value: string): SQL {
  const typed = nameLettersAsRead(value);
  return foldLettersAndDigits(sql`${typed}::text`);
}

// Text matched as written, with LIKE's own marks (\, % and _) taken literally, as
// Scryfall takes them (t:% finds nothing).
function likeEscaped(text: string): string {
  return text.replace(/[\\%_]/g, "\\$&");
}
