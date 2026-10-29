import { sql } from "drizzle-orm";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Sql } from "postgres";
import {
  checkOddLimit,
  CURRENCY,
  fileName,
  PROVIDER,
  type MtgjsonTally,
  type OddRecord,
  type SkippedPrice,
} from "@/lib/mtgjson/csv";
import { logRun } from "./import-run";
import { count, countChanged, rows, type Db } from "./query";
import type { Finish } from "./schema";

export const MTGJSON_SOURCE = "mtgjson";

// Staging lives in temporary tables, so the import must run on one connection.
export const STAGING = {
  identifiers: {
    name: "mtgjson_identifier_staging",
    columns: ["uuid", "scryfall_id"],
    definition: "uuid uuid PRIMARY KEY, scryfall_id uuid NOT NULL",
  },
  prices: {
    name: "mtgjson_price_staging",
    columns: ["line", "uuid", "finish", "price"],
    definition:
      "line integer NOT NULL, uuid uuid NOT NULL, finish text NOT NULL, price numeric(10,2) NOT NULL",
  },
} as const;

export type StagingTable = (typeof STAGING)[keyof typeof STAGING];
export type StagingRow = readonly (string | number)[];

export async function createPriceStaging(db: Db): Promise<void> {
  for (const table of Object.values(STAGING)) {
    await db.execute(
      sql.raw(`CREATE TEMPORARY TABLE IF NOT EXISTS ${table.name} (${table.definition})`),
    );
    await db.execute(sql.raw(`TRUNCATE ${table.name}`));
  }
}

export async function dropPriceStaging(db: Db): Promise<void> {
  for (const table of Object.values(STAGING)) {
    await db.execute(sql.raw(`DROP TABLE IF EXISTS ${table.name}`));
  }
}

export type RowStager = (
  db: Db,
  table: StagingTable,
  rows: AsyncIterable<StagingRow>,
) => Promise<void>;

// For the real job: streams rows into Postgres with COPY, with backpressure, so
// only a few are in memory at once. `client` must be the job's one connection.
export function copyRows(client: Sql): RowStager {
  return async (_db, table, source) => {
    const columns = [...table.columns];
    const writable =
      await client`COPY ${client(table.name)} (${client(columns)}) FROM STDIN`.writable();
    await pipeline(Readable.from(copyLines(source)), writable);
  };
}

async function* copyLines(source: AsyncIterable<StagingRow>): AsyncGenerator<string> {
  // COPY's text format: tab between columns, newline between rows, backslash as
  // its escape character. Our values are checked IDs, words and numbers, but
  // backslashes are doubled anyway.
  for await (const row of source) {
    yield `${row.map((value) => String(value).replaceAll("\\", "\\\\")).join("\t")}\n`;
  }
}

// For PGlite, which has no COPY from a stream: plain inserts in batches.
export const insertRows: RowStager = async (db, table, source) => {
  let batch: StagingRow[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    const values = batch.map(
      (row) =>
        sql`(${sql.join(
          row.map((value) => sql`${value}`),
          sql`, `,
        )})`,
    );
    await db.execute(
      sql`INSERT INTO ${sql.identifier(table.name)} (${sql.raw(table.columns.join(", "))})
          VALUES ${sql.join(values, sql`, `)}`,
    );
    batch = [];
  };
  for await (const row of source) {
    batch.push(row);
    if (batch.length === 500) await flush();
  }
  await flush();
};

export interface BrakeOverride {
  tcgplayerRows: number;
  before: number;
}

// What the reading step found, before anything is linked to printings.
export type ReadingCounts = ReturnType<MtgjsonTally["summary"]> & {
  mtgjsonVersion: string;
  // Set when --allow-missing let a large drop through.
  brakeOverridden?: BrakeOverride;
};

export type PriceCounts = ReadingCounts & {
  // Price rows whose MTGJSON ID isn't linked to a printing in our catalogue.
  notInCatalogue: number;
  // Printing and finish pairs dropped because the printing doesn't come in that finish.
  finishNotOnPrinting: number;
  added: number;
  changed: number;
  // Same price, newer date.
  redated: number;
  // Stored prices with no price in this file, left with their old date.
  keptFromBefore: number;
};

