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

// Whether a typed value holds a control character Scryfall keeps in the word it touches,
// which the folds above would drop: a name word, an artist, a keyword or a tag name
// holding one names nothing (bolt then U+0001 finds no card; Nov 23, 2026). Not a tab, a
// line feed, a vertical tab, a form feed, a carriage return or U+0085, after which bolt
// finds bolt's 40 cards (Nov 23 and 24).
export function holdsControlCharacter(value: string): boolean {
  return CONTROL_CHARACTER.test(value);
}

const CONTROL_CHARACTER = /[\x01-\x08\x0e-\x1f\x7f-\x84\x86-\x9f]/;
