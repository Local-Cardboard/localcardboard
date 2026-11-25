import { sql, type SQL } from "drizzle-orm";

// Name lookups and kw: fold queries and stored values alike. NFD separates accents
// but leaves Æ intact, so old printings of Aether need an explicit replacement.
export function unaccentedLower(text: SQL): SQL {
  return sql`lower(regexp_replace(normalize(regexp_replace(${text}, '[Ææ]', 'ae', 'g'), NFD),
    '[\\u0300-\\u036f]', '', 'g'))`;
}

// Card names, type lines, rules text and flavour text hold only straight quote marks,
// and Scryfall reads a typed curly one as the straight one (research note §2, "Quote
// marks").
export function straightQuoteMarks(value: string): string {
  return value.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
}

// A typed value's marks as Scryfall reads them against a card's name or text: a curly
// quote mark as the straight one, and an en dash or two hyphens together, paired from
// the left, as the em dash. No card's name or text holds either (research note §2,
// "Other typed marks").
export function marksAsRead(value: string): string {
  return straightQuoteMarks(value).replace(/–|--/g, "—");
}

// Letters and digits only: for plain name words and the name order (decision 70). In
// Scryfall's names, nothing else from outside ASCII survives but a dash, a colon and ®.
export function foldName(text: SQL): SQL {
  return sql`regexp_replace(${unaccentedLower(text)}, '[^a-z0-9]', '', 'g')`;
}

// What a name word and an exact name drop, and the name they are matched with. What
// Scryfall drops: a space, every ASCII mark but # + = ^ and ~, … « » ¿ ¡ ® ꞉ 、, the
// dashes, the curly quote marks, and a non-breaking hyphen, which it reads as a hyphen
// (#616). And U+0085 and a zero-width space, which Scryfall reads as a space, so bo
// U+0085 lt and bo U+200B lt find the 60 cards of bo lt there and bolt's 40 here (#633,
// not followed; #654). Every other character stays, so the name must hold it too: on
// Scryfall `+` finds +2 Mace alone, `drag…on` the 151 cards of t:dragon date<2026-11-01
// `dragon`, and `drag·on`, `drag★on`, `drag©on` and `drag` U+00AD `on` nothing, and
// 仲間を導くものガルク finds Pack Leader by its flavour name 仲間を導くもの、ガルク
// (research note §2, "Marks in a name word" and "Exact names and quoted phrases"; Nov
// 24, 2026).
const DROPPED_FROM_NAMES = ` !"$%&'()*,-./:;<>?@[\\]_\`{|}…«»¿¡®꞉、–—‘’“”\u0085\u200b\u2011`;
const DROPPED = new Set(DROPPED_FROM_NAMES);
// Written out, not sent as a value, so the exact names index can be built on it; a change
// to the list needs a migration building that index again (decision 123).
const DROPPED_IN_SQL = sql.raw(`'${DROPPED_FROM_NAMES.replaceAll("'", "''")}'`);

// A typed name word as Scryfall matches it: composed, each letter folded as
// unaccentedLower folds it, and without what it drops. A mark that stands apart from a
// letter stays, and no name holds one: on Scryfall goblin then a lone U+0301 or ≮ finds
// nothing, and b U+0301 olt too, where bo U+0301 lt, which composes into bólt, finds
// bolt's 40 cards (Nov 24, 2026).
export function nameWordAsMatched(value: string): string {
  const folded = [...value.normalize("NFC")]
    .map((character) =>
      /\p{L}/u.test(character)
        ? character
            .replace(/[Ææ]/, "ae")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
        : character,
    )
    .join("")
    .toLowerCase();
  return [...folded]
    .filter((character) => !DROPPED.has(character) && !/\s/.test(character))
    .join("");
}

// A name as Scryfall matches a name word or an exact name with it (decisions 121 and
// 123). Names hold no space but the plain one.
export function nameAsMatched(text: SQL): SQL {
  return sql`translate(${unaccentedLower(text)}, ${DROPPED_IN_SQL}, '')`;
}

// A typed quoted phrase as Scryfall matches it with a name, keeping its marks and
// accents: composed, a `\` making the character after it plain, and each run of spaces
// one space, U+0085 and U+200B among them. On Scryfall "lightn\ing bolt" and "lightning
// bolt" with two spaces or a U+200B between the words find Lightning Bolt, "lightning
// bolt\" nothing, and goblin then a U+200B in quotes goblin's 259 cards (Nov 24, 2026;
// #617).
export function phraseAsMatched(value: string): string {
  return value
    .normalize("NFC")
    .replace(/\\(.)/gsu, "$1")
    .replace(/[\s\u0085\u200b]+/gu, " ");
}

// A name, or a typed phrase, with its capitals and Æ folded, as Scryfall folds them for a
// quoted phrase: there "æther vial" and "ÆTHER VIAL" find Aether Vial, and "lim-dul"
// none of the 8 Lim-Dûl cards that "LIM-DÛL" finds (Nov 24, 2026; #617).
export function phraseCaseFolded(text: SQL): SQL {
  return sql`replace(lower(${text}), 'æ', 'ae')`;
}

// Whether a typed value holds a control character Scryfall keeps in the word it touches,
// which the folds above would drop: a name word, an artist, a keyword or a tag name
// holding one names nothing (bolt then U+0001 finds no card; Nov 23, 2026). Not a tab, a
// line feed, a vertical tab, a form feed, a carriage return or U+0085, after which bolt
// finds bolt's 40 cards (Nov 23 and 24).
export function holdsControlCharacter(value: string): boolean {
  return CONTROL_CHARACTER.test(value);
}

const CONTROL_CHARACTER = /[\x01-\x08\x0e-\x1f\x7f-\x84\x86-\x9f]/;
