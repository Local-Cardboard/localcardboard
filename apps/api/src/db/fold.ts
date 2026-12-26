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
// a hyphen, which it pairs with none (LOC-27).
export function marksAsRead(value: string): string {
  return straightQuoteMarks(value).replace(/–|--/g, "—").replaceAll("\u2011", "-");
}

// A typed value as Scryfall reads it against a card's name, text, type line or collector
// number, quoted or not, after its marks (marksAsRead): each `\` makes the character
// after it plain. Null when the last `\` has nothing after it, which matches nothing
// there: o:dr\aw is o:draw (LOC-37). Sets, watermarks, borders and games keep a `\` as
// typed there, so s:"dm\u" finds nothing.
export function escapesAsRead(value: string): string | null {
  return ENDS_IN_A_LONE_BACKSLASH.test(value) ? null : value.replace(/\\(.)/gsu, "$1");
}

const ENDS_IN_A_LONE_BACKSLASH = /(?:^|[^\\])(?:\\\\)*\\$/;

export function foldName(text: SQL): SQL {
  return foldLettersAndDigits(lettersAsReadInSql(text));
}

export function foldLettersAndDigits(text: SQL): SQL {
  return onlyAsciiLettersAndDigits(unaccentedLower(text));
}

export function onlyAsciiLettersAndDigits(lowered: SQL): SQL {
  return sql`regexp_replace(${lowered}, '[^a-z0-9]', '', 'g')`;
}

export function nameAsSpaced(text: SQL): SQL {
  const words = sql`regexp_replace(${nameLowered(text)}, '[''‘’]', '', 'g')`;
  return sql`btrim(regexp_replace(${words}, '[^a-z0-9]+', ' ', 'g'))`;
}

// What a name word and an exact name drop, and the name they are matched with. What
// Scryfall drops: a space, every ASCII mark but # + = ^ and ~, … « » ¿ ¡ ® ꞉ 、, the
// dashes, the curly quote marks, and a non-breaking hyphen, which it reads as a hyphen
// (#616). And U+0085, which Scryfall reads as a space, where we drop it (#633, not
// followed), and a zero-width space, which the reader reads as a space (LOC-31), so a
// plain word never holds one. Every other character stays, so the name must hold it
// too: `+` finds +2 Mace alone, and `drag★on` nothing (research note §2, "Marks in a
// name word" and "Exact names and quoted phrases").
const DROPPED_FROM_NAMES = ` !"$%&'()*,-./:;<>?@[\\]_\`{|}…«»¿¡®꞉、–—‘’“”\u0085\u200b\u2011`;
const DROPPED = new Set(DROPPED_FROM_NAMES);
// Written out, not sent as a value, so the exact names index can be built on it; a change
// to the list needs a migration building that index again.
const DROPPED_IN_SQL = sql.raw(`'${DROPPED_FROM_NAMES.replaceAll("'", "''")}'`);

// The letters Unicode's decomposition leaves whole that Scryfall reads as others in a name
// word and an exact name, capitals too: bølt finds bolt, and þran thran, but a quoted
// phrase keeps them (#652). A stored name is read so too (nameLowered), so a card named
// Bjørn would be found by bjørn and bjorn (LOC-84).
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

export function nameLettersAsRead(value: string): string {
  return value.replace(LETTER_AS_READ, (letter) => LETTERS_AS_READ.get(letter.toLowerCase())!);
}

// The capitals LETTER_AS_READ matches, by Unicode's simple case folding: ẞ for ß, but no
// I for ı, which folds to i. ĸ and ŉ have none.
const CAPITALS_READ = "ÆÐĐØÞẞĦĲĿŁŊŒŦ";

export function nameLowered(text: SQL): SQL {
  return unaccentedLower(lettersAsReadInSql(text));
}

