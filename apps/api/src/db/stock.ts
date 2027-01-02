import { createHash } from "node:crypto";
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
import { createStaging, type Stager, type StagingRow, type StagingTable } from "./staging";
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

const STOCK_STAGE_COPY_MIN = 500;
const STOCK_STAGE_JSON_BATCH = 2_000;
const DIGEST_CHUNK_BYTES = 32 * 1024;
const EMPTY_LINES_DIGEST = createHash("sha256").update("[]").digest("hex");

const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIMPLE_PRICE = /^(\d+)(?:\.(\d{1,2}))?$/;

const FINISH_SET: ReadonlySet<string> = new Set(finishes);
const CONDITION_SET: ReadonlySet<string> = new Set(conditions);

const SHOP_PRICE_SQL_TYPE = sql.raw(stockLine.shopPrice.getSQLType());

const STOCK_LINE_STAGING: StagingTable = {
  name: "stock_line_staging",
  columns: {
    place: "integer",
    scryfall_id: "uuid",
    finish: "text",
    condition: "text",
    lang: "text",
    quantity: "integer",
    in_stock: "boolean",
    shop_price: stockLine.shopPrice.getSQLType(),
  },
  nullable: ["quantity", "shop_price"],
  onCommitDrop: true,
};

// Formats a simple non-zero decimal price (up to 8 whole digits, up to 2 fractional digits)
// identically to PostgreSQL numeric(10, 2)::text, or returns null for anything that needs
// PostgreSQL parsing/rounding/refusal (scientific notation, whitespace, >2 decimals, 0, etc.).
function canonicalSimplePrice(text: string): string | null {
  const match = SIMPLE_PRICE.exec(text);
  if (!match) return null;
  const whole = match[1]!.replace(/^0+/, "") || "0";
  if (whole.length > 8) return null;
  const frac = (match[2] ?? "").padEnd(2, "0");
  if (whole === "0" && frac === "00") return null;
  return `${whole}.${frac}`;
}

interface CanonicalSummary {
  digest: string | null;
  listedAgain: number | null;
}

// Computes the exact PostgreSQL lines_digest (and earliest duplicate index) in JS for
// canonical deliveries, streaming SHA-256 without allocating a multi-megabyte JSON string.
function computeCanonicalSummary(
  lines: readonly ShopStockLine[],
  canonicalPrices: readonly (string | null)[],
): CanonicalSummary {
  const n = lines.length;
  if (n === 0) return { digest: EMPTY_LINES_DIGEST, listedAgain: null };

  const entries = new Array<{ key: string; uuid: string; place: number }>(n);
  for (let i = 0; i < n; i++) {
    const line = lines[i]!;
    const uuid = line.scryfallId.toLowerCase();
    entries[i] = {
      key: `${uuid}\0${line.finish}\0${line.condition}\0${line.lang}`,
      uuid,
      place: i,
    };
  }
  entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.place - b.place));

  let listedAgain = Infinity;
  for (let i = 1; i < n; i++) {
    if (entries[i]!.key === entries[i - 1]!.key) {
      const dupPlace = entries[i]!.place;
      if (dupPlace < listedAgain) listedAgain = dupPlace;
    }
  }
  if (listedAgain < Infinity) return { digest: null, listedAgain };

  const hash = createHash("sha256");
  let chunk = "[";
  for (let i = 0; i < n; i++) {
    const { uuid, place } = entries[i]!;
    const line = lines[place]!;
    const qty = "quantity" in line ? line.quantity : null;
    const inStock = "quantity" in line ? line.quantity > 0 : line.inStock;
    const price = canonicalPrices[place] ?? "null";
    if (i > 0) chunk += ", ";
    chunk += `["${uuid}", "${line.finish}", "${line.condition}", "${line.lang}", ${qty}, ${inStock}, ${price}]`;
    if (chunk.length >= DIGEST_CHUNK_BYTES) {
      hash.update(chunk, "utf8");
      chunk = "";
    }
  }
  chunk += "]";
  hash.update(chunk, "utf8");
  return { digest: hash.digest("hex"), listedAgain: null };
}

