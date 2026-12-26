import { sql, type SQL } from "drizzle-orm";
import type { OfferMatch, ShopOffer } from "@/lib/contract";
import { goPath } from "./go-endpoint";
import { marketPricesForSearch, printingMarketPrice } from "./prices";
import { cardPrinting, digitalPrinting, tagging } from "./schema";
import { isOfCard } from "./shown-printings";
import {
  picksByDefault,
  picksByMarketPrice,
  representativeColumnsFor,
  representativeOrder,
} from "./search/representative";
import { pricedStockRows } from "./stock";

export interface OfferSelection {
  shop: string;
  previousPrice: string;
  warnings: ShopOffer["warnings"];
  condition: SQL;
  result: SQL;
  extras: SQL;
  // What the condition's tag words read (cardTaggings), if it was prepared with oneCard.
  taggings?: SQL | undefined;
  preference: string | undefined;
}

export function offerMatches(
  { shop, condition, result, extras, taggings, preference }: OfferSelection,
  key: string | SQL,
  selected: SQL,
): SQL {
  const shopId = sql`(SELECT id FROM listed WHERE slug = ${shop})`;
  const printings = sql`SELECT scryfall_id FROM candidates`;
  const stock = pricedStockRows(printings, shopId);
  const group = sql`(SELECT ${result} FROM ${cardPrinting}
    WHERE ${cardPrinting.scryfallId} = ${selected})`;
  const market = picksByMarketPrice(preference)
    ? sql`, ${printingMarketPrice(cardPrinting)} AS market_price`
    : sql``;
  const columns = representativeColumnsFor({ isDefault: picksByDefault(preference) });
  const cardTags = taggings ? sql`, ${tagging} AS MATERIALIZED (${taggings})` : sql``;
  const lowestForCard = sql`
    WITH ${cardPrinting} AS NOT MATERIALIZED (
      SELECT * FROM ${cardPrinting} WHERE ${isOfCard(key)}
    ), ${digitalPrinting} AS NOT MATERIALIZED (
      SELECT * FROM ${digitalPrinting} WHERE ${isOfCard(key, digitalPrinting)}
    ), ${marketPricesForSearch(printings)}${cardTags}
    SELECT stock_copy.* FROM eligible stock_copy
    JOIN ${cardPrinting} USING (scryfall_id)
    WHERE ${condition}
    ORDER BY stock_copy.shop_price FETCH FIRST 1 ROW WITH TIES`;
  return sql`(
    WITH eligible AS MATERIALIZED (
      SELECT copies.* FROM (${stock}) copies JOIN ${cardPrinting} USING (scryfall_id)
      WHERE ${extras} AND ${result} = ${group}
    ),
    lowest AS (${lowestForCard}), matching AS (
      SELECT lowest.*, ${columns}${market}
      FROM lowest JOIN ${cardPrinting} USING (scryfall_id)
    )
    SELECT COALESCE(json_agg(json_build_object(
      'scryfallId', scryfall_id, 'setCode', set_code, 'collectorNumber', collector_number,
      'finish', finish, 'condition', condition, 'language', lang, 'quantity', quantity,
      'inStock', in_stock, 'shopPrice', shop_price::text, 'lastUpdated', last_updated,
      'madeUp', made_up
    ) ORDER BY ${representativeOrder(preference)}, finish_order, condition_order, lang), '[]')
    FROM matching
  )`;
}

export type MatchRow = Omit<OfferMatch, "goPath" | "madeUp"> & { madeUp: boolean };

// Each match's link names its own printing, which can differ from the picture's.
export function readOffer(
  { shop, previousPrice, warnings }: OfferSelection,
  rows: MatchRow[],
): ShopOffer {
  const quote = { shop, previousPrice, warnings };
  const [first, ...rest] = rows.map(({ madeUp, ...match }): OfferMatch => ({
    ...match,
    ...(madeUp && { madeUp }),
    goPath: goPath(shop, "card", match.scryfallId),
  }));
  if (!first) return { ...quote, status: "unavailable", currentPrice: null, matches: [] };
  const currentPrice = first.shopPrice;
  return {
    ...quote,
    status: currentPrice === previousPrice ? "unchanged" : "changed",
    currentPrice,
    matches: [first, ...rest],
  };
}
