import { sql, type SQL } from "drizzle-orm";
import type { Area } from "@/db/geography";
import { cardPrinting } from "@/db/schema";
import { countedShops } from "@/db/shops";
import { stockSummary } from "@/db/stock";
import { card, searchable } from "./card-printings";
import { orderColumns } from "./order";
import { representativeColumns } from "./representative";

// The fitting copy rule (decisions 65, 68 and 74; spec #35, "The fitting copy rule").
// The whole search is tested against each pair of a printing and one of its copies:
// printing words test the printing, copy words (a group's copyConditions and
// copyIsWords, word-group.ts) test the copy. A card is in stock when at least one pair
// passes, and its copy is at a counted shop: listed, inside the search area when there
// is one, on an in-stock line. A card with no fitting copy is tested on the printing
// alone, each copy word by its `printing` condition. Not a word group: every copy
// word's group imports `copy` from here.

// The copy in a pair: one in-stock line of the stock summary (decision 62) at a
// counted shop. A copy word's `pair` condition reads these.
export const copy = {
  scryfallId: sql`stock_copy.scryfall_id`,
  shopId: sql`stock_copy.shop_id`,
  finish: sql`stock_copy.finish`,
  lang: sql`stock_copy.lang`,
  // Null when the shop gives no price.
  shopPrice: sql`stock_copy.shop_price`,
};

export interface FittingSearch {
  // The search with each copy word tested on the printing: null, so not met, where a
  // word that needs a copy decides it (NEEDS_A_COPY, word-group.ts).
  printing: SQL;
  // The search tested on a pair; undefined when it has no copy word, as the pair
  // condition is then the printing one.
  pair: SQL | undefined;
  area: Area | undefined;
  // What one result stands for (the engine's RESULT_KEYS, by unique:), read through
  // cardPrinting: `card` for one result per card.
  result: SQL;
}

const printingColumns = (result: SQL) => sql`${cardPrinting.scryfallId} AS scryfall_id,
  ${cardPrinting.oracleId} AS oracle_id, ${cardPrinting.name} AS name,
  ${cardPrinting.foldedName} AS folded_name, ${cardPrinting.setCode} AS set_code,
  ${cardPrinting.collectorNumber} AS collector_number,
  ${cardPrinting.releasedAt} AS released_at, ${card} AS card, ${result} AS result,
  ${representativeColumns}, ${orderColumns}`;

// The statement's first two parts:
// - `matching`: the printings that can stand for a card, one row each with its `card`, the
//   `result` it is part of, and what the representative printing's pick reads
//   (representative.ts) and the orders sort by (order.ts): those
//   in a passing pair, and those the search matches on their own, which is all a card
//   with no fitting copy has;
// - `fitting`: one row per passing pair, with its card, result, printing, counted shop
//   (id, slug, name, distance_miles) and the copy's shop_price.
export function matchingAndFitting({ printing, pair, area, result }: FittingSearch): SQL {
  const fittingColumns = sql`counted.id AS shop_id, counted.slug, counted.name,
    counted.distance_miles, stock_copy.shop_price`;
  // Without a copy word a pair passes when its printing does, so the pairs are the
  // matching printings' copies: one search of the printings, as before copy words.
  if (!pair) {
    const matchingCopies = joinShops(sql`matching.scryfall_id`, area);
    return sql`matching AS (
      SELECT ${printingColumns(result)} FROM ${cardPrinting} WHERE ${searchable} AND (${printing})
    ),
    fitting AS (
      SELECT matching.card, matching.result, matching.scryfall_id, ${fittingColumns}
      FROM matching
      ${matchingCopies}
    )`;
  }
  const printingCopies = joinShops(cardPrinting.scryfallId, area);
  return sql`fitting AS (
      SELECT ${card} AS card, ${result} AS result, ${cardPrinting.scryfallId} AS scryfall_id,
        ${fittingColumns}
      FROM ${cardPrinting}
      ${printingCopies}
      WHERE ${searchable} AND (${pair})
    ),
    matching AS (
      SELECT ${printingColumns(result)} FROM ${cardPrinting}
      WHERE ${searchable}
        AND ((${printing}) OR ${cardPrinting.scryfallId} IN (SELECT fitting.scryfall_id FROM fitting))
    )`;
}

// Each in-stock copy of the printing at a counted shop, as `stock_copy` and `counted`.
function joinShops(printingId: SQL | typeof cardPrinting.scryfallId, area: Area | undefined): SQL {
  return sql`JOIN ${stockSummary} AS stock_copy ON stock_copy.scryfall_id = ${printingId}
    JOIN ${countedShops(area)} AS counted ON counted.id = stock_copy.shop_id`;
}
