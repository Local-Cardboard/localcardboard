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
// the left (`---` is `—-`), as the em dash. No card's name or text holds either
// (research note §2, "Other typed marks").
export function marksAsRead(value: string): string {
  return straightQuoteMarks(value).replace(/–|--/g, "—");
}

// Letters and digits only: for plain name words and the name order (decision 70). In
// Scryfall's names, nothing else from outside ASCII survives but a dash, a colon and ®.
export function foldName(text: SQL): SQL {
  return sql`regexp_replace(${unaccentedLower(text)}, '[^a-z0-9]', '', 'g')`;
}
