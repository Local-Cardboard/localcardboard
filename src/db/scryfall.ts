import { and, inArray, isNull, sql } from "drizzle-orm";
import type { TypeCatalogs } from "@/lib/scryfall/api";
import type {
  DigitalPrinting,
  PrintingTally,
  ReadingCounts,
  StagedPrinting,
} from "@/lib/scryfall/printings";
import type { ScryfallSet, ScryfallSymbol } from "@/lib/scryfall/shapes";
import { BRAKE_LIMITS, letThroughCounts, safetyBrake, type BrakeShare } from "@/lib/safety-brake";
import { refreshCardNames } from "./card-names";
import { count, countChanged, type Db } from "./query";
import { cardKeyword, cardPrinting, cardType, digitalPrinting } from "./schema";
import { insertRows, toRows, type Stager, type StagingTable } from "./staging";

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
  // A field of the stored object that at most one row that isn't missing holds each
  // value of, through a unique index.
  heldOnce?: string;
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
  heldOnce: "code",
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

// What the run changed in each table, and what reading the card file found (left
// out when the file was unchanged). A type, not an interface, so the run log takes it.
export type ScryfallCounts = Partial<ReadingCounts> & {
  // Null when the card file was unchanged and left alone.
  printings: TableCounts | null;
  sets: TableCounts;
  symbols: TableCounts;
  // Tables where --allow-missing let a large removal through.
  brakeOverridden?: BrakeShare[];
  // How many keywords kw: knows after the run; left out when the card file was unchanged.
  keywords?: number;
  // How many digital-only printings the print counts know after the run; left out when
  // the card file was unchanged.
  digitalKept?: number;
  // How many types t: knows from each of Scryfall's type catalogs after the run.
  types: Record<string, number>;
};

// COPY on the import's one connection can't run inside the run's transaction, which
// holds that connection, so a run stages before the save.
export function stagePrintings(
  stage: Stager,
  printings: AsyncIterable<StagedPrinting>,
): Promise<void> {
  return stage(
    SCRYFALL_STAGING.printings,
    toRows(printings, (printing) => [printing.id, printing.json]),
  );
}

export interface ScryfallSnapshot {
  // Paper sets only.
  sets: ScryfallSet[];
  symbols: ScryfallSymbol[];
  // They replace the stored ones whatever the card file did.
  typeCatalogs: TypeCatalogs;
  // What reading the card file found, its kept printings already staged
  // (stagePrintings). Null when the card file is unchanged: printings, keywords and
  // digital-only printings are left alone.
  cardFile: PrintingTally | null;
}

// Saves a snapshot, in the run's transaction: stages its sets and symbols, keeps
// skipped printings' stored rows (decisions 39 and 143), merges each table (insert new
// rows, update changed ones, mark missing ones, clear `missing_since` on ones that came
// back), applies the brake (decision 33), replaces the keywords, digital-only printings
// and types, and refreshes the card names autocomplete reads, which a set's type alone
// can change (an extra's set). Returns what it changed and what reading found.
export async function saveSnapshot(
  tx: Db,
  snapshot: ScryfallSnapshot,
  { allowMissing }: { allowMissing: boolean },
): Promise<ScryfallCounts> {
  const { cardFile } = snapshot;
  await insertRows(
    tx,
    SCRYFALL_STAGING.sets,
    snapshot.sets.map((set) => [set.id, JSON.stringify(set)]),
  );
  await insertRows(
    tx,
    SCRYFALL_STAGING.symbols,
    snapshot.symbols.map((symbol) => [symbol.symbol, JSON.stringify(symbol)]),
  );
  const oddIds = (cardFile?.oddRecords ?? []).flatMap((odd) => (odd.id ? [odd.id] : []));
  if (cardFile) await keepSkippedPrintings(tx, oddIds);

  const brakeOverridden: BrakeShare[] = [];
  const merge = async (spec: TableSpec) => {
    const counts = await mergeTable(tx, spec);
    const share = { what: spec.label, wouldGo: counts.markedMissing, outOf: counts.present };
    brakeOverridden.push(
      ...safetyBrake([{ limit: BRAKE_LIMITS.scryfall, shares: [share] }], { allowMissing }),
    );
    const { added, changed, markedMissing, returned } = counts;
    return { added, changed, markedMissing, returned };
  };

  const counts = {
    sets: await merge(SET_TABLE),
    symbols: await merge(SYMBOL_TABLE),
    printings: cardFile ? await merge(PRINTING_TABLE) : null,
    ...(cardFile
      ? await rebuildFromPrintings(tx, {
          digitalKeywords: cardFile.digitalKeywords,
          digitalPrintings: cardFile.digitalPrintings,
          oddIds,
        })
      : {}),
    types: await replaceTypes(tx, snapshot.typeCatalogs),
    ...cardFile?.summary(),
    ...letThroughCounts(brakeOverridden),
  };
  await refreshCardNames(tx);
  return counts;
}