function* stockStagingRows(lines: readonly ShopStockLine[]): Generator<StagingRow> {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const quantity = "quantity" in line ? line.quantity : null;
    const inStock = "quantity" in line ? line.quantity > 0 : line.inStock;
    yield [
      i + 1,
      line.scryfallId,
      line.finish,
      line.condition,
      line.lang,
      quantity,
      inStock,
      line.shopPrice,
    ];
  }
}

async function stageStockLines(
  tx: Db,
  lines: readonly ShopStockLine[],
  stage?: Stager,
): Promise<void> {
  await createStaging(tx, { lines: STOCK_LINE_STAGING });
  if (lines.length === 0) return;

  if (stage && lines.length >= STOCK_STAGE_COPY_MIN) {
    await stage(STOCK_LINE_STAGING, stockStagingRows(lines));
  } else {
    for (let start = 0; start < lines.length; start += STOCK_STAGE_JSON_BATCH) {
      const end = Math.min(start + STOCK_STAGE_JSON_BATCH, lines.length);
      const batch = new Array(end - start);
      for (let i = start; i < end; i++) {
        const line = lines[i]!;
        const quantity = "quantity" in line ? line.quantity : null;
        batch[i - start] = {
          place: i + 1,
          scryfall_id: line.scryfallId,
          finish: line.finish,
          condition: line.condition,
          lang: line.lang,
          quantity,
          in_stock: "quantity" in line ? line.quantity > 0 : line.inStock,
          shop_price: line.shopPrice,
        };
      }
      const json = JSON.stringify(batch);
      await tx.execute(
        sql`INSERT INTO stock_line_staging
            (place, scryfall_id, finish, condition, lang, quantity, in_stock, shop_price)
          SELECT place, scryfall_id, finish, condition, lang, quantity, in_stock,
            shop_price::${SHOP_PRICE_SQL_TYPE}
          FROM jsonb_to_recordset(${json}::text::jsonb) AS (
            place integer, scryfall_id uuid, finish text, condition text, lang text,
            quantity integer, in_stock boolean, shop_price numeric
          )`,
      );
    }
  }

  if (lines.length >= STOCK_STAGE_COPY_MIN) {
    await tx.execute(sql`ANALYZE stock_line_staging`);
  }
}

