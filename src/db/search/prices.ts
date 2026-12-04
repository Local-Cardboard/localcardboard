import { sql, type SQL } from "drizzle-orm";
import {
  marketPrice,
  marketPriceMeets,
  printingMarketPrice,
  printingMarketPriceMeets,
} from "@/db/prices";
import { cardPrinting, type Finish } from "@/db/schema";
import type { Term } from "@/lib/search/reader";
import { compared, numberValue } from "./compare";
import { copy } from "./copies";
import { NEEDS_A_COPY, type CopyCondition, type WordGroup } from "./word-group";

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

function shopPriceCondition(term: Term): CopyCondition {
  const meets = compared(copy.shopPrice, term.comparison, numberValue(term));
  return { pair: sql`coalesce(${meets}, false)`, printing: NEEDS_A_COPY };
}

const FOIL: Finish = "foil";

// `usdfoil<5` compares the printing's foil market price, as Scryfall's does: a fact of
// the printing, so every copy of it fits, nonfoil too (decision 65). A printing with no
// foil price meets no comparison, so a minus sign finds it.
function usdFoilCondition(term: Term): SQL {
  const foil = sql`${FOIL}`;
  return priceIs(term, marketPrice(cardPrinting.scryfallId, foil), (test) =>
    marketPriceMeets(cardPrinting.scryfallId, foil, test),
  );
}

function priceIs(term: Term, lookup: SQL, meets: (test: (price: SQL) => SQL) => SQL): SQL {
  const value = numberValue(term);
  if (value.kind === "stat") return compared(lookup, term.comparison, value);
  return meets((price) => compared(price, term.comparison, value));
}
