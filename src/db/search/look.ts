import { sql, type SQL } from "drizzle-orm";
import { foldName } from "@/db/fold";
import { cardPrinting } from "@/db/schema";
import type { Term } from "@/lib/search/reader";
import { operator } from "./compare";
import type { WordGroup } from "./word-group";

// Who drew a printing and how it looks (#41, built in parts from #78), as Scryfall
// matches them (research note §1.9 and §2).
export const lookWords: WordGroup = {
  conditions: {
    a: artistCondition,
    artists: artistCountCondition,
  },
};

// `a:"john avon"` matches inside the printing's artist, ignoring capitals, accents,
// spaces and punctuation, as a plain name word does: Scryfall's a:johnavon finds what
// a:"john avon" does, and a:"avon & david" John Avon & David Martin's printings. The
// artist names every face's, so either face matches. A value with no letter or digit
// left matches every printing, as on Scryfall (t:pest a:"&"; Oct 30, 2026).
function artistCondition(term: Term): SQL {
  const folded = foldName(sql`${term.value}::text`);
  return sql`${cardPrinting.foldedArtist} LIKE '%' || ${folded} || '%'`;
}

// `artists>1` compares the number of the printing's artists: two on one face, or
// different ones on two faces, count 2; one on both faces 1 (Oct 30, 2026).
function artistCountCondition(term: Term): SQL {
  return sql`${cardPrinting.artistCount} ${operator(term.comparison)} ${term.value}::numeric`;
}
