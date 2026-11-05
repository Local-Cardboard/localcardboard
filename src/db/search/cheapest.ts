import { sql, type SQL } from "drizzle-orm";
import { marketPricesByFinish } from "@/db/prices";
import { cardPrinting, type Finish } from "@/db/schema";
import { cardKey, isShown } from "@/db/shown-printings";
import { setTypeIs } from "./set-lookup";
import type { WordGroup } from "./word-group";

// cheapest:usd (#144): a test of the printing, as on Scryfall, not a display option:
// true of each card's cheapest printing of all its printings, whatever the rest of the
// search matches, so `s:lea cheapest:usd` finds no Counterspell, and a card with no
// market price isn't found. Research note §2, "prefer:usd-low, usd-high and cheapest:usd".
// prefer:usd-low, which picks among the matching printings, is in representative.ts.
export const cheapestWords: WordGroup = {
  conditions: { cheapest: () => cheapestPrinting },
};

// The market price cheapest:usd reads: the nonfoil one, else the foil, never the
// etched, unlike usd and prefer:usd-low (Sliver Gravemother: cmm 707, foil $21.19, not
// cmm 782, etched only, $2.41; Nov 2, 2026).
const CHEAPEST_PRICE_ORDER: readonly Finish[] = ["nonfoil", "foil"];

// Each printing's market price as cheapest:usd reads it, from the price module, the one
// reader of market prices.
const priced = marketPricesByFinish(CHEAPEST_PRICE_ORDER);

// A card's lowest market price leaves out its printings in memorabilia sets
// (gold-bordered World Championship decks, Collectors' Edition, 30th Anniversary), as
// Scryfall's does: Counterspell is fca 4 ($1.76), not wc00 tvdl61b ($1.36), even with
// include:extras; Chaos Orb 2ed 236, not ced 236. Yet a memorabilia printing at that
// price is found: with include:extras, Circle of Protection: Red's wc04 jn13sb ($0.17)
// beside ice 15 and 8ed 13 (Nov 2, 2026). So a card with a market price only in
// memorabilia sets has no lowest and isn't found, as on Scryfall: Black Lotus (ced 233,
// 30a 228), Aswan Jaguar (pmic 1 alone), with include:extras too (#48 review).
const memorabilia = setTypeIs("memorabilia");
const notMemorabilia = sql`NOT ${memorabilia}`;

// Every card's cheapest printings, worked out once for the search: every printing at
// the card's lowest market price, so a tie finds each (Scryfall: `t:goblin cheapest:usd` 545
// cards, 561 printings). From shown printings (shown-printings.ts), as a card's history
// is read (card-printings.ts). `IS TRUE`, as cardsWhose, so Postgres hashes the list.
const cheapestPrinting: SQL = sql`(${cardPrinting.scryfallId} IN (
  SELECT scryfall_id FROM (
    SELECT ${cardPrinting.scryfallId} AS scryfall_id, priced.price,
      min(priced.price) FILTER (WHERE ${notMemorabilia}) OVER (PARTITION BY ${cardKey}) AS lowest
    FROM ${cardPrinting}
    JOIN ${priced} AS priced ON priced.scryfall_id = ${cardPrinting.scryfallId}
    WHERE ${isShown}
  ) AS each_printing
  WHERE price = lowest)) IS TRUE`;
