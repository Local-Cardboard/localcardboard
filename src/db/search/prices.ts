import { sql, type SQL } from "drizzle-orm";
import { marketPriceMeets, printingMarketPriceMeets } from "@/db/prices";
import type { Finish } from "@/db/schema";
import { cardPrinting } from "@/db/schema";
import type { Term } from "@/lib/search/reader";
import { operator } from "./compare";
import { copy } from "./copies";
import { NEEDS_A_COPY, type CopyCondition, type WordGroup } from "./word-group";

// The price words (#109): copy words, so a shop counts only when one copy fits the
// price with the rest of the search (decisions 65 and 68). Research note §2, "Prices".
export const priceWords: WordGroup = {
  conditions: { usdfoil: usdFoilCondition },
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
  const meets = (price: SQL) => comparison(price, term);
  return {
    pair: marketPriceMeets(copy.scryfallId, copy.finish, meets),
    printing: printingMarketPriceMeets(cardPrinting.scryfallId, meets),
  };
}

// `shopprice<5` (ours) compares the copy's shop price. A copy with no shop price never
// meets it, so -shopprice<5 keeps it (Ronny, Nov 1, 2026), and a card with no fitting
// copy never matches it, with a minus sign or without.
function shopPriceCondition(term: Term): CopyCondition {
  const meets = comparison(copy.shopPrice, term);
  return { pair: sql`coalesce(${meets}, false)`, printing: NEEDS_A_COPY };
}

// `usdfoil<5` compares the printing's foil market price, as Scryfall's does: a fact of
// the printing, so every copy of it fits, nonfoil too (decision 99). A printing with no
// foil price meets no comparison, so a minus sign finds it.
const FOIL: Finish = "foil";

function usdFoilCondition(term: Term): SQL {
  return marketPriceMeets(cardPrinting.scryfallId, sql`${FOIL}`, (price) =>
    comparison(price, term),
  );
}

function comparison(marketOrShopPrice: SQL, term: Term): SQL {
  return sql`${marketOrShopPrice} ${operator(term.comparison)} ${term.value}::numeric`;
}
