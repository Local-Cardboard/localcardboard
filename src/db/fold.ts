import { sql, type SQL } from "drizzle-orm";

// Name folding, shared by the name lookup columns in the schema and by name search, so
// a search folds what it looks for exactly as the columns fold names; keywords are
// folded the same way, for kw:. normalize takes
// each accented letter apart so the accent can be dropped: û becomes u. Æ doesn't come
// apart, and old printings spell Aether with it, so it becomes ae.

// Lower-cased, without accents: for exact names.
export function unaccentedLower(text: SQL): SQL {
  return sql`lower(regexp_replace(normalize(regexp_replace(${text}, '[Ææ]', 'ae', 'g'), NFD),
    '[\\u0300-\\u036f]', '', 'g'))`;
}

// Letters and digits only: for plain name words and the name order (decision 70). In
// Scryfall's names, nothing else from outside ASCII survives but a dash, a colon and ®.
export function foldName(text: SQL): SQL {
  return sql`regexp_replace(${unaccentedLower(text)}, '[^a-z0-9]', '', 'g')`;
}
