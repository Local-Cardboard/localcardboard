import { sql, type SQL } from "drizzle-orm";
import type { Area } from "./geography";
import { countChanged, type Db, rows } from "./query";
import {
  cardPrinting,
  type Condition,
  conditions,
  type Finish,
  finishes,
  shop,
  stockLine,
  takesShopPrice,
} from "./schema";
import {
  countedShopOrder,
  countedShops,
  type FoundShop,
  type FoundShopJson,
  readFoundShop,
} from "./shops";
import { cardKey, isOfCard, isOfCards, isShown } from "./shown-printings";

// The stock module: the only code that names the stock table besides the schema
// (decisions 7 and 62). Every stock line is written here, one shop's whole stock from
// one source at a time, and read here: search reads stock only through its summary
// (stockSummaryOfShown), and a card's page through cardStock, so a later change to the
// table touches only this module, and the two never disagree about which lines count. A
// deck check reads a set of cards' lines through cardsStockJson, in its one statement.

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
// Returns how many lines were written. A line the stock table refuses (its checks:
// condition, finish, language, a count of 0 or more, a shop price that is a number above
// 0), a count that isn't a whole number, a shop price that isn't text, a printing that
// isn't stored, one line listed twice, or U+0000 or half of a surrogate pair in the shop's
// slug, the source or a line's text fails the whole write, and nothing changes. A count
// that isn't a whole number, any refused shop price and a line's text with either
// character are named with their line and value, the slug or source with its value. Of
// several refused lines, the first in the stock's order is named, and a refused shop
// price is shown up to its first 40 characters.
export async function writeShopStock(db: Db, stock: ShopStock): Promise<number> {
  const unstorableStock =
    unstorableTextRefusal("a shop's slug", stock.shop) ??
    unstorableTextRefusal("a stock source", stock.source);
  if (unstorableStock) throw new Error(unstorableStock);
  const refuse = (line: ShopStockLine, problem: string) => {
    const [printing, finish, condition, lang] = [
      line.scryfallId,
      line.finish,
      line.condition,
      line.lang,
    ].map(quoteUnstorable);
    return new Error(
      `${problem} (${stock.shop}'s stock line of printing ${printing}: ` +
        `${finish}, ${condition}, ${lang})`,
    );
  };
  const refusePrice = (line: ShopStockLine, price: string) =>
    refuse(
      line,
      "a stock line's shop price must be a number from 0.01 to 99999999.99 once rounded " +
        `to the cent, not ${shownPrice(price)}`,
    );
  const refusedPriceIndex = await firstRefusedShopPrice(db, stock.lines);
  // JSON would turn a count that isn't a whole number into no count at all, so the
  // write would quietly keep the line as just "in stock" (Greptile on #188), and a
  // price passed as the number NaN into no price (#583).
  for (const [index, line] of stock.lines.entries()) {
    const unstorableLine =
      unstorableTextRefusal("a stock line's printing", line.scryfallId) ??
      unstorableTextRefusal("a stock line's finish", line.finish) ??
      unstorableTextRefusal("a stock line's condition", line.condition) ??
      unstorableTextRefusal("a stock line's language", line.lang);
    if (unstorableLine) throw refuse(line, unstorableLine);
    if ("quantity" in line && !Number.isSafeInteger(line.quantity)) {
      throw refuse(line, `a stock line's count must be a whole number, not ${line.quantity}`);
    }
    if (line.shopPrice !== null && typeof line.shopPrice !== "string") {
      throw refuse(line, `a stock line's shop price must be text, not ${line.shopPrice}`);
    }
    if (
      line.shopPrice !== null &&
      (UNSTORABLE_TEXT.test(line.shopPrice) || index === refusedPriceIndex)
    ) {
      throw refusePrice(line, line.shopPrice);
    }
  }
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
    // The shop's row stays locked until this write commits, so an overlapping write of
    // the same shop's stock waits, then replaces it whole: the batches never mix.
    const [found] = await rows<{ id: number }>(
      tx,
      sql`SELECT ${shop.id} AS id FROM ${shop} WHERE ${shop.slug} = ${stock.shop} FOR UPDATE`,
    );
    if (!found) throw new Error(`no shop with the slug ${stock.shop}`);
    await tx.execute(
      sql`DELETE FROM ${stockLine}
        WHERE ${stockLine.shopId} = ${found.id} AND ${stockLine.source} = ${stock.source}`,
    );
    if (lines.length === 0) return 0;
    // One JSON parameter, as text, however many lines: PGlite and postgres.js both send
    // text unchanged (a jsonb parameter differs between them).
    const arrivedAt = stock.arrivedAt.toISOString();
    const linesJson = JSON.stringify(lines);
    return countChanged(
      tx,
      sql`INSERT INTO ${stockLine} (shop_id, scryfall_id, finish, condition, lang, quantity,
          in_stock, shop_price, source, updated_at)
        SELECT ${found.id}, line.scryfall_id, line.finish, line.condition, line.lang,
          line.quantity, line.in_stock, line.shop_price, ${stock.source},
          ${arrivedAt}::timestamptz
        FROM jsonb_to_recordset(${linesJson}::text::jsonb) AS line (
          scryfall_id uuid, finish text, condition text, lang text, quantity integer,
          in_stock boolean, shop_price numeric
        )
        ON CONFLICT (shop_id, scryfall_id, finish, condition, lang) DO UPDATE SET
          quantity = excluded.quantity, in_stock = excluded.in_stock,
          shop_price = excluded.shop_price, source = excluded.source,
          updated_at = excluded.updated_at
        RETURNING 1`,
    );
  });
}

