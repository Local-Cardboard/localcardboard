import { and, inArray, isNull, sql } from "drizzle-orm";
import type { OddRecord } from "@/lib/odd-records";
import type { PrintingTally } from "@/lib/scryfall/printings";
import type { ScryfallSet, ScryfallSymbol } from "@/lib/scryfall/shapes";
import { BrakeError } from "./import-run";
import { count, countChanged, type Db } from "./query";
import { cardPrinting, importRun } from "./schema";
import { insertRows, type StagingTable } from "./staging";

export const SCRYFALL_SOURCE = "scryfall";

// Each staging table holds a key and the object as Scryfall sent it. The real
// tables work out their other columns from the object themselves (decision 52).
export const SCRYFALL_STAGING = {
  printings: {
    name: "scryfall_printing_staging",
    columns: { key: "uuid", data: "jsonb" },
    primaryKey: "key",
  },
  sets: {
    name: "scryfall_set_staging",
    columns: { key: "uuid", data: "jsonb" },
    primaryKey: "key",
  },
  symbols: {
    name: "scryfall_symbol_staging",
    columns: { key: "text", data: "jsonb" },
    primaryKey: "key",
  },
} as const satisfies Record<string, StagingTable>;

interface TableSpec {
  label: string;
  target: string;
  // The target's key column, matched against the staging table's key.
  key: string;
  staging: string;
}

const PRINTING_TABLE: TableSpec = {
  label: "printings",
  target: "card_printing",
  key: "scryfall_id",
  staging: SCRYFALL_STAGING.printings.name,
};

const SET_TABLE: TableSpec = {
  label: "sets",
  target: "card_set",
  key: "scryfall_id",
  staging: SCRYFALL_STAGING.sets.name,
};

const SYMBOL_TABLE: TableSpec = {
  label: "symbols",
  target: "card_symbol",
  key: "symbol",
  staging: SCRYFALL_STAGING.symbols.name,
};

export interface TableCounts {
  added: number;
  changed: number;
  markedMissing: number;
  returned: number;
}

// A table where --allow-missing let a large removal through.
export interface MissingOverride {
  table: string;
  missing: number;
  present: number;
}

// What reading the card file found (the tally's summary, absent when the file was
// unchanged), and what applying it changed in each table.
export interface ScryfallCounts extends Partial<ReturnType<PrintingTally["summary"]>> {
  // Null when the card file was unchanged and left alone.
  printings: TableCounts | null;
  sets: TableCounts;
  symbols: TableCounts;
  // Tables where --allow-missing let a large removal through.
  brakeOverridden?: MissingOverride[];
}

// The brake trips when a run would mark more than 1% of a table's rows missing,
// and at least this many, so one retired symbol can't stop every update.
const BRAKE_SHARE = 0.01;
const BRAKE_MIN_ROWS = 5;

export function tooManyMissing(missing: number, present: number): boolean {
  return missing > present * BRAKE_SHARE && missing >= BRAKE_MIN_ROWS;
}

export async function stageSets(db: Db, sets: ScryfallSet[]): Promise<void> {
  await insertRows(
    db,
    SCRYFALL_STAGING.sets,
    sets.map((set) => [set.id, JSON.stringify(set)]),
  );
}

export async function stageSymbols(db: Db, symbols: ScryfallSymbol[]): Promise<void> {
  await insertRows(
    db,
    SCRYFALL_STAGING.symbols,
    symbols.map((symbol) => [symbol.symbol, JSON.stringify(symbol)]),
  );
}

// A printing skipped for failing the shape check is still in the file, so it isn't
// missing. Its stored row is staged as it is, and the merge leaves it alone. One
// already marked missing stays missing.
export async function keepSkippedPrintings(db: Db, oddRecords: OddRecord[]): Promise<void> {
  const ids = oddRecords.flatMap((odd) => (odd.id ? [odd.id] : []));
  if (ids.length === 0) return;
  await db.execute(sql`
    INSERT INTO ${sql.identifier(SCRYFALL_STAGING.printings.name)} (key, data)
    SELECT ${cardPrinting.scryfallId}, ${cardPrinting.data} FROM ${cardPrinting}
    WHERE ${and(isNull(cardPrinting.missingSince), inArray(cardPrinting.scryfallId, ids))}
    ON CONFLICT (key) DO NOTHING`);
}

export interface ApplyOptions {
  // False when the card file was unchanged: card_printing is left alone.
  loadPrintings: boolean;
  allowMissing: boolean;
  run: {
    startedAt: Date;
    fileUri: string;
    fileUpdatedAt: Date;
    extra: Omit<ScryfallCounts, "printings" | "sets" | "symbols" | "brakeOverridden">;
  };
}

// Applies everything staged in one transaction: insert new rows, update changed
// ones, mark missing ones, clear `missing_since` on ones that came back, apply the
// brake, and log the run. Any error rolls all of it back.
export async function applyStaged(db: Db, options: ApplyOptions): Promise<ScryfallCounts> {
  return db.transaction(async (tx) => {
    const brakeOverridden: MissingOverride[] = [];
    const merge = async (spec: TableSpec) => {
      const counts = await mergeTable(tx, spec);
      if (tooManyMissing(counts.markedMissing, counts.present)) {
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
      printings: options.loadPrintings ? await merge(PRINTING_TABLE) : null,
      ...options.run.extra,
      ...(brakeOverridden.length > 0 ? { brakeOverridden } : {}),
    };

    await tx.insert(importRun).values({
      source: SCRYFALL_SOURCE,
      status: options.loadPrintings ? "succeeded" : "unchanged",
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

  // Only the object is written: Postgres works out the key and the other columns.
  const changed = await countChanged(
    db,
    `UPDATE ${target} t SET data = s.data, updated_at = now()
     FROM ${staging} s
     WHERE ${keyMatch} AND t.data IS DISTINCT FROM s.data RETURNING 1`,
  );

  const added = await countChanged(
    db,
    `INSERT INTO ${target} (data)
     SELECT s.data FROM ${staging} s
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