// A printing skipped as an odd record is still in the file, so it isn't missing. Its
// stored row is staged as it is, in place of a line with its ID that was staged before
// the ID turned odd (decision 143), and the merge leaves it alone. One already marked
// missing stays missing, and one never stored stays absent.
async function keepSkippedPrintings(db: Db, oddIds: string[]): Promise<void> {
  if (oddIds.length === 0) return;
  const skippedAndPresent = and(
    isNull(cardPrinting.missingSince),
    inArray(cardPrinting.scryfallId, oddIds),
  );
  const staging = sql.identifier(SCRYFALL_STAGING.printings.name);
  const stagedOdd = inArray(sql.raw("key"), oddIds);
  await db.execute(sql`DELETE FROM ${staging} WHERE ${stagedOdd}`);
  await db.execute(sql`
    INSERT INTO ${staging} (key, data)
    SELECT ${cardPrinting.scryfallId}, ${cardPrinting.data} FROM ${cardPrinting}
    WHERE ${skippedAndPresent}`);
}

// The staged object, read out of the staging table once a row. card_printing works out
// 61 columns from `data`, and each would decompress the staged object again, as the
// staging table keeps a long one compressed and out of line: a first load's insert took
// 150 s so, and takes 35 s this way (LOC-200). Deleting no keys hands back the same bytes.
const STAGED_DATA = "s.data - '{}'::text[]";

// Rows go missing first, and the ones that come back are cleared once every row holds
// this run's object, so a set leaves its code before another set takes it, in this run
// or when it comes back (card_set_current_code_idx; decision 145). The unique index
// checks each row as it is written, so a row that isn't missing and moves to another
// code first takes its own key in place of its code: two sets can then trade codes, or
// pass one along, in one run.
async function mergeTable(db: Db, spec: TableSpec): Promise<TableCounts & { present: number }> {
  const { target, key, staging, heldOnce } = spec;
  const keyMatch = `t.${key} = s.key`;

  // Rows present before this run: the base the brake measures against.
  const present = await count(
    db,
    `SELECT count(*) AS n FROM ${target} WHERE missing_since IS NULL`,
  );

  const markedMissing = await countChanged(
    db,
    `UPDATE ${target} t SET missing_since = current_date
     WHERE t.missing_since IS NULL
       AND NOT EXISTS (SELECT 1 FROM ${staging} s WHERE ${keyMatch}) RETURNING 1`,
  );

  if (heldOnce) {
    await db.execute(
      sql.raw(`UPDATE ${target} t SET data = jsonb_set(t.data, '{${heldOnce}}', to_jsonb(t.${key}::text))
       FROM ${staging} s
       WHERE ${keyMatch} AND t.missing_since IS NULL
         AND t.data->'${heldOnce}' IS DISTINCT FROM s.data->'${heldOnce}'`),
    );
  }

  // Only the object is written: Postgres works out the key and the other columns.
  const changed = await countChanged(
    db,
    `UPDATE ${target} t SET data = ${STAGED_DATA}, updated_at = now()
     FROM ${staging} s
     WHERE ${keyMatch} AND t.data IS DISTINCT FROM s.data RETURNING 1`,
  );

  const returned = await countChanged(
    db,
    `UPDATE ${target} t SET missing_since = NULL FROM ${staging} s
     WHERE ${keyMatch} AND t.missing_since IS NOT NULL RETURNING 1`,
  );

  const added = await countChanged(
    db,
    `INSERT INTO ${target} (data)
     SELECT ${STAGED_DATA} FROM ${staging} s
     WHERE NOT EXISTS (SELECT 1 FROM ${target} t WHERE ${keyMatch}) RETURNING 1`,
  );

  return { added, changed, markedMissing, returned, present };
}

