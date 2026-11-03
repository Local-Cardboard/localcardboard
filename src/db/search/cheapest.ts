import { sql, type SQL } from "drizzle-orm";
import { cardPrinting, type Finish } from "@/db/schema";
import { PROVIDER } from "@/lib/mtgjson/csv";
import { card, searchable } from "./card-printings";
import { inList } from "./compare";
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

// The finishes cheapest:usd reads, and the printing's market price in each, in that
// order, for COALESCE to take the first.
const finishesRead = inList([...CHEAPEST_PRICE_ORDER]);
const marketPriceByFinish = CHEAPEST_PRICE_ORDER.map(
  (finish) => sql`min(price) FILTER (WHERE finish = ${finish})`,
);
const marketPricesInOrder = sql.join(marketPriceByFinish, sql`, `);

// A card's lowest market price leaves out its printings in memorabilia sets
// (gold-bordered World Championship decks, Collectors' Edition, 30th Anniversary), as
// Scryfall's does: Counterspell is fca 4 ($1.76), not wc00 tvdl61b ($1.36), even with
// include:extras; Chaos Orb 2ed 236, not ced 236. Yet a memorabilia printing at that
// price is found: with include:extras, Circle of Protection: Red's wc04 jn13sb ($0.17)
// beside ice 15 and 8ed 13 (Nov 2, 2026). So a card with a market price only in
// memorabilia sets has no lowest and isn't found, as on Scryfall: Black Lotus (ced 233,
// 30a 228), Aswan Jaguar (pmic 1 alone), with include:extras too (#48 review).
const notMemorabilia = sql`NOT ${setTypeIs("memorabilia")}`;

// Every card's cheapest printings, worked out once for the search: every printing at
// the card's lowest market price, so a tie finds each (Scryfall: `t:goblin cheapest:usd` 545
// cards, 561 printings). From searchable printings, as a card's history is read
// (card-printings.ts). `IS TRUE`, as cardsWhose, so Postgres hashes the list.
const cheapestPrinting: SQL = sql`(${cardPrinting.scryfallId} IN (
  SELECT scryfall_id FROM (
    SELECT ${cardPrinting.scryfallId} AS scryfall_id, priced.price,
      min(priced.price) FILTER (WHERE ${notMemorabilia}) OVER (PARTITION BY ${card}) AS lowest
    FROM ${cardPrinting}
    JOIN (
      SELECT scryfall_id, COALESCE(${marketPricesInOrder}) AS price
      FROM card_price
      WHERE provider = ${PROVIDER} AND finish IN (${finishesRead})
      GROUP BY scryfall_id
    ) AS priced ON priced.scryfall_id = ${cardPrinting.scryfallId}
    WHERE ${searchable}
  ) AS each_printing
  WHERE price = lowest)) IS TRUE`;
