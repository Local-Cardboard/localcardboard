import { sql, type SQL } from "drizzle-orm";
import type { Area } from "@/db/geography";
import { cardPrinting } from "@/db/schema";
import { cardKey, isShown } from "@/db/shown-printings";
import { stockSummaryOfShown } from "@/db/stock";
import { representativeColumns } from "./representative";

// The fitting copy rule (decisions 65, 68 and 74; spec #35, "The fitting copy rule").
// The whole search is tested against each pair of a printing and one of its copies:
// printing words test the printing, copy words (a group's copyConditions and
// copyIsWords, word-group.ts) test the copy. A card is in stock when at least one pair
// passes, and its copy is at a counted shop: listed, inside the search area when there
// is one, on an in-stock line. A card with no fitting copy is tested on the printing
// alone, each copy word by its `printing` condition. Not a word group: every copy
// word's group imports `copy` from here.

// The copy in a pair: one line of the stock summary (stockSummaryOfShown, decision 62),
// joined only to shown printings, so a stock line that counts: in stock, at a counted
// shop, on a shown printing. A copy word's `pair` condition reads these.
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
  // What the search's order reads of each matching printing (order.ts's printingColumns).
  orderColumns: SQL;
}

// Only what the pick and the search's order read: a result's display fields are looked up
// for the shown page alone (shown-printings.ts).
const printingColumns = (result: SQL, orderColumns: SQL) =>
  sql`${cardPrinting.scryfallId} AS scryfall_id,
  ${cardKey} AS card, ${result} AS result, ${representativeColumns}, ${orderColumns}`;

// The statement's first two parts:
// - `matching`: the printings that can stand for a card, one row each with its `card`, the
//   `result` it is part of, and only what the representative printing's pick reads
//   (representative.ts) and the orders sort by (order.ts): those
//   in a passing pair, and those the search matches on their own, which is all a card
//   with no fitting copy has;
// - `fitting`: one row per passing pair, with its card, result, printing, counted shop's
//   ID and the copy's shop_price. The shown page's shops get their fields last (stock.ts's
//   shopsJson).
export function matchingAndFitting(search: FittingSearch): SQL {
  const { printing, pair, area, result } = search;
  const fittingColumns = sql`stock_copy.shop_id, stock_copy.shop_price`;
  const matchingColumns = printingColumns(result, search.orderColumns);
  // Without a copy word a pair passes when its printing does, so the pairs are the
  // matching printings' copies: one search of the printings, as before copy words.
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
  return sql`fitting AS (
      SELECT ${cardKey} AS card, ${result} AS result, ${cardPrinting.scryfallId} AS scryfall_id,
        ${fittingColumns}
      FROM ${cardPrinting}
      ${printingCopies}
      WHERE ${isShown} AND (${pair})
    ),
    matching AS (
      SELECT ${matchingColumns} FROM ${cardPrinting}
      WHERE ${isShown}
        AND ((${printing}) OR ${cardPrinting.scryfallId} IN (SELECT fitting.scryfall_id FROM fitting))
    )`;
}

// Each copy of the printing that counts, inside the search area when there is one, as
// `stock_copy`. The printing is one `matching` or `fitting` has tested with isShown.
function joinCopies(printingId: SQL | typeof cardPrinting.scryfallId, area: Area | undefined): SQL {
  const copies = stockSummaryOfShown({ area });
  return sql`JOIN ${copies} AS stock_copy ON stock_copy.scryfall_id = ${printingId}`;
}
