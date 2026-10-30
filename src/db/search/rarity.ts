import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import type { Term } from "@/lib/search/reader";
import { inList, operator } from "./compare";
import type { WordGroup } from "./word-group";

// Rarity and EDHREC rank (#72), as Scryfall matches them (research note §1.7 and §2).
export const rarityWords: WordGroup = {
  conditions: {
    r: rarityCondition,
    edhrec: edhrecRankCondition,
  },
};

// Scryfall's rarities in the order r> and r< compare them: special between rare and
// mythic, and bonus above mythic (r>rare r<mythic finds the 358 special printings, r>mythic
// the 9 bonus ones; Oct 30, 2026; research note §2). Each also goes by its first letter.
const RARITIES = ["common", "uncommon", "rare", "special", "mythic", "bonus"];

// `r>=r` finds the printings whose rarity compares so with the one named, by its place
// in that order. The words module has already turned away a rarity Scryfall doesn't
// have. A printing whose rarity isn't in that order matches nothing.
function rarityCondition(term: Term): SQL {
  const typed = term.value.toLowerCase();
  const wanted = RARITIES.findIndex((rarity) => rarity === typed || rarity[0] === typed);
  const order = sql`ARRAY[${inList(RARITIES)}]`;
  const place = sql`array_position(${order}, ${cardPrinting.rarity})`;
  return sql`coalesce(${place} ${operator(term.comparison)} ${wanted + 1}, false)`;
}

// `edhrec<100` compares the printing's EDHREC rank (1 is the most played). A card
// without one, a basic land among them, matches no comparison (Scryfall's !"Plains"
// edhrec>=0 finds nothing; Oct 30, 2026), so a minus sign finds it: -edhrec<1 is "not
// ranked below 1", as Scryfall's syntax guide reads a minus sign (research note §2).
function edhrecRankCondition(term: Term): SQL {
  return sql`coalesce(${cardPrinting.edhrecRank} ${operator(term.comparison)} ${term.value}::numeric, false)`;
}
