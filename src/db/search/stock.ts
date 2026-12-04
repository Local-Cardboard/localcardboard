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

export const hasFittingCopy: SQL = sql`scryfall_id IN (SELECT fitting.scryfall_id FROM fitting)`;

export function joinLowestShopPrice(result: SQL): SQL {
  return sql`LEFT JOIN (
      SELECT result, min(shop_price) AS price FROM fitting GROUP BY result
    ) AS lowest_shop ON lowest_shop.result = ${result}`;
}
export const lowestShopPrice = sql`lowest_shop.price`;

export function shownShops(results: SQL): SQL {
  return sql`shown_shop AS MATERIALIZED (
    SELECT result, shop_id, min(shop_price) AS lowest_shop_price
    FROM fitting
    WHERE (fitting.result IN (${results})) IS TRUE
    GROUP BY result, shop_id
  )`;
}

export function shopsJson(result: SQL, area: Area | undefined): SQL {
  const counted = countedShops({ area });
  return sql`(
    SELECT COALESCE(json_agg(json_build_object(
        'shop', counted.found, 'lowestShopPrice', shown_shop.lowest_shop_price::text
      ) ORDER BY ${countedShopOrder}), '[]')::text
    FROM shown_shop
    JOIN ${counted} AS counted ON counted.id = shown_shop.shop_id
    WHERE shown_shop.result = ${result}
  )`;
}

export function readShops(json: string): SearchShop[] {
  const shops = JSON.parse(json) as { shop: FoundShopJson; lowestShopPrice: string | null }[];
  return shops.map(({ shop, lowestShopPrice }) => ({ ...readFoundShop(shop), lowestShopPrice }));
}
