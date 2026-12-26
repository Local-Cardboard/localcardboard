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
import { cardKey, isOfCard, isShown } from "./shown-printings";
import type { StockCoverage } from "@/lib/contract";
import { isStorableText, shownText } from "@/lib/parse";
import { scryfallLanguages } from "@/lib/scryfall/languages";

export type ShopStockLine = {
  scryfallId: string;
  finish: Finish;
  condition: Condition;
  lang: string;
  shopPrice: string | null;
} & ({ quantity: number } | { inStock: boolean });

export interface ShopStock {
  shop: string;
  source: string;
  arrivedAt: Date;
  lines: ShopStockLine[];
}

export type StockWrite =
  | { kind: "written"; lines: number; notShown: number }
  | { kind: "unchanged" }
  | { kind: "stale"; latestArrivedAt: Date };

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
    ].map(shownText);
    return new Error(
      `${problem} (${stock.shop}'s stock line of printing ${printing}: ` +
        `${finish}, ${condition}, ${lang})`,
    );
  };
  const refused = await firstRefusedInputs(db, stock.lines);
  for (const [index, line] of stock.lines.entries()) {
    const problem = lineProblem(line, index === refused.price);
    if (problem) throw refuse(line, problem);
  }
  if (refused.printing !== null) {
    throw refuse(stock.lines[refused.printing]!, "a stock line's printing must be a UUID");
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
    const [found] = await rows<{ id: number }>(
      tx,
      sql`SELECT ${shop.id} AS id FROM ${shop} WHERE ${shop.slug} = ${stock.shop} FOR NO KEY UPDATE`,
    );
    if (!found) throw new Error(`no shop with the slug ${stock.shop}`);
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
    const takesHeld = takesOver(arrival, source, stockLine.updatedAt, stockLine.source);
    const takesDropped = takesOver(
      arrival,
      source,
      droppedStockLine.listedAt,
      droppedStockLine.source,
    );
    const linesHeld = isLineOf(stockLine);
    const linesDropped = isLineOf(droppedStockLine);
    // Check each primary key directly. With no statistics for this shop, an anti-join
    // can scan all its newer lines for every incoming line. Only a matching row can block it.
    const winning = sql`winning AS (
      SELECT * FROM line
      WHERE (SELECT ${takesHeld} FROM ${stockLine}
          WHERE ${stockLine.shopId} = ${found.id} AND ${linesHeld}) IS NOT FALSE
        AND (SELECT ${takesDropped} FROM ${droppedStockLine}
          WHERE ${droppedStockLine.shopId} = ${found.id} AND ${linesDropped}) IS NOT FALSE
    )`;
    if (latest.arrival === "earlier") {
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
    // For a new source Postgres can expect one stored row and scan the whole delivery for
    // each one. NOT IN lets it hash the incoming keys once. The primary key and the checks
    // above keep all four columns non-null on both sides.
    await tx.execute(
      sql`WITH ${stockLines}, dropped AS (
          DELETE FROM ${stockLine}
          WHERE ${stockLine.shopId} = ${found.id} AND ${stockLine.source} = ${source}
            AND (${stockLine.scryfallId}, ${stockLine.finish}, ${stockLine.condition}, ${stockLine.lang})
              NOT IN (SELECT scryfall_id, finish, condition, lang FROM line)
          RETURNING shop_id, scryfall_id, finish, condition, lang, source, updated_at
        )
        INSERT INTO ${droppedStockLine}
          (shop_id, scryfall_id, finish, condition, lang, source, listed_at)
        SELECT * FROM dropped`,
    );
    const droppedWon = isLineOf(droppedStockLine, WINNING);
    const [written] = await rows<{ lines: number; notShown: number }>(
      tx,
      sql`WITH ${stockLines}, ${winning}, resolved AS (
          SELECT winning.*, ${cardKey} AS card_key, NOT (${isShown}) AS not_shown
          FROM winning
          JOIN ${cardPrinting} ON ${cardPrinting.scryfallId} = winning.scryfall_id
        ), written AS (
          INSERT INTO ${stockLine} (shop_id, scryfall_id, card_key, finish, condition, lang,
            quantity, in_stock, shop_price, source, updated_at)
          SELECT ${found.id}, scryfall_id, card_key, finish, condition, lang, quantity, in_stock,
            shop_price, ${source}, ${arrival}
          FROM resolved
          ON CONFLICT (shop_id, scryfall_id, finish, condition, lang) DO UPDATE SET
            card_key = excluded.card_key, quantity = excluded.quantity, in_stock = excluded.in_stock,
            shop_price = excluded.shop_price, source = excluded.source,
            updated_at = excluded.updated_at
          RETURNING 1
        ), relisted AS (
          DELETE FROM ${droppedStockLine} USING winning
          WHERE ${droppedStockLine.shopId} = ${found.id} AND ${droppedWon}
        )
        SELECT (SELECT count(*)::int FROM written) AS lines,
          count(*) FILTER (WHERE not_shown)::int AS "notShown"
        FROM resolved`,
    );
    await tx.execute(
      sql`INSERT INTO ${stockArrival} (shop_id, source, arrived_at, lines_digest)
        VALUES (${found.id}, ${source}, ${arrival}, ${latest.digest})
        ON CONFLICT (shop_id, source) DO UPDATE SET
          arrived_at = excluded.arrived_at, lines_digest = excluded.lines_digest`,
    );
    return { kind: "written", ...written! };
  });
}

