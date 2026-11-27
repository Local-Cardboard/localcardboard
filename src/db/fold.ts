import { sql, type SQL } from "drizzle-orm";

// Name lookups and kw: fold queries and stored values alike. NFD separates accents
// but leaves Æ intact, so old printings of Aether need an explicit replacement.
export function unaccentedLower(text: SQL): SQL {
  return sql`lower(regexp_replace(normalize(regexp_replace(${text}, '[Ææ]', 'ae', 'g'), NFD),
    '[\\u0300-\\u036f]', '', 'g'))`;
}

export function foldAeLigature(value: string): string {
  return value.replaceAll("Æ", "AE").replaceAll("æ", "ae");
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
// "Other typed marks"). Then a non-breaking hyphen the reader kept beside a hyphen as
// a hyphen, which it pairs with none: on Scryfall t:dragon o:/‑‑?/ finds the 25 cards
// with a hyphen, where o:/---?/ finds the 43 with an em dash (Nov 27, 2026; LOC-27).
export function marksAsRead(value: string): string {
  return straightQuoteMarks(value).replace(/–|--/g, "—").replaceAll("\u2011", "-");
}

// A typed value as Scryfall reads it against a card's name, text, type line or collector
// number, quoted or not, after its marks (marksAsRead): each `\` makes the character
// after it plain. Null when the last `\` has nothing after it, which matches nothing
// there. On Scryfall, with date<2026-11-01, o:"dr\aw a card" and o:dr\aw find what
// o:"draw a card" and o:draw do, ft:"/\\r3" and ft:IVI0/\\ find Magical Hacker, whose
// flavour text holds `/\r3` and `IVI0/\/`, ft:"/\r3", ft:"/\" and ft:IVI0/\ nothing,
// and o:"-\-" nothing where o:"\--" finds the em dash's 3,350 cards (Nov 27, 2026;
// LOC-37). Sets, watermarks, borders and games keep a `\` as typed there: s:"dm\u" and
// wm:"orz\hov" find nothing.
export function escapesAsRead(value: string): string | null {
  return ENDS_IN_A_LONE_BACKSLASH.test(value) ? null : value.replace(/\\(.)/gsu, "$1");
}

// An odd run of `\` at the end: the last one has nothing after it to make plain.
const ENDS_IN_A_LONE_BACKSLASH = /(?:^|[^\\])(?:\\\\)*\\$/;

// Letters and digits only: for plain name words and the name order (decision 70), each
// letter read as nameLettersAsRead reads it (nameLowered). In Scryfall's names, nothing
// else from outside ASCII survives but a dash, a colon and ®.
export function foldName(text: SQL): SQL {
  return foldLettersAndDigits(lettersAsReadInSql(text));
}

// Letters and digits only, folded as unaccentedLower folds them: for artists and
// keywords.
export function foldLettersAndDigits(text: SQL): SQL {
  return sql`regexp_replace(${unaccentedLower(text)}, '[^a-z0-9]', '', 'g')`;
}

// A name's words folded as foldName folds letters, one space between them: an apostrophe
// goes (Smuggler's is smugglers), and each other run of marks and spaces is one space
// (Kiki-Jiki, Mirror Breaker is kiki jiki mirror breaker). For matching typed words to
// the start of a name's words, and typos to a name.
export function nameAsSpaced(text: SQL): SQL {
  const words = sql`regexp_replace(${nameLowered(text)}, '[''‘’]', '', 'g')`;
  return sql`btrim(regexp_replace(${words}, '[^a-z0-9]+', ' ', 'g'))`;
}

// What a name word and an exact name drop, and the name they are matched with. What
// Scryfall drops: a space, every ASCII mark but # + = ^ and ~, … « » ¿ ¡ ® ꞉ 、, the
// dashes, the curly quote marks, and a non-breaking hyphen, which it reads as a hyphen
// (#616). And U+0085, which Scryfall reads as a space, so bo U+0085 lt finds the 60
// cards of bo lt there and bolt's 40 here (#633, not followed), and a zero-width space,
// which the reader reads as a space (LOC-31), so a plain word never holds one.
// Every other character stays, so the name must hold it too: on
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

// The letters Unicode's decomposition leaves whole that Scryfall reads as others in a name
// word and an exact name, capitals too: on Scryfall ø and o find 22,007 cards, bølt, BØLT
// and bołt bolt's 40, þran thran's 27, aßault and AẞAULT assault's 43, phœnix phoenix's
// 37, ŋ ng's 4,800 and ŉ n's 22,125, and !"Phœnix Chick" finds Phoenix Chick, where ſoldier
// and ƒire find nothing and "lightning bølt", a quoted phrase, nothing (Nov 27, 2026;
// #652). A stored name is read so too (nameLowered), so a card named Bjørn would be
// found by bjørn and bjorn, though no card's name or flavour name holds one of these
// letters (Nov 27, 2026; LOC-84).
const LETTERS_AS_READ = new Map([
  ["æ", "ae"],
  ["ð", "d"],
  ["đ", "d"],
  ["ø", "o"],
  ["þ", "th"],
  ["ß", "ss"],
  ["ħ", "h"],
  ["ı", "i"],
  ["ĳ", "ij"],
  ["ĸ", "k"],
  ["ŀ", "l"],
  ["ł", "l"],
  ["ŉ", "n"],
  ["ŋ", "ng"],
  ["œ", "oe"],
  ["ŧ", "t"],
]);
const LETTERS_READ = [...LETTERS_AS_READ.keys()].join("");
const LETTER_AS_READ = new RegExp(`[${LETTERS_READ}]`, "giu");

// unaccentedLower keeps these letters, so a typed value is read through this before
// foldLettersAndDigits, and a stored name through nameLowered.
export function nameLettersAsRead(value: string): string {
  return value.replace(LETTER_AS_READ, (letter) => LETTERS_AS_READ.get(letter.toLowerCase())!);
}

// The capitals LETTER_AS_READ matches, by Unicode's simple case folding: ẞ for ß, but no
// I for ı, which folds to i. ĸ and ŉ have none.
const CAPITALS_READ = "ÆÐĐØÞẞĦĲĿŁŊŒŦ";

// A name folded as unaccentedLower folds it, each letter nameLettersAsRead reads as
// others read so first, capitals too, as a typed name word is: for the name folds.
export function nameLowered(text: SQL): SQL {
  return unaccentedLower(lettersAsReadInSql(text));
}

// The letters nameLettersAsRead reads as others, read so in SQL: those read as one letter
// by one translate, the others each by a replace. Written out, not sent as values, so the
// folded name column and the name indexes can be built on them; a change to the letters
// needs a migration building those again (decision 123). Æ is left to unaccentedLower.
function lettersAsReadInSql(text: SQL): SQL {
  const translated = sql`translate(${text}, ${TRANSLATED.from}, ${TRANSLATED.to})`;
  return REPLACED.reduce((read, { from, to }) => sql`replace(${read}, ${from}, ${to})`, translated);
}

const asRead = (letter: string) => nameLettersAsRead(letter).toLowerCase();
const quoted = (letters: string[]) => sql.raw(`'${letters.join("")}'`);
const LETTERS_IN_SQL = [...LETTERS_READ, ...CAPITALS_READ].filter((letter) => !/æ/i.test(letter));
const TRANSLATED_LETTERS = LETTERS_IN_SQL.filter((letter) => asRead(letter).length === 1);
const TRANSLATED = {
  from: quoted(TRANSLATED_LETTERS),
  to: quoted(TRANSLATED_LETTERS.map(asRead)),
};
const REPLACED = LETTERS_IN_SQL.filter((letter) => asRead(letter).length > 1).map((letter) => ({
  from: quoted([letter]),
  to: quoted([asRead(letter)]),
}));

// A typed name word as Scryfall matches it: composed, each letter read as
// nameLettersAsRead reads it and folded as unaccentedLower folds it, and without what it
// drops. A mark that stands apart from a letter stays, and no name holds one: on Scryfall
// goblin then a lone U+0301 or ≮ finds nothing, and b U+0301 olt too, where bo U+0301 lt,
// which composes into bólt, finds bolt's 40 cards (Nov 24, 2026). Two colons together
// stay too, and no name holds them: t:dragon date<2026-11-01 ::, ::: and !:: find
// nothing, where :, :%: and !":" give its 428 cards (Nov 27, 2026; #651).
export function nameWordAsMatched(value: string): string {
  const folded = [...value.normalize("NFC")]
    .map((character) =>
      /\p{L}/u.test(character)
        ? nameLettersAsRead(character)
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
        : character,
    )
    .join("")
    .toLowerCase();
  const characters = [...folded];
  return characters
    .filter(
      (character, i) =>
        (!DROPPED.has(character) ||
          (character === ":" && (characters[i - 1] === ":" || characters[i + 1] === ":"))) &&
        !/\s/.test(character),
    )
    .join("");
}

// A name as Scryfall matches a name word or an exact name with it (decisions 121 and
// 123). Names hold no space but the plain one.
export function nameAsMatched(text: SQL): SQL {
  return sql`translate(${nameLowered(text)}, ${DROPPED_IN_SQL}, '')`;
}

// A typed quoted phrase as Scryfall matches it with a name, keeping its marks and
// accents: composed, its escapes read (escapesAsRead), and each run of spaces one space,
// U+0085 and U+200B among them. Null where escapesAsRead gives null. On Scryfall
// "lightn\ing bolt" and "lightning bolt" with two spaces or a U+200B between the words
// find Lightning Bolt, "lightning bolt\" nothing, and goblin then a U+200B in quotes
// goblin's 259 cards (Nov 24, 2026; #617).
export function phraseAsMatched(value: string): string | null {
  const plain = escapesAsRead(value.normalize("NFC"));
  return plain === null ? null : plain.replace(/[\s\u0085\u200b]+/gu, " ");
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
