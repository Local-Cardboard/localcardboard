import { sql, type SQL } from "drizzle-orm";
import { shop, stockLine } from "./schema";

// The stock summary: the only way search reads stock (decision 62), so a later change
// to the stock table touches only this. A subquery of the in-stock lines of listed
// shops, keyed by printing and shop, with each line's finish, language and shop price.
// Columns: scryfall_id, shop_id, finish, lang, shop_price.
export const stockSummary: SQL = sql`(
  SELECT ${stockLine.scryfallId} AS scryfall_id, ${stockLine.shopId} AS shop_id,
    ${stockLine.finish} AS finish, ${stockLine.lang} AS lang,
    ${stockLine.shopPrice} AS shop_price
  FROM ${stockLine}
  JOIN ${shop} ON ${shop.id} = ${stockLine.shopId}
  WHERE ${stockLine.inStock} AND ${shop.listed}
)`;