const stockLinesOf = (linesJson: string): SQL =>
  sql`line AS (
    SELECT * FROM ROWS FROM (jsonb_to_recordset(${linesJson}::text::jsonb) AS (
      scryfall_id uuid, finish text, condition text, lang text, quantity integer,
      in_stock boolean, shop_price numeric
    )) WITH ORDINALITY AS line (scryfall_id, finish, condition, lang, quantity, in_stock,
      shop_price, place)
  )`;

const storedShopPrice = sql.raw(`line.shop_price::${stockLine.shopPrice.getSQLType()}`);
const stockLinesDigest = sql`encode(sha256(convert_to(coalesce(jsonb_agg(
    jsonb_build_array(line.scryfall_id, line.finish, line.condition, line.lang,
      line.quantity, line.in_stock, ${storedShopPrice})
    ORDER BY line.scryfall_id, line.finish COLLATE "C", line.condition COLLATE "C",
      line.lang COLLATE "C"
  )::text, '[]'), 'UTF8')), 'hex')`;

const LINE = sql.raw("line");
const WINNING = sql.raw("winning");
const isLineOf = (table: typeof stockLine | typeof droppedStockLine, lines = LINE): SQL =>
  sql`${lines}.scryfall_id = ${table.scryfallId} AND ${lines}.finish = ${table.finish}
    AND ${lines}.condition = ${table.condition} AND ${lines}.lang = ${table.lang}`;

const SCRYFALL_LANGUAGES: ReadonlySet<string> = new Set(scryfallLanguages);

// The most a PostgreSQL integer holds.
const MOST_COPIES = 2147483647;

// What is wrong with a stock line, if anything. JSON would turn a count that isn't a whole
// number into no count at all, so the write would quietly keep the line as just "in
// stock" (Greptile on #188), and a price passed as the number NaN into no price (#583).
function lineProblem(line: ShopStockLine, priceRefused: boolean): string | undefined {
  const { finish, condition, lang, shopPrice: price } = line;
  const unstorable =
    unstorableTextRefusal("a stock line's printing", line.scryfallId) ??
    unstorableTextRefusal("a stock line's finish", finish) ??
    unstorableTextRefusal("a stock line's condition", condition) ??
    unstorableTextRefusal("a stock line's language", lang);
  if (unstorable) return unstorable;
  if (!finishes.includes(finish))
    return `a stock line's finish must be ${anyOf(finishes)}, not ${finish}`;
  if (!conditions.includes(condition)) {
    return `a stock line's condition must be ${anyOf(conditions)}, not ${condition}`;
  }
  if (!SCRYFALL_LANGUAGES.has(lang))
    return `a stock line's language must be a Scryfall code, not ${lang}`;
  if (!("quantity" in line)) {
    if (typeof line.inStock !== "boolean")
      return "a stock line's in-stock flag must be true or false";
  } else if (!Number.isSafeInteger(line.quantity)) {
    return `a stock line's count must be a whole number, not ${line.quantity}`;
  } else if (line.quantity < 0) {
    return `a stock line's count must be 0 or more, not ${line.quantity}`;
  } else if (line.quantity > MOST_COPIES) {
    return `a stock line's count must be at most ${MOST_COPIES}, not ${line.quantity}`;
  }
  if (price === null) return undefined;
  if (typeof price !== "string") return `a stock line's shop price must be text, not ${price}`;
  if (isStorableText(price) && !priceRefused) return undefined;
  return (
    "a stock line's shop price must be a number from 0.01 to 99999999.99 once rounded " +
    `to the cent, not ${shownPrice(price)}`
  );
}

