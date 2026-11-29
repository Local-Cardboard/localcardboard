import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { Area } from "./geography";
import { type Db, rows } from "./query";
import {
  cardPrinting,
  type Condition,
  conditions,
  droppedStockLine,
  type Finish,
  finishes,
  shop,
  stockArrival,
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
import { scryfallLanguages } from "@/lib/scryfall/languages";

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
  // or not it changed (decision 80), and it decides which of the source's stocks is the
  // latest (decision 142).
  arrivedAt: Date;
  lines: ShopStockLine[];
}

// What writing a shop's stock from one source did (decision 142).
export type StockWrite =
  // The stock is the source's latest now. Of its lines, this many were written; any other
  // was of copies a stock from another source listed later.
  | { kind: "written"; lines: number }
  // The source's latest stock arrived at the same time with the same lines: nothing changed.
  | { kind: "unchanged" }
  // The source's latest stock arrived later, at `latestArrivedAt`: none of this stock's lines
  // was written, though one of them can have ended another source's line.
  | { kind: "stale"; latestArrivedAt: Date };

// Writes a shop's whole stock from one source (decision 142). A line for some copies (shop,
// printing, finish, condition and language: the table's key) belongs to the stock that
// listed them and arrived last, from whichever source, at the same time the one whose
// source's name comes first in byte order, and is in stock only while that stock is its
// source's latest. So the stock table ends the same in any order of writing, as if each
// stock had been written in the order it arrived.
//
// A stock that arrived after the source's latest one, an empty one too, becomes the latest:
// the source's lines it leaves out are deleted, and each of its lines is written unless a
// stock that arrived later listed the same copies. One that arrived before the source's
// latest writes none of its lines and comes back stale, but a line of it that no stock that
// arrived later listed ends the line for those copies: in the order of arrival this stock
// took them over, and the source's latest stock, which left them out, dropped them. One
// that arrived at the same time changes nothing when its lines are the same as stored (in
// any order, its shop prices rounded to the cent), and fails otherwise.
//
// Every stock's lines are checked first, a stale one's too, whichever of them would be
// written. A line the stock table refuses (its checks: condition, finish, language, a count
// of 0 or more, a shop price that is a number above 0), a count that isn't a whole number, a
// shop price that isn't text, a printing that isn't stored, one line listed twice, or U+0000
// or half of a surrogate pair in the shop's slug, the source or a line's text fails the whole
// write, and nothing changes. A refused line is named with its value, the slug or source with
// its value, and a refused shop price is shown up to its first 40 characters. Of several
// refused lines, the first in the stock's order is named, though a line refused for its
// values comes before one listed twice or of a printing that isn't stored.
export async function writeShopStock(db: Db, stock: ShopStock): Promise<StockWrite> {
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
    if (!finishes.includes(line.finish)) {
      throw refuse(line, `a stock line's finish must be ${anyOf(finishes)}, not ${line.finish}`);
    }
    if (!conditions.includes(line.condition)) {
      throw refuse(
        line,
        `a stock line's condition must be ${anyOf(conditions)}, not ${line.condition}`,
      );
    }
    if (!SCRYFALL_LANGUAGES.has(line.lang)) {
      throw refuse(line, `a stock line's language must be a Scryfall code, not ${line.lang}`);
    }
    if (!("quantity" in line) && typeof line.inStock !== "boolean") {
      throw refuse(line, "a stock line's in-stock flag must be true or false");
    }
    if ("quantity" in line && !Number.isSafeInteger(line.quantity)) {
      throw refuse(line, `a stock line's count must be a whole number, not ${line.quantity}`);
    }
    if ("quantity" in line && line.quantity < 0) {
      throw refuse(line, `a stock line's count must be 0 or more, not ${line.quantity}`);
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
  // One JSON parameter, as text, however many lines: PGlite and postgres.js both send
  // text unchanged (a jsonb parameter differs between them).
  const stockLines = stockLinesOf(JSON.stringify(lines));
  const arrival = sql`${stock.arrivedAt.toISOString()}::timestamptz`;
  const source = sql`${stock.source}::text`;
  return db.transaction(async (tx) => {
    // The shop's row stays locked until this write commits, so an overlapping write of
    // the same shop's stock waits, then replaces it whole: the batches never mix. Another
    // shop's write locks that shop's rows, so it never waits for this one.
    const [found] = await rows<{ id: number }>(
      tx,
      sql`SELECT ${shop.id} AS id FROM ${shop} WHERE ${shop.slug} = ${stock.shop} FOR UPDATE`,
    );
    if (!found) throw new Error(`no shop with the slug ${stock.shop}`);
    // One row: the stock's digest, beside the source's latest stock when there is one.
    const [row] = await rows<{
      arrival: "first" | "later" | "same" | "earlier";
      latest_arrived_at: string | null;
      digest: string;
      same_lines: boolean;
      listed_again: number | null;
      not_stored: number | null;
    }>(
      tx,
      sql`WITH ${stockLines}
        SELECT CASE WHEN latest.arrived_at IS NULL THEN 'first'
            WHEN ${arrival} > latest.arrived_at THEN 'later'
            WHEN ${arrival} = latest.arrived_at THEN 'same'
            ELSE 'earlier' END AS arrival,
          to_char(latest.arrived_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            AS latest_arrived_at,
          stock.digest, stock.digest = latest.lines_digest AS same_lines, stock.listed_again,
          stock.not_stored
        FROM (
          SELECT ${stockLinesDigest} AS digest,
            (SELECT min(again.place)::int - 1 FROM (
              SELECT place, row_number() OVER (
                PARTITION BY scryfall_id, finish, condition, lang ORDER BY place) AS nth
              FROM line) AS again
            WHERE again.nth > 1) AS listed_again,
            (SELECT min(place)::int - 1 FROM line WHERE NOT EXISTS (
              SELECT FROM ${cardPrinting}
              WHERE ${cardPrinting.scryfallId} = line.scryfall_id)) AS not_stored
          FROM line
        ) AS stock
        LEFT JOIN ${stockArrival} AS latest
          ON latest.shop_id = ${found.id} AND latest.source = ${source}`,
    );
    const latest = row!;
    const listedAgain = latest.listed_again ?? Infinity;
    const notStored = latest.not_stored ?? Infinity;
    if (listedAgain < notStored) {
      throw refuse(
        stock.lines[listedAgain]!,
        "a stock line lists the same copies as an earlier line",
      );
    }
    if (notStored < Infinity) {
      throw refuse(stock.lines[notStored]!, "a stock line's printing isn't stored");
    }
    if (latest.arrival === "same") {
      if (latest.same_lines) return { kind: "unchanged" };
      throw new Error(
        `${stock.shop}'s stock from ${stock.source} that arrived at ` +
          `${stock.arrivedAt.toISOString()} was written before with other lines`,
      );
    }
    // The stock's lines no stock that arrived later listed: each takes over the line for its
    // copies, if there is one, or the mark of the line dropped last.
    const takesHeld = takesOver(arrival, source, stockLine.updatedAt, stockLine.source);
    const takesDropped = takesOver(
      arrival,
      source,
      droppedStockLine.listedAt,
      droppedStockLine.source,
    );
    const linesHeld = isLineOf(stockLine);
    const linesDropped = isLineOf(droppedStockLine);
    const winning = sql`winning AS (
      SELECT * FROM line
      WHERE NOT EXISTS (
          SELECT FROM ${stockLine}
          WHERE ${stockLine.shopId} = ${found.id} AND ${linesHeld} AND NOT ${takesHeld})
        AND NOT EXISTS (
          SELECT FROM ${droppedStockLine}
          WHERE ${droppedStockLine.shopId} = ${found.id} AND ${linesDropped}
            AND NOT ${takesDropped})
    )`;
    if (latest.arrival === "earlier") {
      // The source's latest stock left these copies out, so it dropped them after this
      // stock took them over: their line ends, and its mark is this stock's.
      const heldWon = isLineOf(stockLine, WINNING);
      await tx.execute(
        sql`WITH ${stockLines}, ${winning}, ended AS (
            DELETE FROM ${stockLine} USING winning
            WHERE ${stockLine.shopId} = ${found.id} AND ${heldWon}
          )
          INSERT INTO ${droppedStockLine}
            (shop_id, scryfall_id, finish, condition, lang, source, listed_at)
          SELECT ${found.id}, scryfall_id, finish, condition, lang, ${source}, ${arrival}
          FROM winning
          ON CONFLICT (shop_id, scryfall_id, finish, condition, lang) DO UPDATE SET
            source = excluded.source, listed_at = excluded.listed_at`,
      );
      return { kind: "stale", latestArrivedAt: new Date(latest.latest_arrived_at!) };
    }
    // The source's lines this stock leaves out are deleted, each kept as dropped with the
    // arrival time of the stock that last listed it.
    await tx.execute(
      sql`WITH ${stockLines}, dropped AS (
          DELETE FROM ${stockLine}
          WHERE ${stockLine.shopId} = ${found.id} AND ${stockLine.source} = ${source}
            AND NOT EXISTS (SELECT FROM line WHERE ${linesHeld})
          RETURNING shop_id, scryfall_id, finish, condition, lang, source, updated_at
        )
        INSERT INTO ${droppedStockLine}
          (shop_id, scryfall_id, finish, condition, lang, source, listed_at)
        SELECT * FROM dropped`,
    );
    const droppedWon = isLineOf(droppedStockLine, WINNING);
    const [written] = await rows<{ lines: number }>(
      tx,
      sql`WITH ${stockLines}, ${winning}, written AS (
          INSERT INTO ${stockLine} (shop_id, scryfall_id, finish, condition, lang, quantity,
            in_stock, shop_price, source, updated_at)
          SELECT ${found.id}, scryfall_id, finish, condition, lang, quantity, in_stock,
            shop_price, ${source}, ${arrival}
          FROM winning
          ON CONFLICT (shop_id, scryfall_id, finish, condition, lang) DO UPDATE SET
            quantity = excluded.quantity, in_stock = excluded.in_stock,
            shop_price = excluded.shop_price, source = excluded.source,
            updated_at = excluded.updated_at
          RETURNING 1
        ), relisted AS (
          DELETE FROM ${droppedStockLine} USING winning
          WHERE ${droppedStockLine.shopId} = ${found.id} AND ${droppedWon}
        )
        SELECT count(*)::int AS lines FROM written`,
    );
    await tx.execute(
      sql`INSERT INTO ${stockArrival} (shop_id, source, arrived_at, lines_digest)
        VALUES (${found.id}, ${source}, ${arrival}, ${latest.digest})
        ON CONFLICT (shop_id, source) DO UPDATE SET
          arrived_at = excluded.arrived_at, lines_digest = excluded.lines_digest`,
    );
    return { kind: "written", lines: written!.lines };
  });
}

// A stock's lines (writeShopStock's JSON) as `line`, for a statement's WITH: each with its
// place in the stock, from 1.
const stockLinesOf = (linesJson: string): SQL =>
  sql`line AS (
    SELECT * FROM ROWS FROM (jsonb_to_recordset(${linesJson}::text::jsonb) AS (
      scryfall_id uuid, finish text, condition text, lang text, quantity integer,
      in_stock boolean, shop_price numeric
    )) WITH ORDINALITY AS line (scryfall_id, finish, condition, lang, quantity, in_stock,
      shop_price, place)
  )`;

// The digest of a stock's lines as the stock table stores them, over `line`'s columns:
// the same lines give the same digest in any order, however the stock writes a printing
// ID or a shop price. The backfill migration (drizzle/20261129154618_stock_arrival_backfill)
// works out its stocks' digests the same way.
const storedShopPrice = sql.raw(`line.shop_price::${stockLine.shopPrice.getSQLType()}`);
const stockLinesDigest = sql`encode(sha256(convert_to(coalesce(jsonb_agg(
    jsonb_build_array(line.scryfall_id, line.finish, line.condition, line.lang,
      line.quantity, line.in_stock, ${storedShopPrice})
    ORDER BY line.scryfall_id, line.finish COLLATE "C", line.condition COLLATE "C",
      line.lang COLLATE "C"
  )::text, '[]'), 'UTF8')), 'hex')`;

// Whether a row of `lines` (a stock's `line`, or its `winning` lines) is of the same copies
// as a row of `table` (the stock table or its dropped lines): the same printing, finish,
// condition and language.
const LINE = sql.raw("line");
const WINNING = sql.raw("winning");
const isLineOf = (table: typeof stockLine | typeof droppedStockLine, lines = LINE): SQL =>
  sql`${lines}.scryfall_id = ${table.scryfallId} AND ${lines}.finish = ${table.finish}
    AND ${lines}.condition = ${table.condition} AND ${lines}.lang = ${table.lang}`;

const SCRYFALL_LANGUAGES: ReadonlySet<string> = new Set(scryfallLanguages);

// The values of `list`, for a refusal: "a, b or c".
function anyOf(list: readonly string[]): string {
  const allButLast = list.slice(0, -1).join(", ");
  return `${allButLast} or ${list.at(-1)}`;
}

// Whether the stock that arrived at `arrivedAt` from `source` takes the copies of a line
// from the stock that listed them at `listedAt` from `listedBy` (decision 142): the one
// that arrived later does, and at the same time the one whose source's name comes first in
// byte order.
const takesOver = (
  arrivedAt: SQLWrapper,
  source: SQLWrapper,
  listedAt: SQLWrapper,
  listedBy: SQLWrapper,
): SQL =>
  sql`(${arrivedAt} > ${listedAt}
    OR (${arrivedAt} = ${listedAt} AND ${source} COLLATE "C" < ${listedBy}))`;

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
