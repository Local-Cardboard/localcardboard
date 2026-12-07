import { sql, type SQL } from "drizzle-orm";
import type { Area } from "@/db/geography";
import { cardPrinting } from "@/db/schema";
import { cardKey, isShown } from "@/db/shown-printings";
import { stockSummaryOfShown } from "@/db/stock";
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
    const matchingCopies = joinCopies(sql`matching.scryfall_id`, area);
    return sql`matching AS (
      SELECT ${matchingColumns} FROM ${cardPrinting} WHERE ${isShown} AND (${printing})
    ),
    fitting AS (
      SELECT matching.card, matching.result, matching.scryfall_id, ${fittingColumns}
      FROM matching
      ${matchingCopies}
    )`;
  }
  const printingCopies = joinCopies(cardPrinting.scryfallId, area);
  // The printings that match and those with a fitting copy are found apart: tested
  // together, (printing) OR a fitting copy, every printing was read and no index helped
  // (!"Lightning Bolt" usd>100 took 1.3 s). IS TRUE keeps the IN a test of one hashed
  // list, as stock.ts's shownShops does: as a join, Postgres misjudged the list's size,
  // past the 5-second limit for usd<5 otag:removal.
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

function joinCopies(printingId: SQL | typeof cardPrinting.scryfallId, area: Area | undefined): SQL {
  const copies = stockSummaryOfShown({ area });
  return sql`JOIN ${copies} AS stock_copy ON stock_copy.scryfall_id = ${printingId}`;
}