// Postgres's text and jsonb refuse U+0000, its jsonb refuses half of a surrogate pair,
// and Node's UTF-8 encoding turns half a pair sent as text into U+FFFD.
const UNSTORABLE_TEXT = /[\0\p{Surrogate}]/u;

function unstorableTextRefusal(what: string, text: string): string | undefined {
  if (!UNSTORABLE_TEXT.test(text)) return undefined;
  return `${what} must be text without U+0000 or an unpaired surrogate, not ${JSON.stringify(text)}`;
}

const quoteUnstorable = (text: string) =>
  UNSTORABLE_TEXT.test(text) ? JSON.stringify(text) : text;

const SHOWN_PRICE_CHARACTERS = 40;

// A refused shop price as its refusal shows it: quoted when it holds a character
// Postgres can't store, and cut to its first 40 characters (whole code points, so a
// surrogate pair is never split) with its length when it is longer.
function shownPrice(price: string): string {
  const characters = Array.from(price);
  const cut = characters.length > SHOWN_PRICE_CHARACTERS;
  const firstCharacters = characters.slice(0, SHOWN_PRICE_CHARACTERS).join("");
  const head = cut ? `${firstCharacters}…` : price;
  const shown = UNSTORABLE_TEXT.test(price) ? JSON.stringify(head) : head;
  return cut ? `${shown} (${characters.length} characters)` : shown;
}

// The place of the first of the lines whose shop price the stock table would refuse: text
// Postgres can't read as the column's type, or a value its check refuses. The table's own
// refusal reaches the caller as drizzle's failed statement, naming neither the line nor the
// price. A price that isn't text, or holds a character jsonb refuses, is left out here:
// writeShopStock refuses it by itself.
async function firstRefusedShopPrice(
  db: Db,
  lines: readonly ShopStockLine[],
): Promise<number | undefined> {
  const prices = JSON.stringify(
    lines.map(({ shopPrice }) =>
      typeof shopPrice === "string" && !UNSTORABLE_TEXT.test(shopPrice) ? shopPrice : null,
    ),
  );
  const columnType = stockLine.shopPrice.getSQLType();
  const asColumnType = sql.raw(columnType);
  const taken = takesShopPrice(sql`price::${asColumnType}`);
  const [refused] = await rows<{ index: number }>(
    db,
    sql`SELECT (place - 1)::int AS index
      FROM jsonb_array_elements_text(${prices}::text::jsonb) WITH ORDINALITY AS line (price, place)
      WHERE price IS NOT NULL
        AND NOT CASE WHEN pg_input_is_valid(price, ${columnType}) THEN ${taken} ELSE false END
      ORDER BY place
      LIMIT 1`,
  );
  return refused?.index;
}