function anyOf(list: readonly string[]): string {
  const allButLast = list.slice(0, -1).join(", ");
  return `${allButLast} or ${list.at(-1)}`;
}

const takesOver = (
  arrivedAt: SQLWrapper,
  source: SQLWrapper,
  listedAt: SQLWrapper,
  listedBy: SQLWrapper,
): SQL =>
  sql`(${arrivedAt} > ${listedAt}
    OR (${arrivedAt} = ${listedAt} AND ${source} COLLATE "C" < ${listedBy}))`;

function unstorableTextRefusal(what: string, text: string): string | undefined {
  if (isStorableText(text)) return undefined;
  return `${what} must be text without U+0000 or an unpaired surrogate, not ${JSON.stringify(text)}`;
}

const SHOWN_PRICE_CHARACTERS = 40;

// A refused shop price as its refusal shows it: quoted when it holds a character
// Postgres can't store, and cut to its first 40 characters (whole code points, so a
// surrogate pair is never split) with its length when it is longer.
function shownPrice(price: string): string {
  const characters = Array.from(price);
  const cut = characters.length > SHOWN_PRICE_CHARACTERS;
  const firstCharacters = characters.slice(0, SHOWN_PRICE_CHARACTERS).join("");
  const head = cut ? `${firstCharacters}…` : price;
  const shown = isStorableText(price) ? head : JSON.stringify(head);
  return cut ? `${shown} (${characters.length} characters)` : shown;
}

async function firstRefusedInputs(
  db: Db,
  lines: readonly ShopStockLine[],
): Promise<{ price: number | null; printing: number | null }> {
  const inputs = JSON.stringify(
    lines.map(({ scryfallId, shopPrice }) => ({
      printing: isStorableText(scryfallId) ? scryfallId : null,
      price: typeof shopPrice === "string" && isStorableText(shopPrice) ? shopPrice : null,
    })),
  );
  const columnType = stockLine.shopPrice.getSQLType();
  const asColumnType = sql.raw(columnType);
  const taken = takesShopPrice(sql`price::${asColumnType}`);
  const [refused] = await rows<{ price: number | null; printing: number | null }>(
    db,
    sql`SELECT (min(place) FILTER (WHERE price IS NOT NULL
          AND NOT CASE WHEN pg_input_is_valid(price, ${columnType}) THEN ${taken} ELSE false END)
        - 1)::int AS price,
      (min(place) FILTER (WHERE NOT pg_input_is_valid(printing, 'uuid')) - 1)::int AS printing
      FROM ROWS FROM (jsonb_to_recordset(${inputs}::text::jsonb) AS (printing text, price text))
      WITH ORDINALITY AS line (printing, price, place)`,
  );
  return refused!;
}

// The source dev-stock writes. No shop's inventory route has this name.
export const MADE_UP_SOURCE = "made-up";

function countingLines(printings: SQL, counted: SQL, columns: SQL): SQL {
  return sql`WITH target_printings AS MATERIALIZED (
      SELECT ${cardPrinting.scryfallId} AS scryfall_id, ${cardKey} AS card_key,
        ${cardPrinting.setCode} AS set_code, ${cardPrinting.collectorNumber} AS collector_number
      FROM ${cardPrinting}
      WHERE ${isShown} AND ${printings}
    ),
    printing_ids AS MATERIALIZED (
      SELECT array_agg(scryfall_id ORDER BY scryfall_id) AS ids FROM target_printings
    ),
    counted_shops AS MATERIALIZED (
      SELECT * FROM ${counted} AS counted
    )
    SELECT ${columns}
    FROM printing_ids
    CROSS JOIN counted_shops AS counted
    CROSS JOIN LATERAL (
      SELECT ${stockLine.shopId} AS shop_id, ${stockLine.scryfallId} AS scryfall_id,
        ${stockLine.finish} AS finish, ${stockLine.condition} AS condition,
        ${stockLine.lang} AS lang, ${stockLine.quantity} AS quantity,
        ${stockLine.shopPrice} AS shop_price, ${stockLine.updatedAt} AS updated_at,
        ${stockLine.source} = ${MADE_UP_SOURCE} AS made_up,
        p.card_key, p.set_code, p.collector_number
      FROM ${stockLine}
      JOIN target_printings AS p ON p.scryfall_id = ${stockLine.scryfallId}
      WHERE printing_ids.ids IS NOT NULL
        AND ${stockLine.shopId} = counted.id
        AND ${stockLine.inStock}
        AND ${stockLine.scryfallId} = ANY(printing_ids.ids)
    ) AS line`;
}

