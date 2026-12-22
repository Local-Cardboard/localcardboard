import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { CURRENCY, PROVIDER, type MtgjsonTally, type SkippedPrice } from "@/lib/mtgjson/csv";
import { fileName, type OddRecordList } from "@/lib/odd-records";
import type { BrakeShare } from "@/lib/safety-brake";
import { count, countChanged, rows, type Db } from "./query";
import type { Finish } from "./schema";
import type { StagingTable } from "./staging";

export const MTGJSON_SOURCE = "mtgjson";

export const PRICE_STAGING = {
  identifiers: {
    name: "mtgjson_identifier_staging",
    columns: { uuid: "uuid", scryfall_id: "uuid" },
  },
  prices: {
    name: "mtgjson_price_staging",
    columns: { line: "integer", uuid: "uuid", finish: "text", price: "numeric(10,2)" },
  },
} as const satisfies Record<string, StagingTable>;

type ReadingCounts = ReturnType<MtgjsonTally["summary"]> & {
  mtgjsonVersion: string;
};

export type PriceCounts = ReadingCounts & {
  brakeOverridden?: BrakeShare[];
  notInCatalogue: number;
  finishNotOnPrinting: number;
  added: number;
  changed: number;
  redated: number;
  keptFromBefore: number;
};

export interface ApplyPricesOptions {
  date: string;
  fileUri: string;
  reading: ReadingCounts;
  odd: OddRecordList;
  skippedPrices: readonly SkippedPrice[];
}

export async function applyPrices(tx: Db, options: ApplyPricesOptions): Promise<PriceCounts> {
  const date = sql`${options.date}::date`;
  const stagedPrices = sql.identifier(PRICE_STAGING.prices.name);
  const stagedIds = sql.identifier(PRICE_STAGING.identifiers.name);
  const withheld = await withholdAmbiguous(tx, options);
  // One row per printing and finish. A multi-face printing has one MTGJSON ID
  // per face, each with the same TCGplayer price, so faces are grouped together.
  // `?` asks whether the printing's finishes, Scryfall's JSON list, include it.
  // Each matched staging row contributes once to price_rows. The staging tables
  // belong to this run, so their total stays fixed if the catalogue changes.
  await tx.execute(sql`
    CREATE TEMPORARY TABLE mtgjson_price_grouped ON COMMIT DROP AS
    SELECT c.scryfall_id, p.finish, c.finishes ? p.finish AS on_printing,
           min(p.price) AS price, count(DISTINCT p.price) AS variants,
           string_agg(DISTINCT p.price::text, ', ' ORDER BY p.price::text) AS prices,
           min(p.line) AS line, count(*) AS price_rows
    FROM ${stagedPrices} p
    JOIN ${stagedIds} i ON i.uuid = p.uuid
    JOIN card_printing c ON c.scryfall_id = i.scryfall_id
    GROUP BY c.scryfall_id, p.finish`);

  const notInCatalogue = await count(
    tx,
    sql`SELECT (SELECT count(*) FROM ${stagedPrices})
              - coalesce(sum(price_rows), 0) AS n FROM mtgjson_price_grouped`,
  );
  const finishNotOnPrinting = await count(
    tx,
    sql`SELECT count(*) AS n FROM mtgjson_price_grouped WHERE NOT on_printing`,
  );

  const conflicts = await rows<{
    scryfall_id: string;
    finish: Finish;
    prices: string;
    line: number;
  }>(
    tx,
    sql`SELECT scryfall_id, finish, prices, line FROM mtgjson_price_grouped
        WHERE on_printing AND variants > 1 ORDER BY line`,
  );
  for (const conflict of conflicts) {
    options.odd.add({
      file: fileName(options.fileUri),
      line: Number(conflict.line),
      problem: `different ${conflict.finish} prices for one printing (${conflict.scryfall_id}): ${conflict.prices}`,
    });
  }

  const match = sql`t.scryfall_id = g.scryfall_id AND t.provider = ${PROVIDER} AND t.finish = g.finish
                    AND g.on_printing AND g.variants = 1`;
  const changed = await countChanged(
    tx,
    sql`UPDATE card_price t SET price = g.price, price_date = ${date}, updated_at = now()
        FROM mtgjson_price_grouped g
        WHERE ${match} AND t.price <> g.price AND t.price_date <= ${date} RETURNING 1`,
  );
  const redated = await countChanged(
    tx,
    sql`UPDATE card_price t SET price_date = ${date}
        FROM mtgjson_price_grouped g
        WHERE ${match} AND t.price = g.price AND t.price_date < ${date} RETURNING 1`,
  );
  const added = await countChanged(
    tx,
    sql`INSERT INTO card_price (scryfall_id, provider, finish, price, currency, price_date)
        SELECT g.scryfall_id, ${PROVIDER}, g.finish, g.price, ${CURRENCY}, ${date}
        FROM mtgjson_price_grouped g
        WHERE g.on_printing AND g.variants = 1
          AND NOT EXISTS (SELECT 1 FROM card_price t WHERE ${match})
        RETURNING 1`,
  );
  const skipped = [...options.skippedPrices, ...withheld].map(
    ({ uuid, finish }) => sql`(${uuid}::uuid, ${finish}::text)`,
  );
  const skippedList = sql.join(skipped, sql`, `);
  const notSkipped =
    skipped.length === 0
      ? sql``
      : sql`AND NOT EXISTS (
          SELECT 1 FROM ${stagedIds} i
          WHERE i.scryfall_id = t.scryfall_id
            AND (i.uuid, t.finish) IN (${skippedList}))`;
  const keptFromBefore = await count(
    tx,
    sql`SELECT count(*) AS n FROM card_price t
        WHERE t.provider = ${PROVIDER} AND NOT EXISTS (
          SELECT 1 FROM mtgjson_price_grouped g
          WHERE g.scryfall_id = t.scryfall_id AND g.finish = t.finish)
        ${notSkipped}`,
  );

  return {
    ...options.reading,
    oddRecords: options.odd.records,
    notInCatalogue,
    finishNotOnPrinting,
    added,
    changed,
    redated,
    keptFromBefore,
  };
}

