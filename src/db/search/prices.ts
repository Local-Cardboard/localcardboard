import { sql, type SQL } from "drizzle-orm";
import { marketPrice, printingMarketPrice } from "@/db/prices";
import { cardPrinting } from "@/db/schema";
import type { Term } from "@/lib/search/reader";
import { operator } from "./compare";
import { copy } from "./copies";
import type { CopyCondition, WordGroup } from "./word-group";

// The price words (#109): copy words, so a shop counts only when one copy fits the
// price with the rest of the search (decisions 65 and 68). Research note §2, "Prices".
export const priceWords: WordGroup = {
  copyConditions: {
    usd: usdCondition,
    shopprice: shopPriceCondition,
  },
};

// `usd<5` compares TCGplayer's market price, as on Scryfall: on a copy, the printing's
// price in the copy's finish; for a card with no fitting copy, the printing's one price,
// nonfoil, else foil, else etched, as Scryfall reads it. A missing price meets no
// comparison, so a minus sign finds it, as edhrec's missing rank does.
function usdCondition(term: Term): CopyCondition {
  return {
    pair: compared(marketPrice(copy.scryfallId, copy.finish), term),
    printing: compared(printingMarketPrice(cardPrinting.scryfallId), term),
  };
}

// `shopprice<5` (ours) compares the copy's shop price. A copy with no shop price never
// meets it, so -shopprice<5 keeps it (Ronny, Nov 1, 2026), and a card with no fitting
// copy can't meet it.
function shopPriceCondition(term: Term): CopyCondition {
  return { pair: compared(copy.shopPrice, term), printing: sql`false` };
}

function compared(price: SQL, term: Term): SQL {
  return sql`coalesce(${price} ${operator(term.comparison)} ${term.value}::numeric, false)`;
}
