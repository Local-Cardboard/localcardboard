import { sql, type SQL } from "drizzle-orm";
import { type Db, rows } from "./query";
import { type Condition, type Finish, shop, stockLine } from "./schema";

// The stock module: the only code that names the stock table besides the schema
// (decisions 7 and 62). Every stock line is written here, one shop's whole stock from
// one source at a time, and search reads stock only through its summary, so a later
// change to the table touches only this module.

// One stock line as a source gives it: what the shop has of one printing in one finish,
// condition and language. A count, or when the source says only whether the shop has
// it, just "in stock". With a count, "in stock" follows it: a count above 0 is in stock.
export type ShopStockLine = {
  scryfallId: string;
  finish: Finish;
  condition: Condition;
  // A Scryfall language code.
  lang: string;
  // Null when the shop gives no price.
  shopPrice: string | null;
} & ({ quantity: number } | { inStock: boolean });

// One shop's whole stock from one source: the route or file it came from.
export interface ShopStock {
  // The shop's slug.
  shop: string;
  source: string;
  // When the stock reached us: every line written takes it as its last updated, whether
  // or not it changed (decision 80).
  arrivedAt: Date;
  lines: ShopStockLine[];
}

// Writes a shop's whole stock from one source, replacing that shop's earlier lines from
// the source: a line the new stock no longer lists is deleted, and the shop's lines from
// other sources are untouched, except a line for the same copies (shop, printing,
// finish, condition and language: the table's key), which the newer stock takes over.
// Returns how many lines were written. A line the stock
// table refuses (its checks: condition, finish, language, a count of 0 or more, a shop
// price above 0), a printing that isn't stored, or one line listed twice fails the whole
// write, and nothing changes.
export async function writeShopStock(db: Db, stock: ShopStock): Promise<number> {
  const lines = stock.lines.map((line) => {
    const quantity = "quantity" in line ? line.quantity : null;
    return {
      scryfall_id: line.scryfallId,
      finish: line.finish,
      condition: line.condition,
      lang: line.lang,
      quantity,
      in_stock: "quantity" in line ? line.quantity > 0 : line.inStock,
      shop_price: line.shopPrice,
    };
  });
  return db.transaction(async (tx) => {
    const [found] = await rows<{ id: number }>(
      tx,
      sql`SELECT ${shop.id} AS id FROM ${shop} WHERE ${shop.slug} = ${stock.shop}`,
    );
    if (!found) throw new Error(`no shop with the slug ${stock.shop}`);
    await tx.execute(
      sql`DELETE FROM ${stockLine}
        WHERE ${stockLine.shopId} = ${found.id} AND ${stockLine.source} = ${stock.source}`,
    );
    if (lines.length === 0) return 0;
    // One JSON parameter, as text, however many lines: PGlite and postgres.js both send
    // text unchanged (a jsonb parameter differs between them).
    const [written] = await rows<{ n: number | string }>(
      tx,
      sql`WITH written AS (
        INSERT INTO ${stockLine} (shop_id, scryfall_id, finish, condition, lang, quantity,
          in_stock, shop_price, source, updated_at)
        SELECT ${found.id}, line.scryfall_id, line.finish, line.condition, line.lang,
          line.quantity, line.in_stock, line.shop_price, ${stock.source},
          ${stock.arrivedAt.toISOString()}::timestamptz
        FROM jsonb_to_recordset(${JSON.stringify(lines)}::text::jsonb) AS line (
          scryfall_id uuid, finish text, condition text, lang text, quantity integer,
          in_stock boolean, shop_price numeric
        )
        ON CONFLICT (shop_id, scryfall_id, finish, condition, lang) DO UPDATE SET
          quantity = excluded.quantity, in_stock = excluded.in_stock,
          shop_price = excluded.shop_price, source = excluded.source,
          updated_at = excluded.updated_at
        RETURNING 1
      )
      SELECT count(*) AS n FROM written`,
    );
    return Number(written?.n ?? 0);
  });
}

// The stock summary: the only way search reads stock (decision 62). A subquery of the
// in-stock lines of listed shops, keyed by printing and shop, with each line's finish,
// language and shop price.
// Columns: scryfall_id, shop_id, finish, lang, shop_price.
export const stockSummary: SQL = sql`(
  SELECT ${stockLine.scryfallId} AS scryfall_id, ${stockLine.shopId} AS shop_id,
    ${stockLine.finish} AS finish, ${stockLine.lang} AS lang,
    ${stockLine.shopPrice} AS shop_price
  FROM ${stockLine}
  JOIN ${shop} ON ${shop.id} = ${stockLine.shopId}
  WHERE ${stockLine.inStock} AND ${shop.listed}
)`;