// The stock lines that count (decisions 49, 60, 74 and 77) of the printings `printings`
// picks, read through cardPrinting: in stock, at a counted shop (listed, inside the search
// area when there is one), on a shown printing. A statement for the caller to sort, taking
// `columns` from `line` (the stock line's own columns and its printing's card_key,
// set_code and collector_number) and `counted` (countedShops' columns).
//
// The printings' lines are read on their own first, and only then matched to the counted
// shops (decision 134): Postgres judges a search area to hold one shop however many it
// holds, so a single join starts from the area's shops and looks at every line they hold.
function countingLines(printings: SQL, area: Area | undefined, columns: SQL): SQL {
  const counted = countedShops({ area });
  return sql`WITH line AS MATERIALIZED (
      SELECT ${stockLine.shopId} AS shop_id, ${stockLine.scryfallId} AS scryfall_id,
        ${stockLine.finish} AS finish, ${stockLine.condition} AS condition,
        ${stockLine.lang} AS lang, ${stockLine.quantity} AS quantity,
        ${stockLine.shopPrice} AS shop_price, ${stockLine.updatedAt} AS updated_at,
        ${cardKey} AS card_key, ${cardPrinting.setCode} AS set_code,
        ${cardPrinting.collectorNumber} AS collector_number
      FROM ${cardPrinting}
      JOIN ${stockLine} ON ${stockLine.scryfallId} = ${cardPrinting.scryfallId}
      WHERE ${stockLine.inStock} AND ${isShown} AND ${printings}
    )
    SELECT ${columns}
    FROM line JOIN ${counted} AS counted ON counted.id = line.shop_id`;
}

// The stock summary (decision 62), for a read that joins it only to printings it has
// itself tested with isShown: the in-stock lines at counted shops, inside the search area
// when there is one, which once joined to shown printings are the stock lines that count.
export function stockSummaryOfShown({ area }: { area?: Area } = {}): SQL {
  const counted = countedShops({ area });
  return sql`(SELECT ${stockLine.scryfallId} AS scryfall_id, ${stockLine.shopId} AS shop_id,
      ${stockLine.finish} AS finish, ${stockLine.lang} AS lang,
      ${stockLine.shopPrice} AS shop_price
    FROM ${stockLine}
    JOIN ${counted} AS counted ON counted.id = ${stockLine.shopId}
    WHERE ${stockLine.inStock})`;
}

// One of a card's stock lines, for its page: every field, and the shop.
export interface CardStockLine {
  // The shown printing the line is of.
  scryfallId: string;
  finish: Finish;
  condition: Condition;
  lang: string;
  // Null when the shop says only that it has the printing in stock.
  quantity: number | null;
  // Null when the shop gives no price.
  shopPrice: string | null;
  // When the latest stock from the shop that holds the line reached us (decision 80).
  lastUpdated: Date;
  shop: FoundShop;
}

// A column's place in a list, to sort by the list's order.
function inListOrder(list: readonly string[], column: unknown): SQL {
  const values = sql.join(
    list.map((value) => sql`${value}`),
    sql`, `,
  );
  return sql`array_position(ARRAY[${values}]::text[], ${column})`;
}

// The order of a card's stock lines: by shop in the counted shops' order (nearest first
// with an area, else by slug), then by printing (set code and collector number), finish
// in the schema's order, condition from best to worst, and language. Over countingLines'
// columns.
const finishOrder = inListOrder(finishes, sql`line.finish`);
const conditionOrder = inListOrder(conditions, sql`line.condition`);
const cardStockOrder = sql`${countedShopOrder}, line.set_code, line.collector_number,
  ${finishOrder}, ${conditionOrder}, line.lang`;

// The stock lines that count of the card with this key (decision 47): in stock, at a
// counted shop, on its shown printings, in cardStockOrder.
export async function cardStock(
  db: Db,
  cardKey: string,
  { area }: { area?: Area } = {},
): Promise<CardStockLine[]> {
  const columns = sql`line.scryfall_id::text AS scryfall_id, line.finish, line.condition,
    line.lang, line.quantity, line.shop_price::text AS shop_price,
    to_char(line.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_updated,
    counted.found::text AS shop`;
  const lines = countingLines(isOfCard(cardKey), area, columns);
  const found = await rows<{
    scryfall_id: string;
    finish: Finish;
    condition: Condition;
    lang: string;
    quantity: number | null;
    shop_price: string | null;
    last_updated: string;
    shop: string;
  }>(db, sql`${lines} ORDER BY ${cardStockOrder}`);
  return found.map((line) => ({
    scryfallId: line.scryfall_id,
    finish: line.finish,
    condition: line.condition,
    lang: line.lang,
    quantity: line.quantity,
    shopPrice: line.shop_price,
    lastUpdated: new Date(line.last_updated),
    shop: readFoundShop(JSON.parse(line.shop) as FoundShopJson),
  }));
}