async function withholdAmbiguous(tx: Db, options: ApplyPricesOptions): Promise<SkippedPrice[]> {
  const stagedPrices = sql.identifier(PRICE_STAGING.prices.name);
  const stagedIds = sql.identifier(PRICE_STAGING.identifiers.name);
  const withheld = await rows<SkippedPrice & { line: number; printings: string }>(
    tx,
    sql`WITH listed_twice AS (
          SELECT uuid FROM ${stagedIds} GROUP BY uuid HAVING count(*) > 1
        ), listings AS (
          DELETE FROM ${stagedIds} i USING listed_twice t WHERE i.uuid = t.uuid
          RETURNING i.uuid, i.scryfall_id
        ), each_once AS (
          INSERT INTO ${stagedIds} (uuid, scryfall_id)
          SELECT DISTINCT uuid, scryfall_id FROM listings
        ), ambiguous AS (
          SELECT uuid,
                 string_agg(DISTINCT scryfall_id::text, ', ' ORDER BY scryfall_id::text)
                   AS printings
          FROM listings GROUP BY uuid HAVING count(DISTINCT scryfall_id) > 1
        ), withheld AS (
          DELETE FROM ${stagedPrices} p USING ambiguous a WHERE p.uuid = a.uuid
          RETURNING p.line, p.uuid, p.finish, a.printings
        )
        SELECT line, uuid, finish, printings FROM withheld ORDER BY line`,
  );
  for (const { line, uuid, printings } of withheld) {
    options.odd.add({
      file: fileName(options.fileUri),
      line: Number(line),
      problem: `different printings for one MTGJSON ID (${uuid}): ${printings}`,
    });
  }
  return withheld;
}

