import { and, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { PgAsyncDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Sql } from "postgres";
import type { BadCard, StagedCard } from "@/lib/scryfall/cards";
import type { ScryfallSet, ScryfallSymbol } from "@/lib/scryfall/shapes";
import { cardPrinting, importRun } from "./schema";

type Db = PgAsyncDatabase<PgQueryResultHKT>;

export const SCRYFALL_SOURCE = "scryfall";

// Staging lives in temporary tables, so the import must run on one connection
// (the job's client has max: 1). Each holds a key and the object as Scryfall sent it;
// the columns of the real tables are worked out from `data` in SQL, in one place.
const STAGING = {
  cards: { table: "scryfall_card_staging", keyType: "uuid" },
  sets: { table: "scryfall_set_staging", keyType: "uuid" },
  symbols: { table: "scryfall_symbol_staging", keyType: "text" },
} as const;

interface TableSpec {
  label: string;
  target: string;
  key: string;
  staging: string;
  // Column name → expression over the staging row `s`.
  columns: Record<string, string>;
}

const CARD_TABLE: TableSpec = {
  label: "printings",
  target: "card_printing",
  key: "scryfall_id",
  staging: STAGING.cards.table,
  columns: {
    scryfall_id: "(s.data->>'id')::uuid",
    oracle_id: "(s.data->>'oracle_id')::uuid",
    name: "s.data->>'name'",
    set_code: "s.data->>'set'",
    collector_number: "s.data->>'collector_number'",
    lang: "s.data->>'lang'",
    released_at: "(s.data->>'released_at')::date",
    finishes: "ARRAY(SELECT jsonb_array_elements_text(s.data->'finishes'))",
    tcgplayer_id: "(s.data->>'tcgplayer_id')::integer",
    tcgplayer_etched_id: "(s.data->>'tcgplayer_etched_id')::integer",
  },
};

const SET_TABLE: TableSpec = {
  label: "sets",
  target: "card_set",
  key: "scryfall_id",
  staging: STAGING.sets.table,
  columns: {
    scryfall_id: "(s.data->>'id')::uuid",
    code: "s.data->>'code'",
    name: "s.data->>'name'",
    set_type: "s.data->>'set_type'",
    released_at: "(s.data->>'released_at')::date",
    block_code: "s.data->>'block_code'",
    block: "s.data->>'block'",
    parent_set_code: "s.data->>'parent_set_code'",
    tcgplayer_id: "(s.data->>'tcgplayer_id')::integer",
    icon_svg_uri: "s.data->>'icon_svg_uri'",
  },
};

const SYMBOL_TABLE: TableSpec = {
  label: "symbols",
  target: "card_symbol",
  key: "symbol",
  staging: STAGING.symbols.table,
  columns: {
    symbol: "s.data->>'symbol'",
    english: "s.data->>'english'",
    svg_uri: "s.data->>'svg_uri'",
    represents_mana: "(s.data->>'represents_mana')::boolean",
  },
};

export interface TableCounts {
  added: number;
  changed: number;
  markedMissing: number;
  returned: number;
}

export interface BrakeOverride {
  table: string;
  missing: number;
  present: number;
}

export interface ScryfallCounts {
  // Null when the card file was unchanged and left alone.
  cards: TableCounts | null;
  sets: TableCounts;
  symbols: TableCounts;
  lines?: number;
  kept?: number;
  digitalSkipped?: number;
  withoutTcgplayerId?: number;
  badCards?: BadCard[];
  // Tables where --allow-missing let a large removal through.
  brakeOverridden?: BrakeOverride[];
}

export class BrakeError extends Error {}

// The brake trips when a run would mark more than 1% of a table's rows missing,
// and at least this many, so one retired symbol can't stop every update.
const BRAKE_SHARE = 0.01;
const BRAKE_MIN_ROWS = 5;

export function brakeTrips(missing: number, present: number): boolean {
  return missing > present * BRAKE_SHARE && missing >= BRAKE_MIN_ROWS;
}

export async function createStaging(db: Db): Promise<void> {
  for (const { table, keyType } of Object.values(STAGING)) {
    await db.execute(
      sql.raw(
        `CREATE TEMPORARY TABLE IF NOT EXISTS ${table} (key ${keyType} PRIMARY KEY, data jsonb NOT NULL)`,
      ),
    );
    await db.execute(sql.raw(`TRUNCATE ${table}`));
  }
}

export async function dropStaging(db: Db): Promise<void> {
  for (const { table } of Object.values(STAGING)) {
    await db.execute(sql.raw(`DROP TABLE IF EXISTS ${table}`));
  }
}

export async function stageSets(db: Db, sets: ScryfallSet[]): Promise<void> {
  await insertStaging(
    db,
    STAGING.sets.table,
    sets.map((set) => ({ key: set.id, json: JSON.stringify(set) })),
  );
}

export async function stageSymbols(db: Db, symbols: ScryfallSymbol[]): Promise<void> {
  await insertStaging(
    db,
    STAGING.symbols.table,
    symbols.map((symbol) => ({ key: symbol.symbol, json: JSON.stringify(symbol) })),
  );
}

export type CardStager = (db: Db, cards: AsyncIterable<StagedCard>) => Promise<void>;

// For the real job: streams cards into Postgres with COPY, with backpressure, so
// only a few cards are in memory at once. `client` must be the job's one connection.
export function copyCards(client: Sql): CardStager {
  return async (_db, cards) => {
    const writable =
      await client`COPY ${client(STAGING.cards.table)} (key, data) FROM STDIN`.writable();
    await pipeline(Readable.from(copyLines(cards)), writable);
  };
}

// For PGlite, which has no COPY from a stream: plain inserts in batches.
export const insertCards: CardStager = async (db, cards) => {
  let batch: { key: string; json: string }[] = [];
  for await (const card of cards) {
    batch.push({ key: card.id, json: card.json });
    if (batch.length === 500) {
      await insertStaging(db, STAGING.cards.table, batch);
      batch = [];
    }
  }
  await insertStaging(db, STAGING.cards.table, batch);
};

// A card skipped for failing the shape check is still in the file, so it isn't
// missing. Its stored row is staged as it is, and the merge leaves it alone. One
// already marked missing stays missing.
export async function keepSkippedCards(db: Db, badCards: BadCard[]): Promise<void> {
  const ids = badCards.flatMap((bad) => (bad.id ? [bad.id] : []));
  if (ids.length === 0) return;
  await db.execute(sql`
    INSERT INTO ${sql.identifier(STAGING.cards.table)} (key, data)
    SELECT ${cardPrinting.scryfallId}, ${cardPrinting.data} FROM ${cardPrinting}
    WHERE ${and(isNull(cardPrinting.missingSince), inArray(cardPrinting.scryfallId, ids))}
    ON CONFLICT (key) DO NOTHING`);
}

async function* copyLines(cards: AsyncIterable<StagedCard>): AsyncGenerator<string> {
  // COPY's text format: tab between columns, newline between rows, and backslash
  // as its escape character. JSON never contains raw tabs or newlines, so only
  // backslashes need doubling.
  for await (const card of cards) yield `${card.id}\t${card.json.replaceAll("\\", "\\\\")}\n`;
}

async function insertStaging(db: Db, table: string, rows: { key: string; json: string }[]) {
  for (let start = 0; start < rows.length; start += 500) {
    const values = rows
      .slice(start, start + 500)
      // Sent as text: postgres.js would JSON-encode a value it sees typed as jsonb,
      // turning our already-encoded JSON into one long string.
      .map((row) => sql`(${row.key}, ${row.json}::text::jsonb)`);
    await db.execute(
      sql`INSERT INTO ${sql.identifier(table)} (key, data) VALUES ${sql.join(values, sql`, `)}`,
    );
  }
}

export interface ApplyOptions {
  // False when the card file was unchanged: card_printing is left alone.
  cards: boolean;
  allowMissing: boolean;
  run: {
    startedAt: Date;
    fileUri: string;
    fileUpdatedAt: Date;
    extra: Omit<ScryfallCounts, "cards" | "sets" | "symbols" | "brakeOverridden">;
  };
}

// Applies everything staged in one transaction: insert new rows, update changed
// ones, mark missing ones, clear `missing_since` on ones that came back, apply the
// brake, and log the run. Any error rolls all of it back.
export async function applyStaged(db: Db, options: ApplyOptions): Promise<ScryfallCounts> {
  return db.transaction(async (tx) => {
    const brakeOverridden: BrakeOverride[] = [];
    const merge = async (spec: TableSpec) => {
      const counts = await mergeTable(tx, spec);
      if (brakeTrips(counts.markedMissing, counts.present)) {
        const share = ((counts.markedMissing / counts.present) * 100).toFixed(1);
        if (!options.allowMissing) {
          throw new BrakeError(
            `safety brake: ${counts.markedMissing} of ${counts.present} ${spec.label} (${share}%) ` +
              `would be marked missing, so nothing was changed. If Scryfall really removed them, ` +
              `rerun with --allow-missing.`,
          );
        }
        brakeOverridden.push({
          table: spec.target,
          missing: counts.markedMissing,
          present: counts.present,
        });
      }
      const { added, changed, markedMissing, returned } = counts;
      return { added, changed, markedMissing, returned };
    };

    const counts: ScryfallCounts = {
      sets: await merge(SET_TABLE),
      symbols: await merge(SYMBOL_TABLE),
      cards: options.cards ? await merge(CARD_TABLE) : null,
      ...options.run.extra,
      ...(brakeOverridden.length > 0 ? { brakeOverridden } : {}),
    };

    await tx.insert(importRun).values({
      source: SCRYFALL_SOURCE,
      status: options.cards ? "succeeded" : "unchanged",
      startedAt: options.run.startedAt,
      finishedAt: new Date(),
      fileUri: options.run.fileUri,
      fileUpdatedAt: options.run.fileUpdatedAt,
      counts: { ...counts },
    });
    return counts;
  });
}

async function mergeTable(db: Db, spec: TableSpec): Promise<TableCounts & { present: number }> {
  const { target, key, staging } = spec;
  const columns = Object.keys(spec.columns);
  const expressions = Object.values(spec.columns);
  const keyMatch = `t.${key} = s.key`;

  // Rows present before this run: the base the brake measures against.
  const present = await count(
    db,
    `SELECT count(*) AS n FROM ${target} WHERE missing_since IS NULL`,
  );

  const returned = await countChanged(
    db,
    `UPDATE ${target} t SET missing_since = NULL FROM ${staging} s
     WHERE ${keyMatch} AND t.missing_since IS NOT NULL RETURNING 1`,
  );

  const changed = await countChanged(
    db,
    `UPDATE ${target} t
     SET ${columns.map((column, i) => `${column} = ${expressions[i]}`).join(", ")},
         data = s.data, updated_at = now()
     FROM ${staging} s
     WHERE ${keyMatch} AND t.data IS DISTINCT FROM s.data RETURNING 1`,
  );

  const added = await countChanged(
    db,
    `INSERT INTO ${target} (${columns.join(", ")}, data)
     SELECT ${expressions.join(", ")}, s.data FROM ${staging} s
     WHERE NOT EXISTS (SELECT 1 FROM ${target} t WHERE ${keyMatch}) RETURNING 1`,
  );

  const markedMissing = await countChanged(
    db,
    `UPDATE ${target} t SET missing_since = current_date
     WHERE t.missing_since IS NULL
       AND NOT EXISTS (SELECT 1 FROM ${staging} s WHERE ${keyMatch}) RETURNING 1`,
  );

  return { added, changed, markedMissing, returned, present };
}

// Wraps a data-changing statement so only a count comes back, not every row.
function countChanged(db: Db, statement: string): Promise<number> {
  return count(db, `WITH changed AS (${statement}) SELECT count(*) AS n FROM changed`);
}

async function count(db: Db, query: string): Promise<number> {
  const [row] = await rows<{ n: number | string }>(db, sql.raw(query));
  return Number(row?.n ?? 0);
}

// postgres.js returns rows as an array; PGlite (used by local tests) wraps them.
async function rows<T>(db: Db, query: SQL): Promise<T[]> {
  const result = (await db.execute(query)) as unknown;
  return Array.isArray(result) ? (result as T[]) : (result as { rows: T[] }).rows;
}

// The file the last successful run used, to skip a download when nothing changed.
export async function lastImportedFile(db: Db): Promise<Date | null> {
  const [last] = await db
    .select({ fileUpdatedAt: importRun.fileUpdatedAt })
    .from(importRun)
    .where(
      and(
        eq(importRun.source, SCRYFALL_SOURCE),
        inArray(importRun.status, ["succeeded", "unchanged"]),
      ),
    )
    .orderBy(desc(importRun.finishedAt), desc(importRun.id))
    .limit(1);
  return last?.fileUpdatedAt ?? null;
}

export async function logFailedRun(
  db: Db,
  run: {
    startedAt: Date;
    fileUri?: string;
    fileUpdatedAt?: Date;
    counts: Record<string, unknown>;
    error: string;
  },
): Promise<void> {
  await db.insert(importRun).values({
    source: SCRYFALL_SOURCE,
    status: "failed",
    startedAt: run.startedAt,
    finishedAt: new Date(),
    fileUri: run.fileUri ?? null,
    fileUpdatedAt: run.fileUpdatedAt ?? null,
    counts: run.counts,
    error: run.error,
  });
}