// One stock line that counts, of one of several cards, for checking a deck (decision 127).
export interface CopiesAtShop {
  // The counted shop's slug.
  shop: string;
  // The card's key (cardKey) and the shown printing the line is of.
  cardKey: string;
  scryfallId: string;
  setCode: string;
  collectorNumber: string;
  finish: Finish;
  condition: Condition;
  lang: string;
  // Null when the shop says only that it has the printing in stock.
  quantity: number | null;
  // Null when the shop gives no price. A whole number, read as float8: the column takes
  // shop prices past an integer's range in cents.
  shopPriceCents: number | null;
}

// A deck's cards can be in stock on far more lines than a check should read: Plains alone
// has 833 printings (Nov 25, 2026).
const MOST_CARDS_STOCK_LINES = 20_000;

// What cardsStock reads of a set of cards: their stock lines that count, and the first
// shop left out past the most lines.
interface CardsStock {
  copies: CopiesAtShop[];
  firstShopLeftOut: string | null;
}

// The stock lines that count of the cards with these keys, shop by shop in the counted
// shops' order, then in cardStockOrder. Past `most` lines, the shop the read stopped in is
// left out whole, as are the shops after it, so no shop's copies are half counted: the
// first shop left out is named.
export async function cardsStock(
  db: Db,
  cardKeys: readonly string[],
  options: { area?: Area; most?: number } = {},
): Promise<CardsStock> {
  if (cardKeys.length === 0) return { copies: [], firstShopLeftOut: null };
  const list = sql`string_to_array(${cardKeys.join(",")}, ',')::uuid[]`;
  const stock = cardsStockJson(list, options);
  const [found] = await rows<{ stock: string }>(db, sql`SELECT ${stock.json} AS stock`);
  return stock.read(found!.stock);
}

// cardsStock's read, of the cards whose keys the uuid[] `cardKeys` holds, as a part of a
// statement that reads more: `json`, their lines as JSON text, and `read`, which takes that
// text to cardsStock's answer.
export function cardsStockJson(
  cardKeys: SQL,
  { area, most = MOST_CARDS_STOCK_LINES }: { area?: Area; most?: number } = {},
): { json: SQL; read: (json: string) => CardsStock } {
  const columns = sql`counted.slug AS shop, line.card_key::text AS card_key,
    line.scryfall_id::text AS scryfall_id, line.set_code, line.collector_number, line.finish,
    line.condition, line.lang, line.quantity,
    (line.shop_price * 100)::float8 AS shop_price_cents,
    row_number() OVER (ORDER BY ${cardStockOrder}) AS place`;
  const lines = countingLines(isOfCards(cardKeys), area, columns);
  const json = sql`(SELECT COALESCE(json_agg(found ORDER BY place), '[]')::text
    FROM (${lines} ORDER BY ${cardStockOrder} LIMIT ${most + 1}) AS found)`;
  const read = (text: string): CardsStock => {
    const found = JSON.parse(text) as {
      shop: string;
      card_key: string;
      scryfall_id: string;
      set_code: string;
      collector_number: string;
      finish: Finish;
      condition: Condition;
      lang: string;
      quantity: number | null;
      shop_price_cents: number | null;
    }[];
    const cut = found[most]?.shop;
    const kept = cut === undefined ? found : found.filter(({ shop }) => shop !== cut);
    const copies = kept.map((line) => ({
      shop: line.shop,
      cardKey: line.card_key,
      scryfallId: line.scryfall_id,
      setCode: line.set_code,
      collectorNumber: line.collector_number,
      finish: line.finish,
      condition: line.condition,
      lang: line.lang,
      quantity: line.quantity,
      shopPriceCents: line.shop_price_cents,
    }));
    return { copies, firstShopLeftOut: cut ?? null };
  };
  return { json, read };
}
