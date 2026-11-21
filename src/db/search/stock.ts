import { sql, type SQL } from "drizzle-orm";
import type { Area } from "@/db/geography";
import {
  countedShopOrder,
  countedShops,
  readFoundShop,
  type FoundShop,
  type FoundShopJson,
} from "@/db/shops";

// What stock adds to a search (decisions 60 and 74): which counted shops have a fitting
// copy of each matching card, or with unique:prints of each matching printing (#138), or
// with unique:art of each matching artwork (#139). Pieces of the engine's one statement,
// after the fitting copy rule's `matching` and `fitting` (copies.ts).

// A shop with a fitting copy of the card.
export interface SearchShop extends FoundShop {
  // The lowest price among its fitting copies; null when none has one.
  lowestShopPrice: string | null;
}

// Whether a matching printing has a fitting copy: it is in a passing pair (copies.ts's
// `fitting`, so inside the search area when there is one). Over `matching`'s columns. The
// representative printing's pick puts such a printing first (representative.ts), so the
// printing a result is shown by has one exactly when any of the result's printings does:
// the engine reads the result's in_stock from it, rather than grouping every fitting copy
// by result and shop to ask (100 ms of f:commander). IN, not EXISTS: Postgres always
// hashes `fitting` once for IN, while for EXISTS it picks by its row estimates, and a
// search such as is:default, whose many conditions it guesses match 1 printing, then
// scanned the copies once per printing (97 s, not 1.6). Neither side is ever null, so it
// answers as EXISTS.
export const hasFittingCopy: SQL = sql`scryfall_id IN (SELECT fitting.scryfall_id FROM fitting)`;

// Each result's lowest fitting shop price, the lowest of its shops' (decision 68), as
// `lowestShopPrice`, joined after a part with the result as `result`: fitting copies
// only, at counted shops in the search area. Null for a result with no fitting copy, or
// none with a shop price. A join, not a lookup per result, so Postgres reads
// `fitting` once (order:shopprice, #145).
export function joinLowestShopPrice(result: SQL): SQL {
  return sql`LEFT JOIN (
      SELECT result, min(shop_price) AS price FROM fitting GROUP BY result
    ) AS lowest_shop ON lowest_shop.result = ${result}`;
}
export const lowestShopPrice = sql`lowest_shop.price`;

// `shown_shop`: one row per result on the shown page, whose keys `results` selects (a
// card, with unique:prints a printing, or with unique:art an artwork: the engine's
// RESULT_KEYS), and counted shop with a fitting copy (a pair that passes the search), by
// the shop's ID alone, with the lowest shop price among those copies. For the page alone,
// and a part of its own (MATERIALIZED), so shopsJson reads these few rows for each
// result: with a row for every result, read for each of a page's 175, the shops took
// 490 ms of f:commander's 1.8 s. IS TRUE keeps the IN a test Postgres hashes once, as
// hasFittingCopy's is: as a plain condition it becomes a join, which Postgres ran by
// reading the page once for each row when it guessed there was one (300 ms of
// is:commander). The key is one it can hash: not a row, which unique:art's once was (#48
// review).
export function shownShops(results: SQL): SQL {
  return sql`shown_shop AS MATERIALIZED (
    SELECT result, shop_id, min(shop_price) AS lowest_shop_price
    FROM fitting
    WHERE (fitting.result IN (${results})) IS TRUE
    GROUP BY result, shop_id
  )`;
}

// The result's shops as JSON text, for readShops, in the counted shops' order: each one's
// fields (src/db/shops.ts), looked up by its ID in the statement's last step for the shown
// page's results only, with its lowest shop price.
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