// What the save derives from the printings once they are merged: the keywords kw: knows
// and the digital-only printings the print counts read. Exported for the search tests
// that load their printings with inserts of their own (#427), so that what the import
// derives reaches them too.
export async function rebuildFromPrintings(
  db: Db,
  cardFile: Pick<PrintingTally, "digitalKeywords" | "digitalPrintings"> & { oddIds: string[] },
): Promise<{ keywords: number; digitalKept: number }> {
  return {
    keywords: await rebuildKeywords(db, [...cardFile.digitalKeywords]),
    digitalKept: await rebuildDigitalPrintings(db, cardFile.digitalPrintings, cardFile.oddIds),
  };
}

// Replaces the keywords kw: knows with those of the printings held, once the merge has
// made them this run's card file's (a skipped odd one's stored keywords included), and
// the digital-only ones', an odd one's left out, as its stored row keeps none (decision
// 143). A missing printing's are left out, as it isn't in the card file. A keyword is no printing, and nothing points at one, so a keyword no printing
// lists any more is deleted, not marked missing as decision 33 has printings.
async function rebuildKeywords(db: Db, digitalKeywords: string[]): Promise<number> {
  const digital = JSON.stringify(digitalKeywords);
  await db.delete(cardKeyword);
  return countChanged(
    db,
    sql`INSERT INTO ${cardKeyword} (keyword)
      SELECT jsonb_array_elements_text(${cardPrinting.data}->'keywords') FROM ${cardPrinting}
      WHERE ${isNull(cardPrinting.missingSince)}
      UNION
      SELECT jsonb_array_elements_text(${digital}::text::jsonb)
      RETURNING 1`,
  );
}

// Replaces the digital-only printings the print counts read with this run's, but an odd
// record's, which stays as it was (decision 39). Like a keyword, none is shown and
// nothing points at one, so one the card file no longer lists, or that reached paper, is
// deleted, not marked missing. The rows go in as one jsonb parameter, as rebuildKeywords'
// digital keywords do, not through a staging table (staging.ts): about 9,200 rows, near
// 1 MB of JSON, far below what decision 35's memory cap guards against.
async function rebuildDigitalPrintings(
  db: Db,
  digitalPrintings: DigitalPrinting[],
  oddIds: string[],
): Promise<number> {
  const odd = JSON.stringify(oddIds);
  await db.execute(
    sql`DELETE FROM ${digitalPrinting} WHERE ${digitalPrinting.scryfallId} NOT IN (
      SELECT jsonb_array_elements_text(${odd}::text::jsonb)::uuid)`,
  );
  const rows = JSON.stringify(digitalPrintings);
  await db.execute(
    sql`INSERT INTO ${digitalPrinting} (scryfall_id, oracle_id, set_code, set_id, variation)
      SELECT id, "oracleId", "set", "setId", variation
      FROM jsonb_to_recordset(${rows}::text::jsonb)
        AS x(id uuid, "oracleId" uuid, "set" text, "setId" uuid, variation boolean)
      ON CONFLICT (scryfall_id) DO NOTHING`,
  );
  return count(db, sql`SELECT count(*) AS n FROM ${digitalPrinting}`);
}

// Replaces the types t: knows with this run's type catalogs, and counts each catalog's.
// Like a keyword, a type is no printing and nothing points at one, so a type Scryfall
// drops is deleted, not marked missing as decision 33 has printings. Exported for the
// same search tests as rebuildFromPrintings.
export async function replaceTypes(
  db: Db,
  catalogs: TypeCatalogs,
): Promise<Record<string, number>> {
  await db.delete(cardType);
  const rows = Object.entries(catalogs).flatMap(([catalog, types]) =>
    types.map((type) => ({ catalog, type })),
  );
  const inserted = await db.insert(cardType).values(rows).returning({ catalog: cardType.catalog });
  const counts: Record<string, number> = {};
  for (const { catalog } of inserted) counts[catalog] = (counts[catalog] ?? 0) + 1;
  return counts;
}