function hasArrival(shopId: SQLWrapper): SQL {
  return sql`EXISTS (SELECT FROM ${stockArrival} WHERE ${stockArrival.shopId} = ${shopId})`;
}

export function stockCoverageCounts(area: Area | undefined): SQL {
  return sql`SELECT count(*)::int AS counted_shops,
      count(*) FILTER (WHERE ${hasArrival(sql`listed.id`)})::int AS shops_with_arrivals
    FROM ${countedShops({ area })} AS listed`;
}

export function stockCoverage(countedShops: number, shopsWithArrivals: number): StockCoverage {
  let status: StockCoverage["status"] = "all-reported";
  if (!countedShops) status = "no-shops";
  else if (!shopsWithArrivals) status = "unknown";
  else if (shopsWithArrivals < countedShops) status = "partial";
  return { status, countedShops, shopsWithArrivals };
}

export const snapshotShopsQuery: SQL = sql`SELECT ${shop.id} AS id, ${shop.slug} AS slug,
  ${shop.name} AS name, ST_Y(${shop.location}::geometry) AS lat,
  ST_X(${shop.location}::geometry) AS lng, ${shop.listed} AS listed, ${hasArrival(shop.id)} AS arrived
  FROM ${shop} ORDER BY ${shop.id}`;

export const snapshotStockLinesQuery: SQL = sql`SELECT ${stockLine.scryfallId} AS scryfall_id,
  ${stockLine.shopId} AS shop_id, ${stockLine.finish} AS finish, ${stockLine.lang} AS lang,
  ${stockLine.shopPrice}::text AS price
  FROM ${stockLine} WHERE ${stockLine.inStock}`;

// The counted shops' IDs as one list, so stock_line's pages are read once for all of
// them: joined shop by shop, each shop read most of its pages again. EXISTS skips the
// stock lines when no shop is counted.
function inStockAt(shops: SQL): SQL {
  const counted = sql`SELECT counted.id FROM ${shops} AS counted`;
  return sql`${stockLine.inStock} AND ${stockLine.shopId} = ANY (ARRAY(${counted}))
      AND EXISTS (${counted})`;
}

export function stockSummaryOfShown({ area }: { area?: Area } = {}): SQL {
  const available = inStockAt(countedShops({ area }));
  return sql`(SELECT ${stockLine.scryfallId} AS scryfall_id, ${stockLine.shopId} AS shop_id,
      ${stockLine.finish} AS finish, ${stockLine.lang} AS lang,
      ${stockLine.shopPrice} AS shop_price
    FROM ${stockLine}
    WHERE ${available})`;
}

export interface CardStockLine {
  scryfallId: string;
  finish: Finish;
  condition: Condition;
  lang: string;
  quantity: number | null;
  shopPrice: string | null;
  lastUpdated: Date;
  madeUp: boolean;
  shop: FoundShop;
}

function inListOrder(list: readonly string[], column: unknown): SQL {
  const values = sql.join(
    list.map((value) => sql`${value}`),
    sql`, `,
  );
  return sql`array_position(ARRAY[${values}]::text[], ${column})`;
}

const finishOrder = inListOrder(finishes, sql`line.finish`);
const conditionOrder = inListOrder(conditions, sql`line.condition`);
const cardStockOrder = sql`${countedShopOrder}, line.set_code, line.collector_number,
  ${finishOrder}, ${conditionOrder}, line.lang`;
