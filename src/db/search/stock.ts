import { sql, type SQL } from "drizzle-orm";
import type { Area } from "@/db/geography";
import {
  countedShopOrder,
  countedShops,
  readFoundShop,
  type FoundShop,
  type FoundShopJson,
} from "@/db/shops";

export interface SearchShop extends FoundShop {
  lowestShopPrice: string | null;
}

export const hasFittingCopy: SQL = sql`matching.scryfall_id IN (SELECT fitting.scryfall_id FROM fitting)`;

export function joinLowestShopPrice(result: SQL): SQL {
  return sql`LEFT JOIN (
      SELECT result, min(shop_price) AS price FROM fitting GROUP BY result
    ) AS lowest_shop ON lowest_shop.result = ${result}`;
}
export const lowestShopPrice = sql`lowest_shop.price`;

// Each shown result's shops with a fitting copy, as JSON, with the lowest price of each,
// for the whole page at once.
export function shownShops(results: SQL, area: Area | undefined): SQL {
  const counted = countedShops({ area });
  return sql`shown_shop AS (
    SELECT shop_price.result, json_agg(json_build_object(
        'shop', counted.found, 'lowestShopPrice', shop_price.lowest_shop_price::text
      ) ORDER BY ${countedShopOrder})::text AS shops
    FROM (
      SELECT result, shop_id, min(shop_price) AS lowest_shop_price
      FROM fitting
      WHERE (fitting.result IN (${results})) IS TRUE
      GROUP BY result, shop_id
    ) AS shop_price
    JOIN ${counted} AS counted ON counted.id = shop_price.shop_id
    GROUP BY shop_price.result
  )`;
}

export function joinShownShops(result: SQL): SQL {
  return sql`LEFT JOIN shown_shop ON shown_shop.result = ${result}`;
}
export const shownShopsJson = sql`COALESCE(shown_shop.shops, '[]')`;

export function readShops(json: string): SearchShop[] {
  const shops = JSON.parse(json) as { shop: FoundShopJson; lowestShopPrice: string | null }[];
  return shops.map(({ shop, lowestShopPrice }) => ({ ...readFoundShop(shop), lowestShopPrice }));
}
