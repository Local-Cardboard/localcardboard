import { sql, type SQL } from "drizzle-orm";
import {
  marketPriceMeets,
  marketPriceMeetsJoin,
  printingMarketPriceMeets,
  printingMarketPriceMeetsJoin,
} from "@/db/prices";
import type { TimedRead } from "@/db/query";
import { cardPrinting, type Finish } from "@/db/schema";
import { countedShops, listCountedShops, shopsOutside } from "@/db/shops";
import { ANY_LANGUAGE, readLanguage } from "@/lib/search/languages";
import { readValue } from "@/lib/search/read";
import type { Term } from "@/lib/search/reader";
import { copy } from "./copies";
import { compared, numberValue } from "./sql-helpers";
import {
  missingShopWarning,
  NEEDS_A_COPY,
  type CopyCondition,
  type KeptWarning,
  type SearchContext,
  type WordGroup,
} from "./word-group";

// The copy words: each tests a shop's copy, and a printing without a fitting copy
// (docs/agents/search-words.md).
export const copyWords: WordGroup = {
  conditions: { usdfoil: usdFoilCondition },
  copyConditions: {
    lang: languageCondition,
    usd: usdCondition,
    shopprice: shopPriceCondition,
    shop: shopCondition,
  },
  copyIsWords: {
    foil: () => finish("foil"),
    nonfoil: () => finish("nonfoil"),
    etched: () => finish("etched"),
  },
  keptWarnings: { shop: shopWarning },
};

function finish(name: Finish): CopyCondition {
  return {
    pair: sql`${copy.finish} = ${name}`,
    printing: sql`${cardPrinting.finishes} ? ${name}`,
  };
}

function languageCondition(term: Term): CopyCondition {
  const code = readValue(readLanguage(term.value), "lang");
  if (code === ANY_LANGUAGE) return { pair: sql`true`, printing: sql`true` };
  return {
    pair: sql`${copy.lang} = ${code}`,
    printing: sql`${cardPrinting.lang} = ${code}`,
  };
}

// `usd<5` compares TCGplayer's market price: on a copy, the printing's price in the copy's
// finish; on a printing, its one price, nonfoil, else foil, else etched, as Scryfall reads
// it. A missing price meets no comparison, so a minus sign finds it.
function usdCondition(term: Term): CopyCondition {
  const copyPrinting = { scryfallId: copy.scryfallId, finishes: cardPrinting.finishes };
  return {
    pair: priceIs(
      term,
      (test) => marketPriceMeetsJoin(copyPrinting, copy.finish, test),
      (test) => marketPriceMeets(copyPrinting, copy.finish, test),
    ),
    printing: priceIs(
      term,
      (test) => printingMarketPriceMeetsJoin(cardPrinting, test),
      (test) => printingMarketPriceMeets(cardPrinting, test),
    ),
  };
}

function shopPriceCondition(term: Term): CopyCondition {
  const value = numberValue(term);
  const meets = compared(copy.shopPrice, term.comparison, value);
  if (value.kind === "number") {
    return { pair: sql`(${copy.shopPrice} IS NOT NULL AND ${meets})`, printing: NEEDS_A_COPY };
  }
  return { pair: sql`coalesce(${meets}, false)`, printing: NEEDS_A_COPY };
}

const FOIL: Finish = "foil";

// `usdfoil<5` compares the printing's foil market price, a fact of the printing, so every
// copy of it fits, nonfoil too.
function usdFoilCondition(term: Term): SQL {
  const foil = sql`${FOIL}`;
  return priceIs(
    term,
    (test) => marketPriceMeetsJoin(cardPrinting, foil, test),
    (test) => marketPriceMeets(cardPrinting, foil, test),
  );
}

function priceIs(
  term: Term,
  meetsStat: (test: (price: SQL) => SQL) => SQL,
  meetsNumber: (test: (price: SQL) => SQL) => SQL,
): SQL {
  const value = numberValue(term);
  const test = (price: SQL) => compared(price, term.comparison, value);
  return value.kind === "stat" ? meetsStat(test) : meetsNumber(test);
}

function shopCondition(term: Term): CopyCondition {
  const named = countedShops({ name: term.value });
  return {
    pair: sql`${copy.shopId} IN (SELECT named.id FROM ${named} AS named)`,
    printing: NEEDS_A_COPY,
  };
}

async function shopWarning(
  read: TimedRead,
  term: Term,
  { area }: SearchContext,
): Promise<KeptWarning | undefined> {
  const inside = await read((tx) => listCountedShops(tx, { area, name: term.value }));
  if (inside.length > 0) return undefined;
  const outside = area ? await read((tx) => shopsOutside(tx, term.value, area)) : [];
  return missingShopWarning(term.value, area, outside);
}
