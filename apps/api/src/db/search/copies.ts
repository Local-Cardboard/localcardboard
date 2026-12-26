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
import { stockSummaryOfShown } from "@/db/stock";
import { representativeColumnsFor } from "./representative";

export const copy = {
  scryfallId: sql`stock_copy.scryfall_id`,
  shopId: sql`stock_copy.shop_id`,
  finish: sql`stock_copy.finish`,
  lang: sql`stock_copy.lang`,
  shopPrice: sql`stock_copy.shop_price`,
};

export interface FittingSearch {
  printing: SQL | undefined;
  pair: SQL | undefined;
  selectiveCopy: boolean;
  extras: SQL;
  area: Area | undefined;
  result: SQL;
  orderColumns: SQL;
  includeDefault?: boolean;
}

const printingColumns = (result: SQL, orderColumns: SQL, includeDefault = true) =>
  sql`${cardPrinting.scryfallId} AS scryfall_id,
  ${cardKey} AS card, ${result} AS result, ${representativeColumnsFor({ isDefault: includeDefault })}, ${orderColumns}`;

export function matchingAndFitting(search: FittingSearch): SQL {
  const { printing, pair, selectiveCopy, extras, area, result } = search;
  const fittingColumns = sql`stock_copy.shop_id, stock_copy.shop_price`;
  const matchingColumns = printingColumns(result, search.orderColumns, search.includeDefault);
  if (!pair) {
    const matchingCopies = joinCopies(sql`matching.scryfall_id`, area, true);
    return sql`matching AS (
      SELECT ${matchingColumns} FROM ${cardPrinting}
      WHERE ${isShown} AND (${printing!}) AND (${extras})
    ),
    fitting AS MATERIALIZED (
      SELECT matching.card, matching.result, matching.scryfall_id, ${fittingColumns}
      FROM matching
      ${matchingCopies}
    )`;
  }
  const printingCopies = joinCopies(cardPrinting.scryfallId, area);
  // For selective copy filters (shopprice>100, is:etched, lang:ja, usd>100, shop:slug),
  // keep extras out of fitting_raw so its subplan startup cost doesn't block
  // card_printing_pkey lookups, then filter extras on the distinct candidate printings.
  // For broad copy filters (is:nonfoil, is:foil, usd<5, shopprice<5), keep extras in
  // fitting so Postgres hash-joins card_printing once instead of nesting per-copy lookups.
  if (selectiveCopy && !printing) {
    return sql`fitting_raw AS MATERIALIZED (
      SELECT ${cardPrinting.scryfallId} AS scryfall_id, ${fittingColumns}
      FROM ${cardPrinting}
      ${printingCopies}
      WHERE ${isShown} AND (${pair})
    ),
    matching AS (
      SELECT ${matchingColumns}
      FROM ${cardPrinting}
      WHERE ${cardPrinting.scryfallId} = ANY(ARRAY(SELECT DISTINCT scryfall_id FROM fitting_raw))
        AND (${extras})
    ),
    fitting AS (
      SELECT matching.card, matching.result, fitting_raw.scryfall_id,
        fitting_raw.shop_id, fitting_raw.shop_price
      FROM fitting_raw
      JOIN matching ON matching.scryfall_id = fitting_raw.scryfall_id
    )`;
  }
  if (selectiveCopy) {
    return sql`fitting_raw AS MATERIALIZED (
      SELECT ${cardPrinting.scryfallId} AS scryfall_id, ${fittingColumns}
      FROM ${cardPrinting}
      ${printingCopies}
      WHERE ${isShown} AND (${pair})
    ),
    printing_match AS (
      SELECT ${matchingColumns} FROM ${cardPrinting}
      WHERE ${isShown} AND (${printing}) AND (${extras})
    ),
    extra_fitted AS (
      SELECT ${matchingColumns}
      FROM ${cardPrinting}
      WHERE ${cardPrinting.scryfallId} = ANY(ARRAY(
        SELECT DISTINCT fitting_raw.scryfall_id FROM fitting_raw
        WHERE (fitting_raw.scryfall_id IN (SELECT scryfall_id FROM printing_match)) IS NOT TRUE
      )) AND (${extras})
    ),
    matching AS (
      SELECT * FROM printing_match
      UNION ALL
      SELECT * FROM extra_fitted
    ),
    fitting AS (
      SELECT matching.card, matching.result, fitting_raw.scryfall_id,
        fitting_raw.shop_id, fitting_raw.shop_price
      FROM fitting_raw
      JOIN matching ON matching.scryfall_id = fitting_raw.scryfall_id
    )`;
  }
  if (!printing) {
    return sql`fitting AS MATERIALIZED (
      SELECT ${cardKey} AS card, ${result} AS result, ${cardPrinting.scryfallId} AS scryfall_id,
        ${fittingColumns}
      FROM ${cardPrinting}
      ${printingCopies}
      WHERE ${isShown} AND (${pair}) AND (${extras})
    ),
    matching AS (
      SELECT ${matchingColumns}
      FROM ${cardPrinting}
      WHERE (${cardPrinting.scryfallId} IN (SELECT DISTINCT scryfall_id FROM fitting)) IS TRUE
    )`;
  }
  return sql`fitting AS MATERIALIZED (
      SELECT ${cardKey} AS card, ${result} AS result, ${cardPrinting.scryfallId} AS scryfall_id,
        ${fittingColumns}
      FROM ${cardPrinting}
      ${printingCopies}
      WHERE ${isShown} AND (${pair}) AND (${extras})
    ),
    printing_match AS (
      SELECT ${matchingColumns} FROM ${cardPrinting}
      WHERE ${isShown} AND (${printing}) AND (${extras})
    ),
    matching AS (
      SELECT * FROM printing_match
      UNION ALL
      SELECT ${matchingColumns}
      FROM ${cardPrinting}
      WHERE (${cardPrinting.scryfallId} IN (
        SELECT DISTINCT fitting.scryfall_id FROM fitting
        WHERE (fitting.scryfall_id IN (SELECT scryfall_id FROM printing_match)) IS NOT TRUE
      )) IS TRUE
    )`;
}

function joinCopies(
  printingId: SQL | typeof cardPrinting.scryfallId,
  area: Area | undefined,
  forMatching = false,
): SQL {
  const copies = stockSummaryOfShown({ area, forMatching });
  return sql`JOIN ${copies} AS stock_copy ON stock_copy.scryfall_id = ${printingId}`;
}

export interface SearchShop extends FoundShop {
  lowestShopPrice: string | null;
}

// Every fitting printing is already in matching, so FULL JOIN gives the same rows as
// LEFT JOIN while keeping Postgres from re-running DISTINCT in a Nested Loop when it
// underestimates matching's size (as in joinLowestShopPrice).
export const joinHasFittingCopy: SQL = sql`FULL JOIN (SELECT DISTINCT scryfall_id FROM fitting) AS stocked_printing
  ON stocked_printing.scryfall_id = matching.scryfall_id`;

export const hasFittingCopy: SQL = sql`(stocked_printing.scryfall_id IS NOT NULL)`;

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
