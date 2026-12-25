import { sql, type SQL } from "drizzle-orm";
import type { Area } from "@/db/geography";
import { cardPrinting } from "@/db/schema";
import {
  countedShopOrder,
  countedShops,
  readFoundShop,
  type FoundShop,
  type FoundShopJson,
} from "@/db/shops";
import { cardKey, isShown } from "@/db/shown-printings";
import { stockSummaryByShopCount, stockSummaryOfShown } from "@/db/stock";
import { representativeColumns } from "./representative";

export const copy = {
  scryfallId: sql`stock_copy.scryfall_id`,
  shopId: sql`stock_copy.shop_id`,
  finish: sql`stock_copy.finish`,
  lang: sql`stock_copy.lang`,
  shopPrice: sql`stock_copy.shop_price`,
};

export interface FittingSearch {
  printing: SQL;
  pair: SQL | undefined;
  area: Area | undefined;
  result: SQL;
  orderColumns: SQL;
}

const printingColumns = (result: SQL, orderColumns: SQL) =>
  sql`${cardPrinting.scryfallId} AS scryfall_id,
  ${cardKey} AS card, ${result} AS result, ${representativeColumns}, ${orderColumns}`;

export function matchingAndFitting(search: FittingSearch): SQL {
  const { printing, pair, area, result } = search;
  const fittingColumns = sql`stock_copy.shop_id, stock_copy.shop_price`;
  const matchingColumns = printingColumns(result, search.orderColumns);
  if (!pair) {
    const fitting = stockSummaryByShopCount(sql`counted_shop`).map(
      (copies) => sql`SELECT matching.card, matching.result, matching.scryfall_id, ${fittingColumns}
      FROM matching
      ${joinCopies(copies, sql`matching.scryfall_id`)}`,
    );
    return sql`counted_shop AS (SELECT listed.id FROM ${countedShops({ area })} AS listed),
    matching AS (
      SELECT ${matchingColumns} FROM ${cardPrinting} WHERE ${isShown} AND (${printing})
    ),
    fitting AS (${sql.join(fitting, sql` UNION ALL `)})`;
  }
  // Not in two parts by shop count, as above: `e:mkm usd>0` took a third longer.
  const printingCopies = joinCopies(stockSummaryOfShown({ area }), cardPrinting.scryfallId);
  // The printings that match and those with a fitting copy are found apart: tested
  // together, (printing) OR a fitting copy, every printing was read and no index helped.
  // IS TRUE keeps the IN a test of one hashed list, as shownShops does: as a join,
  // Postgres misjudged the list's size and ran past the time limit.
  return sql`fitting AS (
      SELECT ${cardKey} AS card, ${result} AS result, ${cardPrinting.scryfallId} AS scryfall_id,
        ${fittingColumns}
      FROM ${cardPrinting}
      ${printingCopies}
      WHERE ${isShown} AND (${pair})
    ),
    matching AS (
      SELECT ${matchingColumns} FROM ${cardPrinting}
      WHERE (${cardPrinting.scryfallId} IN (
        SELECT ${cardPrinting.scryfallId} FROM ${cardPrinting} WHERE ${isShown} AND (${printing})
        UNION ALL SELECT fitting.scryfall_id FROM fitting
      )) IS TRUE
    )`;
}

function joinCopies(copies: SQL, printingId: SQL | typeof cardPrinting.scryfallId): SQL {
  return sql`JOIN ${copies} AS stock_copy ON stock_copy.scryfall_id = ${printingId}`;
}

export interface SearchShop extends FoundShop {
  lowestShopPrice: string | null;
}

export const hasFittingCopy: SQL = sql`matching.scryfall_id IN (SELECT fitting.scryfall_id FROM fitting)`;

// For the results kept, which hold every result with a fitting copy: FULL JOIN finds what
// LEFT JOIN would, but can't go over every price again for each result, as with market prices
// (engine.ts, findCards). Pick the kept ones before the join. A filter on them after it would
// let Postgres make it a LEFT JOIN again.
export function joinLowestShopPrice(result: SQL): SQL {
  return sql`FULL JOIN (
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
