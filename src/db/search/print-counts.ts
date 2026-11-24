import { sql, type SQL } from "drizzle-orm";
import type { Term } from "@/lib/search/reader";
import {
  cardsWhose,
  cardsWhoseEveryGame,
  frontArt,
  paperPrintCount,
  paperSetCount,
  printCount,
  setCount,
} from "./card-printings";
import { numberIn, operator } from "./compare";
import type { WordGroup } from "./word-group";

// The print counts (#123), as Scryfall counts a card's printings (research note §2,
// "Print counts"): every printing of the card, whatever the rest of the search matches.
// prints and sets count its digital-only printings too, and paperprints and papersets
// those in a paper set (#166; the counts in card-printings.ts).
export const printCountWords: WordGroup = {
  conditions: {
    prints: (term) => cardsWhoseEveryGame(countIs(printCount, term)),
    paperprints: (term) => cardsWhoseEveryGame(countIs(paperPrintCount, term)),
    sets: (term) => cardsWhoseEveryGame(countIs(setCount, term)),
    papersets: (term) => cardsWhoseEveryGame(countIs(paperSetCount, term)),
    illustrations: (term) => cardsWhose(countIs(illustrationCount, term)),
  },
};

// The front face's artwork, one a printing: Scryfall's !"Legion's Landing"
// illustrations=1, though one printing's back has art of its own. A variation's art
// counts (!"Reality Ripple" illustrations=2), and a printing with no art adds none
// (!"Whiteout" illustrations=1; Nov 2, 2026).
const illustrationCount = sql`count(DISTINCT ${frontArt})`;

function countIs(count: SQL, term: Term): SQL {
  return sql`${count} ${operator(term.comparison)} ${numberIn(term)}`;
}
