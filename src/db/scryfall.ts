import { and, inArray, isNull, sql } from "drizzle-orm";
import type { OddRecord } from "@/lib/odd-records";
import type { ScryfallSet, ScryfallSymbol } from "@/lib/scryfall/shapes";
import { BrakeError } from "./import-run";
import { count, countChanged, type Db } from "./query";
import { cardPrinting, importRun } from "./schema";
import { insertRows, type StagingTable } from "./staging";

export const SCRYFALL_SOURCE = "scryfall";

// Each staging table holds a key and the object as Scryfall sent it; the columns
// of the real tables are worked out from `data` in SQL, in one place.
export const SCRYFALL_STAGING = {
  cards: {
    name: "scryfall_card_staging",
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
  key: string;
  staging: string;
  // Column name → expression over the staging row `s`. A changed expression reaches
  // only rows whose data changes, so stored rows need a one-off update to match.
  columns: Record<string, string>;
}

// A reversible card has no oracle ID of its own, only one on each side. When every
// side has the same one, the printing takes it (decision 47).
const ORACLE_ID_EXPRESSION = `COALESCE((s.data->>'oracle_id')::uuid, (
  SELECT min(f->>'oracle_id')::uuid
  FROM jsonb_array_elements(
    CASE jsonb_typeof(s.data->'card_faces') WHEN 'array' THEN s.data->'card_faces' ELSE '[]' END
  ) f
  HAVING count(DISTINCT f->>'oracle_id') = 1 AND count(f->>'oracle_id') = count(*)))`;

const CARD_TABLE: TableSpec = {
  label: "printings",
  target: "card_printing",
  key: "scryfall_id",
  staging: SCRYFALL_STAGING.cards.name,
  columns: {
    scryfall_id: "(s.data->>'id')::uuid",
    oracle_id: ORACLE_ID_EXPRESSION,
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
  staging: SCRYFALL_STAGING.sets.name,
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
  staging: SCRYFALL_STAGING.symbols.name,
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

// A table where --allow-missing let a large removal through.
export interface MissingOverride {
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
  oddRecords?: OddRecord[];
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

// A card skipped for failing the shape check is still in the file, so it isn't
// missing. Its stored row is staged as it is, and the merge leaves it alone. One
// already marked missing stays missing.
export async function keepSkippedCards(db: Db, oddRecords: OddRecord[]): Promise<void> {
  const ids = oddRecords.flatMap((odd) => (odd.id ? [odd.id] : []));
  if (ids.length === 0) return;
  await db.execute(sql`
    INSERT INTO ${sql.identifier(SCRYFALL_STAGING.cards.name)} (key, data)
    SELECT ${cardPrinting.scryfallId}, ${cardPrinting.data} FROM ${cardPrinting}
    WHERE ${and(isNull(cardPrinting.missingSince), inArray(cardPrinting.scryfallId, ids))}
    ON CONFLICT (key) DO NOTHING`);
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
