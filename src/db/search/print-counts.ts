import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import type { Term } from "@/lib/search/reader";
import { cardsWhose } from "./card-printings";
import { operator } from "./compare";
import type { WordGroup } from "./word-group";

// The print counts (#123), as Scryfall counts a card's printings (research note §2,
// "Print counts"): every printing of the card, whatever the rest of the search matches.
export const printCountWords: WordGroup = {
  conditions: {
    prints: (term) => countIs(printCount, term),
    paperprints: (term) => countIs(printCount, term),
    sets: (term) => countIs(setCount, term),
    papersets: (term) => countIs(setCount, term),
    illustrations: (term) => countIs(illustrationCount, term),
  },
};

// Scryfall's prints and sets leave out variations (!"Shivan Dragon" paperprints=49,
// though 50 paper printings are listed, 5ed 267† a variation; Nov 2, 2026). Our card
// file holds only paper printings (decision 31), so prints counts what paperprints
// does, and sets what papersets does: Scryfall's prints counts digital ones too
// (!"Lightning Bolt" prints>75, paperprints=69).
const counted = sql`NOT ${cardPrinting.variation}`;
const printCount = sql`count(*) FILTER (WHERE ${counted})`;
const setCount = sql`count(DISTINCT ${cardPrinting.setCode}) FILTER (WHERE ${counted})`;

// One artwork a printing, its front face's for a two-faced one: Scryfall's
// !"Legion's Landing" illustrations=1, though one printing's back has art of its own.
// A variation's art counts (!"Reality Ripple" illustrations=2), and a printing with no
// art adds none (!"Whiteout" illustrations=1; Nov 2, 2026).
const illustrationCount = sql`count(DISTINCT ${cardPrinting.illustrationIds}[1])`;

function countIs(count: SQL, term: Term): SQL {
  return cardsWhose(sql`${count} ${operator(term.comparison)} ${term.value}::numeric`);
}