const lastUpdatedText = sql`to_char(line.updated_at AT TIME ZONE 'UTC',
  'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

export type CardStockRow = Omit<CardStockLine, "lastUpdated" | "shop"> & {
  lastUpdated: string;
  shop: FoundShopJson;
};

export function cardStockRows(printings: SQL, shops: SQL): SQL {
  const columns = sql`line.scryfall_id AS "scryfallId", line.finish, line.condition,
    line.lang, line.quantity, line.shop_price::text AS "shopPrice",
    ${lastUpdatedText} AS "lastUpdated", line.made_up AS "madeUp", counted.found AS shop`;
  return sql`${countingLines(printings, shops, columns)} ORDER BY ${cardStockOrder}`;
}

export function pricedStockRows(printings: SQL, shopId: SQL): SQL {
  return sql`SELECT line.scryfall_id, line.shop_id, line.finish, line.condition, line.lang,
      line.quantity, line.in_stock, line.shop_price, ${lastUpdatedText} AS last_updated,
      line.source = ${MADE_UP_SOURCE} AS made_up,
      ${finishOrder} AS finish_order, ${conditionOrder} AS condition_order
    FROM (SELECT * FROM ${stockLine}
      WHERE ${stockLine.shopId} = ${shopId} AND ${stockLine.inStock} AND ${stockLine.shopPrice} IS NOT NULL
        AND ${stockLine.scryfallId} = ANY(ARRAY(${printings}))) AS line`;
}

// One index lookup over all candidate printings at counted shops. EXISTS skips the
// stock lines when no shop is counted.
export function stockedPrintings(printings: SQL, shops: SQL): SQL {
  return sql`SELECT DISTINCT ${stockLine.scryfallId} AS scryfall_id FROM ${stockLine}
    WHERE ${stockLine.scryfallId} = ANY (ARRAY(${printings})) AND ${inStockAt(shops)}`;
}

// Whether one printing has at least one in-stock listing at a counted shop, stopping at
// its first matching line. OFFSET 0 and IS TRUE keep Postgres from pulling the subquery
// into a join, so an ordered scan with LIMIT probes only until the page is full.
export function hasCountedStock(printingId: SQL, shops: SQL): SQL {
  return sql`EXISTS (
    SELECT FROM ${stockLine}
    WHERE ${stockLine.scryfallId} = ${printingId} AND ${stockLine.inStock}
      AND (${stockLine.shopId} IN (SELECT counted.id FROM ${shops} AS counted)) IS TRUE
    OFFSET 0)`;
}

// Every listing of a page's printings at counted shops, grouped by printing. OFFSET 0
// with ANY(ARRAY(...)) keeps Postgres on stock_line_scryfall_id_idx even when an area
// filter underestimates counted shops and would otherwise loop over stock_line_pkey.
export function printingListingsByPrinting(printings: SQL, shops: SQL): SQL {
  return sql`SELECT line.scryfall_id,
      json_agg(json_build_object(
        'shop', counted.slug, 'finish', line.finish, 'condition', line.condition,
        'language', line.lang, 'shopPrice', line.shop_price::text,
        'madeUp', line.source = ${MADE_UP_SOURCE}
      ) ORDER BY ${countedShopOrder}, ${finishOrder}, ${conditionOrder}, line.lang) AS listings
    FROM (
      SELECT ${stockLine.scryfallId} AS scryfall_id, ${stockLine.shopId} AS shop_id,
        ${stockLine.finish} AS finish, ${stockLine.condition} AS condition,
        ${stockLine.lang} AS lang, ${stockLine.shopPrice} AS shop_price,
        ${stockLine.source} AS source
      FROM ${stockLine}
      WHERE ${stockLine.scryfallId} = ANY (ARRAY(${printings})) AND ${inStockAt(shops)}
      OFFSET 0
    ) AS line
    JOIN ${shops} AS counted ON counted.id = line.shop_id
    GROUP BY line.scryfall_id`;
}

// How many of these shops have one printing in stock, without building or sorting its listings.
export function printingShopCount(printing: SQL, shops: SQL): SQL {
  return sql`(SELECT count(DISTINCT line.shop_id)::int
    FROM ${stockLine} AS line JOIN ${shops} AS counted ON counted.id = line.shop_id
    WHERE line.scryfall_id = ${printing} AND line.in_stock)`;
}

// @internal Tests read all printings of a card. The card routes request stock for one printing.
export async function cardStock(
  db: Db,
  cardKey: string,
  { area }: { area?: Area } = {},
): Promise<CardStockLine[]> {
  const lines = cardStockRows(isOfCard(cardKey), countedShops({ area }));
  const found = await rows<CardStockRow>(db, lines);
  return found.map((line) => ({
    ...line,
    lastUpdated: new Date(line.lastUpdated),
    shop: readFoundShop(line.shop),
  }));
}

export interface CopiesAtShop {
  shop: string;
  cardKey: string;
  scryfallId: string;
  setCode: string;
  collectorNumber: string;
  finish: Finish;
  condition: Condition;
  lang: string;
  quantity: number | null;
  // Null when the shop gives no price. A whole number, read as float8: the column takes
  // shop prices past an integer's range in cents.
  shopPriceCents: number | null;
  lastUpdated: Date;
  madeUp: boolean;
}

const MOST_CARDS_STOCK_LINES = 20_000;

interface CardsStock {
  copies: CopiesAtShop[];
  firstShopLeftOut: string | null;
}

// @internal Tests read a list of cards' stock with it; the deck check runs cardsStockJson.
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

export type DeckStockNeeds =
  | {
      mode: "any";
      needed: SQL;
      requestedPrintings: SQL;
    }
  | {
      mode: "exact";
      needed: SQL;
    };

interface DeckStockSource {
  column: "card_key" | "scryfall_id";
  ids: SQL;
  needs?: DeckStockNeeds;
}

// `column` is the stock_line column the deck's uuid array names: card_key for any printing of
// each card, scryfall_id for exactly the named printings.
function shopFirstStockJson(
  { column, ids, needs }: DeckStockSource,
  { area, most = MOST_CARDS_STOCK_LINES }: { area?: Area; most?: number } = {},
): { json: SQL; read: (json: string) => CardsStock } {
  const key = sql.raw(column);
  // With needs, prunes each shop's listings per card (or per printing in exact mode) in a
  // narrow WindowAgg before the line cap. GROUPS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
  // keeps every listing in the cutoff shop_price tier so named-printing tie-breaking and
  // quantity-unknown flags stay exact; `OR is_req` keeps requested printings in `any` mode so
  // `hasExactPrinting` stays exact.
  const neededCtes = needs
    ? sql`needed AS MATERIALIZED (${needs.needed}),
    ${
      needs.mode === "any"
        ? sql`req_printing AS MATERIALIZED (
      SELECT ARRAY(SELECT r.scryfall_id FROM (${needs.requestedPrintings}) AS r) AS list
    ),`
        : sql``
    }`
    : sql``;
  const pruneColumns = needs
    ? sql`, n.needed_qty,
            COALESCE(
              SUM(COALESCE(line.quantity, 1)::bigint) OVER (
                PARTITION BY line.${key}
                ORDER BY line.shop_price ASC NULLS LAST
                GROUPS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
              ),
              0
            ) AS prev_tier_qty${
              needs.mode === "any"
                ? sql`, line.scryfall_id = ANY((SELECT list FROM req_printing)::uuid[]) AS is_req`
                : sql``
            }`
    : sql``;
  const pruneJoin = needs ? sql`JOIN needed AS n ON n.${key} = line.${key}` : sql``;
  const keepRow = !needs
    ? sql``
    : needs.mode === "any"
      ? sql`WHERE line.prev_tier_qty < line.needed_qty OR line.is_req`
      : sql`WHERE line.prev_tier_qty < line.needed_qty`;
  // Order counted shops first, then probe each shop's in-stock listings directly by
  // (shop_id, card_key) or (shop_id, scryfall_id) via LATERAL so LIMIT stops after `most + 1`
  // rows without scanning remaining shops or fanning out each card key across all of its
  // printings.
  const json = sql`(
    WITH ${neededCtes}
    keys AS MATERIALIZED (
      SELECT ${ids} AS list
    ),
    counted AS (
      SELECT id, slug, distance_miles
      FROM ${countedShops({ area })} AS counted
      ORDER BY ${countedShopOrder}
      OFFSET 0
    )
    SELECT COALESCE(json_agg(found), '[]')::text
    FROM (
      SELECT per_shop.*
      FROM counted
      CROSS JOIN LATERAL (
        SELECT counted.slug AS shop, line.card_key::text AS card_key,
          line.scryfall_id::text AS scryfall_id, line.set_code, line.collector_number,
          line.finish, line.condition, line.lang, line.quantity,
          (line.shop_price * 100)::float8 AS shop_price_cents,
          ${lastUpdatedText} AS last_updated,
          line.source = ${MADE_UP_SOURCE} AS made_up
        FROM (
          SELECT line.card_key, line.scryfall_id, line.finish, line.condition, line.lang,
            line.quantity, line.shop_price, line.updated_at, line.source,
            ${cardPrinting.setCode} AS set_code,
            ${cardPrinting.collectorNumber} AS collector_number${pruneColumns}
          FROM ${stockLine} AS line
          JOIN ${cardPrinting} ON ${cardPrinting.scryfallId} = line.scryfall_id
          ${pruneJoin}
          WHERE line.shop_id = counted.id
            AND line.${key} = ANY((SELECT list FROM keys)::uuid[])
            AND line.in_stock
            AND ${isShown}
        ) AS line
        ${keepRow}
        ORDER BY line.set_code, line.collector_number,
          ${finishOrder}, ${conditionOrder}, line.lang
        OFFSET 0
      ) AS per_shop
      LIMIT ${most + 1}
    ) AS found
  )`;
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
      last_updated: string;
      made_up: boolean;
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
      lastUpdated: new Date(line.last_updated),
      madeUp: line.made_up,
    }));
    return { copies, firstShopLeftOut: cut ?? null };
  };
  return { json, read };
}

export function cardsStockJson(
  cardKeys: SQL,
  options: { area?: Area; most?: number } = {},
): { json: SQL; read: (json: string) => CardsStock } {
  return shopFirstStockJson({ column: "card_key", ids: cardKeys }, options);
}

// The deck check's stock: `any` mode reads every printing of each needed card, `exact` mode
// only the named printings' listings, and both keep per shop only the listings a cover can use.
export function deckStockJson(
  needs: DeckStockNeeds,
  options: { area?: Area; most?: number } = {},
): { json: SQL; read: (json: string) => CardsStock } {
  const column = needs.mode === "exact" ? "scryfall_id" : "card_key";
  const ids = sql`ARRAY(SELECT ${sql.raw(column)} FROM needed)`;
  return shopFirstStockJson({ column, ids, needs }, options);
}

export type NoStockYet = { noStockYet: boolean };

// The shops with a made-up stock line. A made-up arrival finds them by its primary key, so
// a database with none reads no stock line. A real import can take over every line and
// leave that arrival behind, so the line decides.
export const madeUpShops = {
  json: sql`(SELECT COALESCE(json_agg(${shop.slug}), '[]')::text
    FROM ${stockArrival} JOIN ${shop} ON ${shop.id} = ${stockArrival.shopId}
    WHERE ${stockArrival.source} = ${MADE_UP_SOURCE} AND EXISTS (
      SELECT FROM ${stockLine}
      WHERE ${stockLine.shopId} = ${stockArrival.shopId}
        AND ${stockLine.source} = ${stockArrival.source}))`,
  mark<S extends { slug: string }>(
    json: string,
    shops: readonly S[],
  ): (S & { madeUpStock?: true })[] {
    const madeUp = new Set(JSON.parse(json) as string[]);
    return shops.map((found) => (madeUp.has(found.slug) ? { ...found, madeUpStock: true } : found));
  },
  async slugs(db: Db): Promise<ReadonlySet<string>> {
    const [found] = await rows<{ shops: string }>(db, sql`SELECT ${madeUpShops.json} AS shops`);
    return new Set(JSON.parse(found!.shops) as string[]);
  },
};

// The mark reads only stock arrivals, never the inventory route.
export const stockArrivals = {
  json: sql`(SELECT COALESCE(json_agg(DISTINCT ${shop.slug}), '[]')::text
    FROM ${stockArrival} JOIN ${shop} ON ${shop.id} = ${stockArrival.shopId})`,
  mark<S extends { slug: string }>(json: string, shops: readonly S[]): (S & NoStockYet)[] {
    const arrived = new Set(JSON.parse(json) as string[]);
    return shops.map((found) => ({ ...found, noStockYet: !arrived.has(found.slug) }));
  },
};
