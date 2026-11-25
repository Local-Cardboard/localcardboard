import { sql, type SQL } from "drizzle-orm";
import type { Term } from "@/lib/search/reader";
import {
  cardsWhose,
  cardsWhoseEveryGame,
  cardTotals,
  everyGameTotals,
  frontArt,
  paperPrintCount,
  paperSetCount,
  printCount,
  printingsWhoseTotal,
  setCount,
} from "./card-printings";
import { compared, numberValue } from "./stats";
import type { WordGroup } from "./word-group";

// The print counts (#123), as Scryfall counts a card's printings (research note §2,
// "Print counts"): every printing of the card, whatever the rest of the search matches.
// prints and sets count its digital-only printings too, and paperprints and papersets
// those in a paper set (#166; the counts in card-printings.ts).
export const printCountWords: WordGroup = {
  conditions: {
    prints: (term) => countIs(printCount, everyGame, term),
    paperprints: (term) => countIs(paperPrintCount, everyGame, term),
    sets: (term) => countIs(setCount, everyGame, term),
    papersets: (term) => countIs(paperSetCount, everyGame, term),
    illustrations: (term) => countIs(illustrationCount, shown, term),
  },
};

// The printings a count reads: the shown ones, or every game's (card-printings.ts).
const shown = { cardsWhose, totals: cardTotals };
const everyGame = { cardsWhose: cardsWhoseEveryGame, totals: everyGameTotals };

// The front face's artwork, one a printing: Scryfall's !"Legion's Landing"
// illustrations=1, though one printing's back has art of its own. A variation's art
// counts (!"Reality Ripple" illustrations=2), and a printing with no art adds none
// (!"Whiteout" illustrations=1; Nov 2, 2026).
const illustrationCount = sql`count(DISTINCT ${frontArt})`;

// A card's count against the term's value. A stat is each printing's own, which the
// card's grouped printings can't read, so against one each printing is joined to its
// card's count (printingsWhoseTotal): t:creature prints>tou finds 6,012 cards on
// Scryfall, where its print count is above any face's toughness (Nov 24, 2026).
function countIs(count: SQL, printings: typeof shown, term: Term): SQL {
  const value = numberValue(term);
  if (value.kind === "number") return printings.cardsWhose(compared(count, term.comparison, value));
  return printingsWhoseTotal(printings.totals(count), (total) =>
    compared(total, term.comparison, value),
  );
}
