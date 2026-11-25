import { sql, type SQL } from "drizzle-orm";
import {
  marketPrice,
  marketPriceMeets,
  printingMarketPrice,
  printingMarketPriceMeets,
} from "@/db/prices";
import { cardPrinting, type Finish } from "@/db/schema";
import type { Term } from "@/lib/search/reader";
import { copy } from "./copies";
import { compared, numberValue } from "./stats";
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
  return {
    pair: priceIs(term, marketPrice(copy.scryfallId, copy.finish), (test) =>
      marketPriceMeets(copy.scryfallId, copy.finish, test),
    ),
    printing: priceIs(term, printingMarketPrice(cardPrinting.scryfallId), (test) =>
      printingMarketPriceMeets(cardPrinting.scryfallId, test),
    ),
  };
}

// `shopprice<5` (ours) compares the copy's shop price. A copy with no shop price never
// meets it, so -shopprice<5 keeps it (Ronny, Nov 1, 2026), and a card with no fitting
// copy never matches it, with a minus sign or without.
function shopPriceCondition(term: Term): CopyCondition {
  const meets = compared(copy.shopPrice, term.comparison, numberValue(term));
  return { pair: sql`coalesce(${meets}, false)`, printing: NEEDS_A_COPY };
}

const FOIL: Finish = "foil";

// `usdfoil<5` compares the printing's foil market price, as Scryfall's does: a fact of
// the printing, so every copy of it fits, nonfoil too (decision 99). A printing with no
// foil price meets no comparison, so a minus sign finds it.
function usdFoilCondition(term: Term): SQL {
  const foil = sql`${FOIL}`;
  return priceIs(term, marketPrice(cardPrinting.scryfallId, foil), (test) =>
    marketPriceMeets(cardPrinting.scryfallId, foil, test),
  );
}

// A market price against the term's value: `meets` tests it against a number in one
// list of prices, hashed once. A stat is the printing's own, which that list can't read,
// so against one the price is looked up for each printing and copy, `lookup` (0.56 s of
// t:creature usd>tou on the full card database, where usd>4 takes 0.19 s; Nov 24, 2026).
function priceIs(term: Term, lookup: SQL, meets: (test: (price: SQL) => SQL) => SQL): SQL {
  const value = numberValue(term);
  if (value.kind === "stat") return compared(lookup, term.comparison, value);
  return meets((price) => compared(price, term.comparison, value));
}