export interface ApplyPricesOptions {
  // MTGJSON's date for the file, from Meta.json.
  date: string;
  run: { startedAt: Date; fileUri: string; reading: ReadingCounts };
  // Odd TCGplayer rows that still name their card and finish.
  skippedPrices: readonly SkippedPrice[];
}

// Links the staged prices to printings and applies them in one transaction:
// checks each printing's finishes, treats faces that disagree as odd records,
// inserts new prices, updates changed ones, re-dates unchanged ones, never
// replaces a price with an older one, and logs the run. Any error rolls all of
// it back.
export async function applyPrices(db: Db, options: ApplyPricesOptions): Promise<PriceCounts> {
  const date = sql`${options.date}::date`;
  return db.transaction(async (tx) => {
    // One row per printing and finish. A multi-face card has one MTGJSON ID per
    // face, each with the same TCGplayer price, so faces are grouped together.
    await tx.execute(sql`
      CREATE TEMPORARY TABLE mtgjson_price_grouped ON COMMIT DROP AS
      SELECT c.scryfall_id, p.finish, p.finish = ANY(c.finishes) AS on_printing,
             min(p.price) AS price, count(DISTINCT p.price) AS variants,
             string_agg(DISTINCT p.price::text, ', ' ORDER BY p.price::text) AS prices,
             min(p.line) AS line
      FROM ${sql.identifier(STAGING.prices.name)} p
      JOIN ${sql.identifier(STAGING.identifiers.name)} i ON i.uuid = p.uuid
      JOIN card_printing c ON c.scryfall_id = i.scryfall_id
      GROUP BY c.scryfall_id, p.finish`);

    const notInCatalogue = await count(
      tx,
      sql`SELECT count(*) AS n FROM ${sql.identifier(STAGING.prices.name)} p
          WHERE NOT EXISTS (
            SELECT 1 FROM ${sql.identifier(STAGING.identifiers.name)} i
            JOIN card_printing c ON c.scryfall_id = i.scryfall_id
            WHERE i.uuid = p.uuid)`,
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
    const oddRecords: OddRecord[] = [
      ...options.run.reading.oddRecords,
      ...conflicts.map((conflict) => ({
        file: fileName(options.run.fileUri),
        line: Number(conflict.line),
        problem: `different ${conflict.finish} prices for one printing (${conflict.scryfall_id}): ${conflict.prices}`,
      })),
    ];
    checkOddLimit(oddRecords);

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
    // Prices the file had but skipped (odd, or faces disagreeing) aren't "kept":
    // they're listed in oddRecords instead. An odd row too broken to name its
    // card can't be told apart from a missing one.
    const skipped = options.skippedPrices.map(
      ({ uuid, finish }) => sql`(${uuid}::uuid, ${finish}::text)`,
    );
    const notSkipped =
      skipped.length === 0
        ? sql``
        : sql`AND NOT EXISTS (
            SELECT 1 FROM ${sql.identifier(STAGING.identifiers.name)} i
            WHERE i.scryfall_id = t.scryfall_id
              AND (i.uuid, t.finish) IN (${sql.join(skipped, sql`, `)}))`;
    const keptFromBefore = await count(
      tx,
      sql`SELECT count(*) AS n FROM card_price t
          WHERE t.provider = ${PROVIDER} AND NOT EXISTS (
            SELECT 1 FROM mtgjson_price_grouped g
            WHERE g.scryfall_id = t.scryfall_id AND g.finish = t.finish)
          ${notSkipped}`,
    );

    const counts: PriceCounts = {
      ...options.run.reading,
      oddRecords,
      notInCatalogue,
      finishNotOnPrinting,
      added,
      changed,
      redated,
      keptFromBefore,
    };
    await logRun(tx, {
      source: MTGJSON_SOURCE,
      status: "succeeded",
      startedAt: options.run.startedAt,
      fileUri: options.run.fileUri,
      fileUpdatedAt: mtgjsonDate(options.date),
      counts,
    });
    return counts;
  });
}

// MTGJSON dates its builds by day; import_run stores that as midnight UTC.
export function mtgjsonDate(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}
