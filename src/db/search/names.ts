import { sql, type SQL } from "drizzle-orm";
import { foldName, unaccentedLower } from "@/db/fold";
import { cardPrinting } from "@/db/schema";
import type { Term } from "@/lib/search/reader";

// Name words, as Scryfall matches them (research note §2). A plain word or a quoted
// phrase matches inside names, ignoring accents, capitals, spaces and punctuation, so
// `limdul` finds Lim-Dûl the Necromancer and `bolt` finds Boltwing Marauder. An exact
// name (`!`) is a whole name or one face's name, ignoring only accents and capitals,
// so `!wasteland` doesn't find Waste Land.
export function nameCondition(term: Term): SQL {
  const value = sql`${term.value}::text`;
  if (term.exact) return sql`${cardPrinting.exactNames} @> ARRAY[${unaccentedLower(value)}]`;
  // A word with no letters or digits left would match every name; it matches none.
  const folded = foldName(value);
  return sql`(${folded} <> '' AND ${cardPrinting.foldedName} LIKE '%' || ${folded} || '%')`;
}
