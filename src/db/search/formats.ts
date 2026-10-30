import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import type { Term } from "@/lib/search/reader";
import { canonicalValue } from "@/lib/search/words";
import { inList } from "./compare";
import type { WordGroup } from "./word-group";

// Formats and games (#73), as Scryfall matches them (research note §1.11 and §2).
export const formatWords: WordGroup = {
  conditions: {
    f: (term) => legalityCondition(term, ["legal", "restricted"]),
    banned: (term) => legalityCondition(term, ["banned"]),
    restricted: (term) => legalityCondition(term, ["restricted"]),
    game: gameCondition,
  },
};

// `f:modern` finds the printings legal in Modern, a card restricted there counting as
// legal (Scryfall's !"Sol Ring" f:vintage finds it; Oct 30, 2026); `banned:` and
// `restricted:` those banned or restricted there. The format may be one of Scryfall's
// shortcuts (f:edh is f:commander), which the words module has already checked.
function legalityCondition(term: Term, legalities: string[]): SQL {
  const format = canonicalValue(term.word, term.value) ?? term.value;
  return sql`${cardPrinting.legalities}->>${format} IN (${inList(legalities)})`;
}

// `game:arena` finds the paper printings that are also on Arena: we keep no other
// printings (decision 31).
function gameCondition(term: Term): SQL {
  return sql`${cardPrinting.games} ? ${term.value.toLowerCase()}`;
}
