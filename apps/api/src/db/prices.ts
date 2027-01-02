import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { CURRENCY, PROVIDER, type MtgjsonTally, type SkippedPrice } from "@/lib/mtgjson/csv";
import { fileName, type OddRecordList } from "@/lib/odd-records";
import type { BrakeShare } from "@/lib/safety-brake";
import { count, countChanged, rows, type Db } from "./query";
import { cardPrinting, type Finish } from "./schema";
import { markSearchFactsFresh, readSearchFactsFreshness, refreshCheapestUsd } from "./search-facts";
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
  // The ID of the newest card import to add a printing or a finish that the load saw.
  cardRun: number;
  // Set when an earlier load read a build of the same date.
  readAgain?: true;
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

export async function applyPrices(
  tx: Db,
  options: ApplyPricesOptions,
): Promise<Omit<PriceCounts, "cardRun" | "readAgain">> {
  await tx.execute(sql`SET LOCAL work_mem = '64MB'`);
  const beforeFresh = await readSearchFactsFreshness(tx, { lock: true });
  const date = sql`${options.date}::date`;
  const stagedPrices = sql.identifier(PRICE_STAGING.prices.name);
  const stagedIds = sql.identifier(PRICE_STAGING.identifiers.name);
  const withheld = await withholdAmbiguous(tx, options);
  await tx.execute(sql`ANALYZE ${stagedIds}`);
  await tx.execute(sql`ANALYZE ${stagedPrices}`);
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
  await tx.execute(sql`ANALYZE mtgjson_price_grouped`);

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
  const [updated] = await rows<{ changed: number; redated: number }>(
    tx,
    sql`WITH updated AS (
          UPDATE card_price t
          SET price = g.price,
              price_date = ${date},
              updated_at = CASE WHEN t.price <> g.price THEN now() ELSE t.updated_at END
          FROM mtgjson_price_grouped g
          WHERE ${match}
            AND ((t.price <> g.price AND t.price_date <= ${date})
                 OR (t.price = g.price AND t.price_date < ${date}))
          RETURNING old.price <> new.price AS price_changed
        )
        SELECT count(*) FILTER (WHERE price_changed)::int AS changed,
               count(*) FILTER (WHERE NOT price_changed)::int AS redated
        FROM updated`,
  );
  const { changed, redated } = updated!;
  const added = await countChanged(
    tx,
    sql`INSERT INTO card_price (scryfall_id, provider, finish, price, currency, price_date)
        SELECT g.scryfall_id, ${PROVIDER}, g.finish, g.price, ${CURRENCY}, ${date}
        FROM mtgjson_price_grouped g
        WHERE g.on_printing AND g.variants = 1
          AND NOT EXISTS (SELECT 1 FROM card_price t WHERE ${match})
        RETURNING 1`,
  );
  const allSkipped = [...options.skippedPrices, ...withheld];
  let keptFromBefore: number;
  if (allSkipped.length === 0) {
    keptFromBefore = await count(
      tx,
      sql`SELECT count(*) AS n FROM card_price t
          WHERE t.provider = ${PROVIDER} AND NOT EXISTS (
            SELECT 1 FROM mtgjson_price_grouped g
            WHERE g.scryfall_id = t.scryfall_id AND g.finish = t.finish)`,
    );
  } else {
    const uuidList = allSkipped.map(({ uuid }) => uuid).join(",");
    const finishList = allSkipped.map(({ finish }) => finish).join(",");
    const skippedUuids = `{${uuidList}}`;
    const skippedFinishes = `{${finishList}}`;
    keptFromBefore = await count(
      tx,
      sql`WITH skipped_keys AS MATERIALIZED (
            SELECT DISTINCT i.scryfall_id, s.finish
            FROM unnest(${skippedUuids}::text::uuid[], ${skippedFinishes}::text::text[])
              AS s(uuid, finish)
            JOIN ${stagedIds} i ON i.uuid = s.uuid
          )
          SELECT count(*) AS n FROM card_price t
          WHERE t.provider = ${PROVIDER}
            AND NOT EXISTS (
              SELECT 1 FROM mtgjson_price_grouped g
              WHERE g.scryfall_id = t.scryfall_id AND g.finish = t.finish)
            AND NOT EXISTS (
              SELECT 1 FROM skipped_keys s
              WHERE s.scryfall_id = t.scryfall_id AND s.finish = t.finish)`,
    );
  }

  if (beforeFresh.cards) {
    if (added > 0 || changed > 0 || !beforeFresh.prices) {
      await refreshCheapestUsd(tx);
    } else {
      await markSearchFactsFresh(tx, ["prices"]);
    }
  }
  // When only price_date changed, search_publication.revision is not bumped; flush pgstat on
  // commit so card response caches see the updated price_date immediately.
  if (redated > 0 && added === 0 && changed === 0) {
    await tx.execute(sql`SELECT pg_stat_force_next_flush()`);
  }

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

// A printing already in scope, by its ID and the finishes Scryfall lists for it now.
interface PrintingFinishes {
  scryfallId: SQLWrapper;
  finishes: SQLWrapper;
}

// Whether a printing still comes in a finish. A removed finish keeps its card_price row, so
// its last price returns with it, but no price a player sees, filters or sorts by may read
// it (LCB-360). Read from the printing in scope: looking card_printing up again for each
// price slowed every price search.
function finishListed(printing: PrintingFinishes, finish: SQLWrapper): SQL {
  return sql`${printing.finishes} ? ${finish}`;
}

export function marketPricesForSearch(printings: SQL): SQL {
  return sql`card_price AS NOT MATERIALIZED (
    SELECT * FROM card_price WHERE scryfall_id = ANY(ARRAY(${printings}))
  )`;
}

export function marketPrice(printing: PrintingFinishes, finish: SQLWrapper): SQL {
  return sql`(CASE WHEN ${finishListed(printing, finish)} THEN (SELECT price FROM card_price
    WHERE scryfall_id = ${printing.scryfallId} AND provider = ${PROVIDER} AND finish = ${finish}) END)`;
}

// The order Scryfall's `usd` reads a printing's prices in: the nonfoil price, else the
// foil, else the etched (research note §2, "Prices").
const PRINTING_PRICE_ORDER = ["nonfoil", "foil", "etched"] as const;

export function printingMarketPrice(
  printing: PrintingFinishes,
  finishes: readonly Finish[] = PRINTING_PRICE_ORDER,
): SQL {
  const inOrder = finishes.map((finish) => marketPrice(printing, sql`${finish}`));
  return sql`COALESCE(${sql.join(inOrder, sql`, `)})`;
}

// Whether a market price meets a test, for a search word that asks it of every printing
// and every copy (`usd`): `test` is the comparison, given the price. Each reads the prices
// that meet it into a hashed list once, not one index lookup for each printing and each
// copy. Never null, and false where there is no price, as coalesce(test(the price), false)
// is.

const ALL_FINISHES = sql.raw(PRINTING_PRICE_ORDER.map((f) => `'${f}'`).join(", "));
const PROVIDER_LITERAL = sql.raw(`'${PROVIDER}'`);

// The price of one finish. IS TRUE keeps the IN a hashed check when negated or broad;
// for selective positive searches (like usd>100 / usdfoil>100), = ANY(ARRAY(...)) drives
// card_printing_pkey and the in-stock covering index directly from
// card_price_provider_finish_price_idx.
export function marketPriceMeets(
  printing: PrintingFinishes,
  finish: SQLWrapper,
  test: (price: SQL) => SQL,
  { allowIndex = false, knownFinish }: { allowIndex?: boolean; knownFinish?: Finish } = {},
): SQL {
  const meets = test(sql`price`);
  const finishFilter = knownFinish
    ? sql`finish = ${sql.raw(`'${knownFinish}'`)}`
    : sql`finish IN (${ALL_FINISHES})`;
  if (allowIndex && knownFinish) {
    const ids = sql`SELECT scryfall_id FROM card_price
      WHERE provider = ${PROVIDER_LITERAL} AND ${finishFilter} AND ${meets}`;
    return sql`(${finishListed(printing, finish)}
      AND ${printing.scryfallId} = ANY(ARRAY(${ids})))`;
  }
  if (allowIndex) {
    const ids = sql`SELECT DISTINCT scryfall_id FROM card_price
      WHERE provider = ${PROVIDER_LITERAL} AND ${finishFilter} AND ${meets}`;
    const exact = sql`((${printing.scryfallId}, ${finish}) IN (SELECT scryfall_id, finish FROM card_price
      WHERE provider = ${PROVIDER_LITERAL} AND ${finishFilter} AND ${meets})) IS TRUE`;
    return sql`(${printing.scryfallId} = ANY(ARRAY(${ids}))
      AND ${finishListed(printing, finish)} AND ${exact})`;
  }
  return sql`(${finishListed(printing, finish)}
    AND ((${printing.scryfallId}, ${finish}) IN (SELECT scryfall_id, finish FROM card_price
      WHERE provider = ${PROVIDER_LITERAL} AND ${finishFilter} AND ${meets})) IS TRUE)`;
}

// The one price printingMarketPrice reads. Most printings have a nonfoil price, so those
// that meet the test and those that miss it are each a hashed list. Only a printing in
// neither looks up its foil and etched prices. For selective positive searches (like
// usd>100), = ANY(ARRAY(...)) drives card_printing_pkey from
// card_price_provider_finish_price_idx instead of scanning all of card_printing.
export function printingMarketPriceMeets(
  printing: PrintingFinishes,
  test: (price: SQL) => SQL,
  { allowIndex = false }: { allowIndex?: boolean } = {},
): SQL {
  const [first, ...rest] = PRINTING_PRICE_ORDER;
  const listed = finishListed(printing, sql`${first}`);
  const meets = test(sql`price`);
  const misses = sql`NOT (${meets})`;
  const other = test(printingMarketPrice(printing, rest));
  const firstPrice = (is: SQL) => sql`${listed}
      AND ${printing.scryfallId} IN (SELECT scryfall_id FROM card_price
        WHERE provider = ${PROVIDER_LITERAL} AND finish = ${sql.raw(`'${first}'`)} AND ${is})`;
  const exact = sql`(CASE
    WHEN ${firstPrice(meets)} THEN true
    WHEN ${firstPrice(misses)} THEN false
    ELSE coalesce(${other}, false)
  END)`;
  if (!allowIndex) return exact;
  const ids = sql`SELECT DISTINCT scryfall_id FROM card_price
    WHERE provider = ${PROVIDER_LITERAL} AND finish IN (${ALL_FINISHES}) AND ${meets}`;
  return sql`(${printing.scryfallId} = ANY(ARRAY(${ids})) AND ${exact})`;
}

// The price of one finish for a comparison that reads another column of the printing (a
// stat, such as `usdfoil<pow` or a copy's `usd<pow`). Postgres can turn EXISTS into a hash
// join across the table, or a primary-key lookup when the outer query is narrow.
export function marketPriceMeetsJoin(
  printing: PrintingFinishes,
  finish: SQLWrapper,
  test: (price: SQL) => SQL,
): SQL {
  return sql`EXISTS (SELECT 1 FROM card_price
    WHERE scryfall_id = ${printing.scryfallId} AND provider = ${PROVIDER} AND finish = ${finish}
      AND ${finishListed(printing, sql`card_price.finish`)}
      AND ${test(sql`card_price.price`)})`;
}

// The one price printingMarketPrice reads, for a stat comparison (`usd<pow`, `usd<mv`).
// Grouping card_price once by printing lets Postgres hash-join it instead of running up to
// three correlated primary-key lookups per printing.
export function printingMarketPriceMeetsJoin(
  printing: PrintingFinishes,
  test: (price: SQL) => SQL,
): SQL {
  const { table, price } = groupedMarketPrice(printing, {});
  return sql`EXISTS (SELECT 1 FROM ${table}
    WHERE market.scryfall_id = ${printing.scryfallId} AND ${test(price)})`;
}

function groupedMarketPrice(
  printing: PrintingFinishes,
  { finishes = PRINTING_PRICE_ORDER, among }: { finishes?: readonly Finish[]; among?: SQL },
): { table: SQL; price: SQL } {
  const byFinish = finishes.map(
    (finish) => sql`min(price) FILTER (WHERE finish = ${finish}) AS ${sql.identifier(finish)}`,
  );
  const inOrder = finishes.map(
    (finish) =>
      sql`CASE WHEN ${finishListed(printing, sql`${finish}`)} THEN market.${sql.identifier(finish)} END`,
  );
  const listed = among ? sql` AND scryfall_id IN (${among})` : sql``;
  return {
    table: sql`(
      SELECT scryfall_id, ${sql.join(byFinish, sql`, `)}
      FROM card_price
      WHERE provider = ${PROVIDER}${listed}
      GROUP BY scryfall_id
    ) AS market`,
    price: sql`COALESCE(${sql.join(inOrder, sql`, `)})`,
  };
}

// The same one price for many printings, to join as `JOIN ${prices}`: Postgres reads every
// price once for a long list and looks each printing up for a short one, far less than
// printingMarketPrice on each printing reads. `among` lists the printings, when not all.
export function joinableMarketPrice(
  printing: PrintingFinishes,
  options: { finishes?: readonly Finish[]; among?: SQL },
): { prices: SQL; price: SQL } {
  const { table, price } = groupedMarketPrice(printing, options);
  return {
    prices: sql`${table} ON market.scryfall_id = ${printing.scryfallId}`,
    price,
  };
}

// The market price of one finish to join as `LEFT JOIN ${prices}`, avoiding a correlated
// card_price lookup per row.
export function joinableFinishMarketPrice(
  printing: PrintingFinishes,
  finish: SQLWrapper,
): { prices: SQL; price: SQL } {
  return {
    prices: sql`card_price AS finish_price
      ON finish_price.scryfall_id = ${printing.scryfallId}
      AND finish_price.provider = ${PROVIDER}
      AND finish_price.finish = ${finish}
      AND ${finishListed(printing, sql`finish_price.finish`)}`,
    price: sql`finish_price.price`,
  };
}

export const snapshotCardPricesQuery = sql`SELECT scryfall_id AS sid, finish, price::text AS price
  FROM card_price WHERE provider = ${PROVIDER}`;

export const marketPriceStatsSql: SQL = sql`concat_ws(':',
  (SELECT relfilenode FROM pg_class WHERE oid = 'public.card_price'::regclass),
  pg_stat_get_tuples_inserted('public.card_price'::regclass),
  pg_stat_get_tuples_updated('public.card_price'::regclass),
  pg_stat_get_tuples_deleted('public.card_price'::regclass)
)`;

export interface PrintingMarketPrice {
  price: string;
  priceDate: string;
}

export type PrintingMarketPrices = Partial<Record<Finish, PrintingMarketPrice>>;

export function currentMarketPrices(printing: PrintingFinishes): SQL {
  return sql`(
    SELECT COALESCE(json_object_agg(finish, json_build_object(
      'price', price::text, 'priceDate', price_date
    )), '{}'::json)
    FROM card_price
    WHERE scryfall_id = ${printing.scryfallId} AND provider = ${PROVIDER}
      AND ${finishListed(printing, sql`finish`)}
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
      SELECT card_price.scryfall_id::text, card_price.finish, card_price.price::text,
        card_price.price_date::text
      FROM card_price
      JOIN ${cardPrinting} ON ${cardPrinting.scryfallId} = card_price.scryfall_id
      WHERE card_price.provider = ${PROVIDER} AND card_price.scryfall_id IN (${idList})
        AND ${finishListed(cardPrinting, sql`card_price.finish`)}
    `,
  );
  for (const row of found) {
    const prices = byPrinting.get(row.scryfall_id) ?? {};
    prices[row.finish] = { price: row.price, priceDate: row.price_date };
    byPrinting.set(row.scryfall_id, prices);
  }
  return byPrinting;
}