// MTGJSON dates its builds by day; import_run stores that as midnight UTC.
export function mtgjsonDate(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

// Whether a card_price row's finish is one the printing still comes in. A removed finish
// keeps its row, so its last price returns with it, but no price a player sees, filters
// or sorts by may read it (LCB-360).
const FINISH_LISTED = sql`EXISTS (SELECT FROM card_printing AS priced_printing
    WHERE priced_printing.scryfall_id = card_price.scryfall_id
      AND priced_printing.finishes ? card_price.finish)`;

export function marketPricesForSearch(printings: SQL): SQL {
  return sql`card_price AS NOT MATERIALIZED (
    SELECT * FROM card_price WHERE scryfall_id = ANY(ARRAY(${printings}))
  )`;
}

export function marketPrice(scryfallId: SQLWrapper, finish: SQLWrapper): SQL {
  return sql`(SELECT price FROM card_price
    WHERE scryfall_id = ${scryfallId} AND provider = ${PROVIDER} AND finish = ${finish}
      AND ${FINISH_LISTED})`;
}

// The order Scryfall's `usd` reads a printing's prices in: the nonfoil price, else the
// foil, else the etched (research note §2, "Prices").
const PRINTING_PRICE_ORDER: readonly Finish[] = ["nonfoil", "foil", "etched"];

export function printingMarketPrice(scryfallId: SQLWrapper): SQL {
  const inOrder = PRINTING_PRICE_ORDER.map((finish) => marketPrice(scryfallId, sql`${finish}`));
  const prices = sql.join(inOrder, sql`, `);
  return sql`COALESCE(${prices})`;
}

// Whether a market price meets a test, for a search word that asks it of every printing
// and every copy (`usd`): `test` is the comparison, given the price. Each is one IN over
// the prices that meet it, which Postgres reads and hashes once, not one index lookup for
// each printing and each copy. Never
// null, and false where there is no price, as coalesce(test(the price), false) is. IS
// TRUE keeps each a test, as search/copies.ts's shownShops does: as a plain condition Postgres
// may run it as a join, one index lookup for each copy again.

export function marketPriceMeets(
  scryfallId: SQLWrapper,
  finish: SQLWrapper,
  test: (price: SQL) => SQL,
): SQL {
  const meets = test(sql`price`);
  return sql`((${scryfallId}, ${finish}) IN (SELECT scryfall_id, finish FROM card_price
    WHERE provider = ${PROVIDER} AND ${meets} AND ${FINISH_LISTED})) IS TRUE`;
}

export function printingMarketPriceMeets(scryfallId: SQLWrapper, test: (price: SQL) => SQL): SQL {
  const onePrice = marketPricesByFinish(PRINTING_PRICE_ORDER);
  const meets = test(sql`one_price.price`);
  return sql`(${scryfallId} IN (SELECT one_price.scryfall_id FROM ${onePrice} AS one_price
    WHERE ${meets})) IS TRUE`;
}

// Each printing's one market price, as printingMarketPrice reads it, for the printings
// `among` lists, joined to the printing `scryfallId` as joinedMarketPrice. Postgres reads
// every price once for a long list and looks each printing up for a short one, far less
// than printingMarketPrice on each printing reads.
export function joinPrintingMarketPrices(scryfallId: SQL, among: SQL): SQL {
  const prices = marketPricesByFinish(PRINTING_PRICE_ORDER, among);
  return sql`LEFT JOIN ${prices} AS market ON market.scryfall_id = ${scryfallId}`;
}

export const joinedMarketPrice: SQL = sql`market.price`;

export function marketPricesByFinish(finishes: readonly Finish[], among?: SQL): SQL {
  const finishList = sql.join(
    finishes.map((finish) => sql`${finish}`),
    sql`, `,
  );
  const inOrder = finishes.map((finish) => sql`min(price) FILTER (WHERE finish = ${finish})`);
  const prices = sql.join(inOrder, sql`, `);
  const listed = among ? sql` AND scryfall_id IN (${among})` : sql``;
  return sql`(
    SELECT scryfall_id, COALESCE(${prices}) AS price
    FROM card_price
    WHERE provider = ${PROVIDER} AND finish IN (${finishList})${listed}
      AND ${FINISH_LISTED}
    GROUP BY scryfall_id
  )`;
}

export interface PrintingMarketPrice {
  price: string;
  priceDate: string;
}

export type PrintingMarketPrices = Partial<Record<Finish, PrintingMarketPrice>>;

export function currentMarketPrices(printingId: SQLWrapper, finishes: SQLWrapper): SQL {
  return sql`(
    SELECT COALESCE(json_object_agg(finish, json_build_object(
      'price', price::text, 'priceDate', price_date
    )), '{}'::json)
    FROM card_price
    WHERE scryfall_id = ${printingId} AND provider = ${PROVIDER} AND ${finishes} ? finish
  )`;
}

interface PriceRow {
  scryfall_id: string;
  finish: Finish;
  price: string;
  price_date: string;
}

export async function printingMarketPrices(
  db: Db,
  scryfallIds: readonly string[],
): Promise<Map<string, PrintingMarketPrices>> {
  const byPrinting = new Map<string, PrintingMarketPrices>();
  if (scryfallIds.length === 0) return byPrinting;
  const idList = sql.join(
    scryfallIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const found = await rows<PriceRow>(
    db,
    sql`
      SELECT scryfall_id::text, finish, price::text, price_date::text
      FROM card_price
      WHERE provider = ${PROVIDER} AND scryfall_id IN (${idList}) AND ${FINISH_LISTED}
    `,
  );
  for (const row of found) {
    const prices = byPrinting.get(row.scryfall_id) ?? {};
    prices[row.finish] = { price: row.price, priceDate: row.price_date };
    byPrinting.set(row.scryfall_id, prices);
  }
  return byPrinting;
}