export async function writeShopStock(
  db: Db,
  stock: ShopStock,
  options?: { stage?: Stager },
): Promise<StockWrite> {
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

  // Fast-path canonical UUIDs and simple decimal prices in JS; only send non-canonical or
  // suspect inputs to Postgres so valid 100k-line deliveries avoid a 6 MB JSON validation RTT.
  const suspects: { place: number; printing: string | null; price: string | null }[] = [];
  let canonicalPrices: (string | null)[] | null = new Array<string | null>(stock.lines.length);
  for (let i = 0; i < stock.lines.length; i++) {
    const line = stock.lines[i]!;
    let suspectPrinting: string | null = null;
    if (typeof line.scryfallId === "string" && isStorableText(line.scryfallId)) {
      if (!CANONICAL_UUID.test(line.scryfallId)) suspectPrinting = line.scryfallId;
    }
    let suspectPrice: string | null = null;
    if (line.shopPrice === null) {
      if (canonicalPrices) canonicalPrices[i] = null;
    } else if (typeof line.shopPrice === "string" && isStorableText(line.shopPrice)) {
      const formatted = canonicalSimplePrice(line.shopPrice);
      if (formatted !== null) {
        if (canonicalPrices) canonicalPrices[i] = formatted;
      } else {
        suspectPrice = line.shopPrice;
      }
    }
    if (suspectPrinting !== null || suspectPrice !== null) {
      canonicalPrices = null;
      suspects.push({ place: i, printing: suspectPrinting, price: suspectPrice });
    }
  }

  const refused =
    suspects.length > 0 ? await firstRefusedInputs(db, suspects) : { price: null, printing: null };
  for (let index = 0; index < stock.lines.length; index++) {
    const line = stock.lines[index]!;
    const problem = lineProblem(line, index === refused.price);
    if (problem) throw refuse(line, problem);
  }
  if (refused.printing !== null) {
    throw refuse(stock.lines[refused.printing]!, "a stock line's printing must be a UUID");
  }

  const canonical = canonicalPrices ? computeCanonicalSummary(stock.lines, canonicalPrices) : null;
  const arrival = sql`${stock.arrivedAt.toISOString()}::timestamptz`;
  const source = sql`${stock.source}::text`;
  return db.transaction(async (tx) => {
    const [found] = await rows<{ id: number }>(
      tx,
      sql`SELECT ${shop.id} AS id FROM ${shop} WHERE ${shop.slug} = ${stock.shop} FOR NO KEY UPDATE`,
    );
    if (!found) throw new Error(`no shop with the slug ${stock.shop}`);

    const [arrivalRow] = await rows<{
      arrival: "first" | "later" | "same" | "earlier";
      latest_arrived_at: string | null;
      lines_digest: string | null;
      has_dropped: boolean;
    }>(
      tx,
      sql`SELECT CASE WHEN latest.arrived_at IS NULL THEN 'first'
            WHEN ${arrival} > latest.arrived_at THEN 'later'
            WHEN ${arrival} = latest.arrived_at THEN 'same'
            ELSE 'earlier' END AS arrival,
          to_char(latest.arrived_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            AS latest_arrived_at,
          latest.lines_digest,
          EXISTS (SELECT 1 FROM ${droppedStockLine} WHERE ${droppedStockLine.shopId} = ${found.id})
            AS has_dropped
        FROM (SELECT 1) AS _
        LEFT JOIN ${stockArrival} AS latest
          ON latest.shop_id = ${found.id} AND latest.source = ${source}`,
    );
    const latest = arrivalRow!;

    // Short-circuit identical replays at the same arrival time before staging anything.
    // A matching SHA-256 digest guarantees every line's printing was already verified when
    // that arrival was stored, and canonical.listedAgain === null guarantees no duplicates.
    if (
      latest.arrival === "same" &&
      canonical !== null &&
      canonical.listedAgain === null &&
      canonical.digest === latest.lines_digest
    ) {
      return { kind: "unchanged" };
    }

    await stageStockLines(tx, stock.lines, options?.stage);

    let digest: string;
    let listedAgain: number;
    let notStored: number;
    let notShownIds: string[] = [];
    if (canonical !== null) {
      listedAgain = canonical.listedAgain ?? Infinity;
      if (stock.lines.length === 0) {
        notStored = Infinity;
      } else {
        const [missing] = await rows<{
          not_stored: number | null;
          not_shown_ids: string[] | null;
        }>(
          tx,
          sql`SELECT min(l.place) FILTER (WHERE ${cardPrinting.scryfallId} IS NULL)::int - 1 AS not_stored,
              array_agg(DISTINCT l.scryfall_id::text)
                FILTER (WHERE ${cardPrinting.scryfallId} IS NOT NULL AND NOT (${isShown})) AS not_shown_ids
            FROM stock_line_staging l
            LEFT JOIN ${cardPrinting} ON ${cardPrinting.scryfallId} = l.scryfall_id`,
        );
        notStored = missing?.not_stored ?? Infinity;
        notShownIds = missing?.not_shown_ids ?? [];
      }
      digest = canonical.digest ?? "";
    } else {
      const [checked] = await rows<{
        digest: string;
        listed_again: number | null;
        not_stored: number | null;
        not_shown_ids: string[] | null;
      }>(
        tx,
        sql`SELECT ${stockLinesDigest} AS digest,
            (SELECT min(again.place)::int - 1 FROM (
              SELECT place, row_number() OVER (
                PARTITION BY scryfall_id, finish, condition, lang ORDER BY place) AS nth
              FROM stock_line_staging) AS again
            WHERE again.nth > 1) AS listed_again,
            (SELECT min(l.place)::int - 1 FROM stock_line_staging l
              LEFT JOIN ${cardPrinting} ON ${cardPrinting.scryfallId} = l.scryfall_id
              WHERE ${cardPrinting.scryfallId} IS NULL) AS not_stored,
            (SELECT array_agg(DISTINCT l.scryfall_id::text) FROM stock_line_staging l
              JOIN ${cardPrinting} ON ${cardPrinting.scryfallId} = l.scryfall_id
              WHERE NOT (${isShown})) AS not_shown_ids
          FROM stock_line_staging AS line`,
      );
      digest = checked!.digest;
      listedAgain = checked!.listed_again ?? Infinity;
      notStored = checked!.not_stored ?? Infinity;
      notShownIds = checked!.not_shown_ids ?? [];
    }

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
      if (digest === latest.lines_digest) return { kind: "unchanged" };
      throw new Error(
        `${stock.shop}'s stock from ${stock.source} that arrived at ` +
          `${stock.arrivedAt.toISOString()} was written before with other lines`,
      );
    }

    const takesHeld = takesOver(arrival, source, sql`h.updated_at`, sql`h.source`);
    const takesDropped = takesOver(arrival, source, sql`d.listed_at`, sql`d.source`);
    const largeBatch = stock.lines.length >= STOCK_STAGE_COPY_MIN;
    const heldCte = largeBatch
      ? sql`held AS MATERIALIZED (
          SELECT scryfall_id, finish, condition, lang, updated_at, source
          FROM ${stockLine} WHERE ${stockLine.shopId} = ${found.id}
        ), `
      : sql``;
    const heldJoin = largeBatch
      ? sql`LEFT JOIN held h
          ON h.scryfall_id = l.scryfall_id AND h.finish = l.finish
          AND h.condition = l.condition AND h.lang = l.lang`
      : sql`LEFT JOIN ${stockLine} h
          ON h.shop_id = ${found.id} AND h.scryfall_id = l.scryfall_id
          AND h.finish = l.finish AND h.condition = l.condition AND h.lang = l.lang`;
    const droppedCte =
      latest.has_dropped && largeBatch
        ? sql`dropped_prev AS MATERIALIZED (
            SELECT scryfall_id, finish, condition, lang, listed_at, source
            FROM ${droppedStockLine} WHERE ${droppedStockLine.shopId} = ${found.id}
          ), `
        : sql``;
    const droppedJoin = !latest.has_dropped
      ? sql``
      : largeBatch
        ? sql`LEFT JOIN dropped_prev d
            ON d.scryfall_id = l.scryfall_id AND d.finish = l.finish
            AND d.condition = l.condition AND d.lang = l.lang`
        : sql`LEFT JOIN ${droppedStockLine} d
            ON d.shop_id = ${found.id} AND d.scryfall_id = l.scryfall_id
            AND d.finish = l.finish AND d.condition = l.condition AND d.lang = l.lang`;
    const droppedFilter = latest.has_dropped
      ? sql` AND (d.scryfall_id IS NULL OR ${takesDropped})`
      : sql``;
    const winningSelect = sql`
      SELECT l.scryfall_id, l.finish, l.condition, l.lang, l.quantity, l.in_stock, l.shop_price
      FROM stock_line_staging l
      ${heldJoin}
      ${droppedJoin}
      WHERE (h.scryfall_id IS NULL OR ${takesHeld})${droppedFilter}`;

    if (latest.arrival === "earlier") {
      const winning = sql`${heldCte}${droppedCte}winning AS MATERIALIZED (${winningSelect})`;
      await tx.execute(
        sql`WITH ${winning}, ended AS (
            DELETE FROM ${stockLine} s USING winning w
            WHERE s.shop_id = ${found.id} AND s.scryfall_id = w.scryfall_id
              AND s.finish = w.finish AND s.condition = w.condition AND s.lang = w.lang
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
    // For a new source Postgres can expect one stored row and scan stock_line_staging for
    // each one under NOT EXISTS. NOT IN lets it hash the staged keys once; all four columns
    // are NOT NULL on both sides.
    await tx.execute(
      sql`WITH dropped AS (
          DELETE FROM ${stockLine} s
          WHERE s.shop_id = ${found.id} AND s.source = ${source}
            AND (s.scryfall_id, s.finish, s.condition, s.lang)
              NOT IN (SELECT scryfall_id, finish, condition, lang FROM stock_line_staging)
          RETURNING shop_id, scryfall_id, finish, condition, lang, source, updated_at
        )
        INSERT INTO ${droppedStockLine}
          (shop_id, scryfall_id, finish, condition, lang, source, listed_at)
        SELECT * FROM dropped`,
    );
    // Only materialize `winning` when `relisted` also reads it; otherwise stream directly
    // into INSERT ... ON CONFLICT without spilling winning rows to disk.
    const winning = latest.has_dropped
      ? sql`${heldCte}${droppedCte}winning AS MATERIALIZED (${winningSelect})`
      : sql`${heldCte}winning AS (${winningSelect})`;
    const relisted = latest.has_dropped
      ? sql`, relisted AS (
          DELETE FROM ${droppedStockLine} d USING winning w
          WHERE d.shop_id = ${found.id} AND d.scryfall_id = w.scryfall_id
            AND d.finish = w.finish AND d.condition = w.condition AND d.lang = w.lang
        )`
      : sql``;
    const notShownArray = notShownIds.length > 0 ? `{${notShownIds.join(",")}}` : null;
    const summarySelect =
      notShownArray === null
        ? sql`SELECT count(*)::int AS lines, 0::int AS "notShown" FROM written`
        : sql`SELECT count(*)::int AS lines,
            count(*) FILTER (WHERE scryfall_id = ANY(${notShownArray}::text::uuid[]))::int AS "notShown"
          FROM written`;
    const [written] = await rows<{ lines: number; notShown: number }>(
      tx,
      sql`WITH ${winning}, written AS (
          INSERT INTO ${stockLine} (shop_id, scryfall_id, card_key, finish, condition, lang,
            quantity, in_stock, shop_price, source, updated_at)
          SELECT ${found.id}, w.scryfall_id, ${cardKey}, w.finish, w.condition, w.lang,
            w.quantity, w.in_stock, w.shop_price, ${source}, ${arrival}
          FROM winning w
          JOIN ${cardPrinting} ON ${cardPrinting.scryfallId} = w.scryfall_id
          ON CONFLICT (shop_id, scryfall_id, finish, condition, lang) DO UPDATE SET
            card_key = excluded.card_key, quantity = excluded.quantity, in_stock = excluded.in_stock,
            shop_price = excluded.shop_price, source = excluded.source,
            updated_at = excluded.updated_at
          RETURNING scryfall_id
        )${relisted}
        ${summarySelect}`,
    );
    await tx.execute(
      sql`INSERT INTO ${stockArrival} (shop_id, source, arrived_at, lines_digest)
        VALUES (${found.id}, ${source}, ${arrival}, ${digest})
        ON CONFLICT (shop_id, source) DO UPDATE SET
          arrived_at = excluded.arrived_at, lines_digest = excluded.lines_digest`,
    );
    return { kind: "written", ...written! };
  });
}

const storedShopPrice = sql.raw(`line.shop_price::${stockLine.shopPrice.getSQLType()}`);
const stockLinesDigest = sql`encode(sha256(convert_to(coalesce(jsonb_agg(
    jsonb_build_array(line.scryfall_id, line.finish, line.condition, line.lang,
      line.quantity, line.in_stock, ${storedShopPrice})
    ORDER BY line.scryfall_id, line.finish COLLATE "C", line.condition COLLATE "C",
      line.lang COLLATE "C"
  )::text, '[]'), 'UTF8')), 'hex')`;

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
  if (!FINISH_SET.has(finish))
    return `a stock line's finish must be ${anyOf(finishes)}, not ${finish}`;
  if (!CONDITION_SET.has(condition)) {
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
  if (typeof text === "string" && isStorableText(text)) return undefined;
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
  suspects: readonly { place: number; printing: string | null; price: string | null }[],
): Promise<{ price: number | null; printing: number | null }> {
  const inputs = JSON.stringify(suspects);
  const columnType = stockLine.shopPrice.getSQLType();
  const asColumnType = sql.raw(columnType);
  const taken = takesShopPrice(sql`price::${asColumnType}`);
  const [refused] = await rows<{ price: number | null; printing: number | null }>(
    db,
    sql`SELECT min(place) FILTER (WHERE price IS NOT NULL
          AND NOT CASE WHEN pg_input_is_valid(price, ${columnType}) THEN ${taken} ELSE false END)::int
        AS price,
      min(place) FILTER (WHERE NOT pg_input_is_valid(printing, 'uuid'))::int AS printing
      FROM jsonb_to_recordset(${inputs}::text::jsonb) AS line (place integer, printing text, price text)`,
  );
  return refused!;
}

// The source dev-stock writes. No shop's inventory route has this name.
export const MADE_UP_SOURCE = "made-up";
const MADE_UP_LITERAL = sql.raw(`'${MADE_UP_SOURCE}'`);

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

// The same lines when every listed shop is counted, as without an area. Every
// stock_line.shop_id references shop(id), so leaving out the unlisted shops keeps shop_id
// off stock_line_pkey: selective searches probe stock_line_in_stock_scryfall_shop_idx once
// per printing instead of descending stock_line_pkey once per shop.
function inStockAtAnyListedShop(): SQL {
  const unlisted = sql`SELECT ${shop.id} FROM ${shop} WHERE NOT ${shop.listed}`;
  // `+ 0` keeps Postgres from applying shop_id's MCV selectivity (which assumes 10 array
  // elements and clamps the negation to 1 row when few shops exist), keeping the estimate
  // near 95% of stock_line while staying off stock_line_pkey.
  return sql`${stockLine.inStock} AND NOT ((${stockLine.shopId} + 0) = ANY (ARRAY(${unlisted})))
      AND EXISTS (SELECT FROM ${shop} WHERE ${shop.listed})`;
}

export function stockSummaryOfShown({
  area,
  forMatching = false,
}: { area?: Area; forMatching?: boolean } = {}): SQL {
  // Without an area, inStockAtAnyListedShop already keeps shop_id off stock_line_pkey.
  // With an area and an already-narrowed `matching` CTE (!pair), masking `shop_id` with
  // `shop_id + 0` prevents Postgres from probing `stock_line_pkey` per (shop, printing)
  // pair at high shop counts while keeping `ANY(ARRAY(...))` as a single-run InitPlan
  // (unlike a hashed `IN` SubPlan whose PostGIS area startup cost is charged per loop).
  let available: SQL;
  if (!area) {
    available = inStockAtAnyListedShop();
  } else if (forMatching) {
    const counted = sql`SELECT counted.id FROM ${countedShops({ area })} AS counted`;
    available = sql`${stockLine.inStock}
        AND (${stockLine.shopId} + 0) = ANY(ARRAY(${counted}))
        AND EXISTS (${counted})`;
  } else {
    available = inStockAt(countedShops({ area }));
  }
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
      SELECT * FROM ${shops} AS counted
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
    ) AS line ORDER BY ${cardStockOrder}`;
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

// How many counted shops have each printing in stock, in one index scan over the printings.
export function printingShopCounts(printings: SQL, shops: SQL): SQL {
  return sql`SELECT ${stockLine.scryfallId} AS scryfall_id,
      count(DISTINCT ${stockLine.shopId})::int AS shop_count
    FROM ${stockLine}
    WHERE ${stockLine.scryfallId} = ANY (ARRAY(${printings})) AND ${inStockAt(shops)}
    GROUP BY ${stockLine.scryfallId}`;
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
    WHERE ${stockArrival.source} = ${MADE_UP_LITERAL} AND EXISTS (
      SELECT FROM ${stockLine}
      WHERE ${stockLine.shopId} = ${stockArrival.shopId}
        AND ${stockLine.source} = ${MADE_UP_LITERAL}))`,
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

export const stockArrivalsFingerprint: SQL = sql`(
  SELECT count(*)::text || ':' || coalesce(bit_xor(hashtextextended(ctid::text || ':' || xmin::text, 0)), 0)::text
  FROM ${stockArrival}
)`;

export const listingsStatsSql: SQL = sql`concat_ws(':',
  (SELECT relfilenode FROM pg_class WHERE oid = 'public.stock_line'::regclass),
  pg_stat_get_tuples_inserted('public.stock_line'::regclass),
  pg_stat_get_tuples_updated('public.stock_line'::regclass),
  pg_stat_get_tuples_deleted('public.stock_line'::regclass)
)`;
