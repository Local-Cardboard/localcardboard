import { sql, type SQL } from "drizzle-orm";

// Name lookups and kw: fold queries and stored values alike. NFD separates accents
// but leaves Æ intact, so old printings of Aether need an explicit replacement.
export function unaccentedLower(text: SQL): SQL {
  return sql`lower(regexp_replace(normalize(regexp_replace(${text}, '[Ææ]', 'ae', 'g'), NFD),
    '[\\u0300-\\u036f]', '', 'g'))`;
}

// A typed value with each curly quote mark made straight, for a word that compares it
// with text as written: card names, type lines, rules text and flavour text hold only
// straight marks, and Scryfall matches a curly one as the straight one, in a plain
// value, a quoted one or a pattern (research note §2, "Quote marks").
export function straightQuoteMarks(value: string): string {
  return value.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
}

// Letters and digits only: for plain name words and the name order (decision 70). In
// Scryfall's names, nothing else from outside ASCII survives but a dash, a colon and ®.
export function foldName(text: SQL): SQL {
  return sql`regexp_replace(${unaccentedLower(text)}, '[^a-z0-9]', '', 'g')`;
}