// The letters nameLettersAsRead reads as others, read so in SQL: those read as one letter
// by one translate, the others each by a replace. Written out, not sent as values, so the
// folded name column and the name indexes can be built on them; a change to the letters
// needs a migration building those again. Æ is left to unaccentedLower.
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
// drops. A mark that stands apart from a letter stays, and no name holds one, so a lone
// U+0301 finds nothing, though bo U+0301 lt composes into bólt and finds bolt. Two colons
// together stay too, and no name holds them, so :: finds nothing where : finds every
// card (#651).
export function nameWordAsMatched(value: string): string {
  const folded = lettersLowered(
    value.normalize("NFC").replace(/(?![a-zA-Z])\p{L}/gu, (letter) =>
      nameLettersAsRead(letter)
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, ""),
    ),
  );
  return folded.replace(/[^a-z0-9]/gu, (character, index: number) => {
    if (character === ":" && (folded[index - 1] === ":" || folded[index + 1] === ":")) return ":";
    return DROPPED.has(character) || /\s/.test(character) ? "" : character;
  });
}

export function nameAsMatched(text: SQL): SQL {
  return sql`translate(${nameLowered(text)}, ${DROPPED_IN_SQL}, '')`;
}

const DROPPED_CHARACTERS = new RegExp(`[${DROPPED_FROM_NAMES.replace(/[\\\]^-]/g, "\\$&")}]`, "g");
const ASCII_ONLY = /^[\x00-\x7f]*$/;

// JavaScript equivalent of nameAsMatched(SQL), so building card_name_index avoids nested
// translate/replace/normalize/regexp_replace calls in Postgres for every row.
export function nameAsMatchedText(value: string): string {
  const lowered = ASCII_ONLY.test(value)
    ? value.toLowerCase()
    : lettersLowered(
        nameLettersAsRead(value)
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, ""),
      );
  return lowered.replace(DROPPED_CHARACTERS, "");
}

// A typed quoted phrase as Scryfall matches it with a name, keeping its marks and
// accents: composed, its escapes read (escapesAsRead), and each run of spaces one space,
// U+0085 and U+200B among them. Null where escapesAsRead gives null (#617).
export function phraseAsMatched(value: string): string | null {
  const plain = escapesAsRead(value.normalize("NFC"));
  return plain === null ? null : plain.replace(/[\s\u0085\u200b]+/gu, " ");
}

// A name with its capitals and Æ folded, as Scryfall folds them for a quoted phrase:
// "ÆTHER VIAL" finds Aether Vial, and "lim-dul" finds no Lim-Dûl (#617). pg_c_utf8 lowers
// every alphabet's capitals, one letter at a time, whatever the database's locale. Plain
// lower() in a database whose locale is C leaves Û and Æ alone (LCB-159). Composed first,
// as phraseAsMatched composes what is typed; a name of ASCII alone, a byte a letter, is
// composed already, and normalize() is slow. The search daemon's snapshot folds names with
// this too.
export function phraseCaseFolded(text: SQL): SQL {
  const composed = sql`CASE WHEN octet_length(${text}) = length(${text}) THEN ${text}
    ELSE normalize(${text}, NFC) END`;
  return sql`replace(lower((${composed}) COLLATE pg_c_utf8), 'æ', 'ae')`;
}

// A typed quoted phrase folded as phraseCaseFolded folds a name. Postgres and the search
// daemon both match this value, so they agree.
export function phraseValueCaseFolded(value: string): string {
  return lettersLowered(value).replaceAll("æ", "ae");
}

// A typed value lowered as Postgres's lower() lowers it, each letter on its own: Σ is σ at
// a word's end too, and İ is i, not i and a dot (LCB-159).
export function lettersLowered(value: string): string {
  return value.replaceAll("Σ", "σ").replaceAll("İ", "i").toLowerCase();
}

// A shop's name, or the typed part of one, as shop: compares them. As above, İ is i. ς is σ,
// because a word typed in small letters ends in ς. shopsWhere (shops.ts) folds a stored name the
// same way in SQL.
export function shopNameFolded(value: string): string {
  return value.replaceAll("İ", "i").toLowerCase().replaceAll("ς", "σ");
}

// Whether a typed value holds a control character Scryfall keeps in the word it touches,
// which the folds above would drop: a name word, an artist, a keyword or a tag name
// holding one names nothing. Not a tab, a line feed, a vertical tab, a form feed, a
// carriage return or U+0085: bolt after one of those still finds bolt.
export function holdsControlCharacter(value: string): boolean {
  return CONTROL_CHARACTER.test(value);
}

const CONTROL_CHARACTER = /[\x01-\x08\x0e-\x1f\x7f-\x84\x86-\x9f]/;
