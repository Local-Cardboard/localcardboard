import { and, getTableName, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { TypeCatalogs } from "@/lib/scryfall/api";
import type {
  DigitalPrinting,
  PrintingTally,
  ReadingCounts,
  StagedPrinting,
} from "@/lib/scryfall/printings";
import type { ScryfallSet } from "@/lib/scryfall/shapes";
import { BRAKE_LIMITS, letThroughCounts, safetyBrake, type BrakeShare } from "@/lib/safety-brake";
import { refreshCardNames } from "./card-names";
import { newestSuccessWith, type ImportSave } from "./import-run";
import { count, countChanged, rows, type Db } from "./query";
import { cardKeyword, cardPrinting, cardSet, cardType, digitalPrinting } from "./schema";
import { markSearchFactsFresh, readSearchFactsFreshness, refreshSearchFacts } from "./search-facts";
import { insertRows, toRows, type Stager, type StagingTable } from "./staging";

export const SCRYFALL_SOURCE = "scryfall";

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
} as const satisfies Record<string, StagingTable>;

interface TableSpec {
  label: string;
  target: string;
  key: string;
  staging: string;
  // Whether an update from the old row to the new gave it a finish it lacked.
  gainedFinish?: string;
}

const PRINTING_TABLE: TableSpec = {
  label: "printings",
  target: "card_printing",
  key: "scryfall_id",
  staging: SCRYFALL_STAGING.printings.name,
  gainedFinish: "NOT old.finishes @> new.finishes",
};

const SET_TABLE: TableSpec = {
  label: "sets",
  target: "card_set",
  key: "scryfall_id",
  staging: SCRYFALL_STAGING.sets.name,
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
  printings: TableCounts | null;
  sets: TableCounts;
  brakeOverridden?: BrakeShare[];
  keywords?: number;
  digitalKept?: number;
  setCodesUpdated?: number;
  gainedFinish?: number;
  types: Record<string, number>;
};

/** The ID of the newest card import that added a printing, or a finish to one. */
export function newestAddingRun(db: Db): Promise<number> {
  return newestSuccessWith(
    db,
    SCRYFALL_SOURCE,
    "$ ? (@.printings.added > 0 || @.gainedFinish > 0)",
  );
}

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
  sets: ScryfallSet[];
  typeCatalogs: TypeCatalogs;
  cardFile: PrintingTally | null;
}

export async function saveSnapshot(
  tx: Db,
  snapshot: ScryfallSnapshot,
  { allowMissing }: { allowMissing: boolean },
): Promise<ImportSave<ScryfallCounts>> {
  const beforeFresh = await readSearchFactsFreshness(tx);
  const { cardFile } = snapshot;
  await insertRows(
    tx,
    SCRYFALL_STAGING.sets,
    snapshot.sets.map((set) => [set.id, JSON.stringify(set)]),
  );
  const oddIds = (cardFile?.oddRecords ?? []).flatMap((odd) => (odd.id ? [odd.id] : []));
  if (cardFile) await keepSkippedPrintings(tx, oddIds);

  const brakeOverridden: BrakeShare[] = [];
  let gainedFinish = 0;
  const merge = async (spec: TableSpec) => {
    const counts = await mergeTable(tx, spec);
    gainedFinish += counts.gainedFinish;
    const share = { what: spec.label, wouldGo: counts.markedMissing, outOf: counts.present };
    brakeOverridden.push(
      ...safetyBrake([{ limit: BRAKE_LIMITS.scryfall, shares: [share] }], { allowMissing }),
    );
    const { added, changed, markedMissing, returned } = counts;
    return { added, changed, markedMissing, returned };
  };

  const sets = await merge(SET_TABLE);
  const printings = cardFile ? await merge(PRINTING_TABLE) : null;
  const mergedChanges = [sets, printings].some(
    (table) => table && Object.values(table).some(Boolean),
  );

  // Scryfall can publish new types even when the card file is unchanged.
  const rebuilt = cardFile ? [cardType, cardKeyword, digitalPrinting] : [cardType];
  const compare = mergedChanges
    ? []
    : rebuilt.map((table) => ({
        before: sql.identifier(`previous_${getTableName(table)}`),
        after: table,
      }));
  for (const { before, after } of compare) {
    await tx.execute(sql`CREATE TEMP TABLE ${before} ON COMMIT DROP AS TABLE ${after}`);
  }
  const rebuiltCounts = cardFile
    ? await rebuildFromPrintings(tx, {
        paperKeywords: cardFile.paperKeywords,
        digitalKeywords: cardFile.digitalKeywords,
        digitalPrintings: cardFile.digitalPrintings,
        oddIds,
      })
    : {};
  const setCodesUpdated = await takeCurrentSetCodes(tx);
  const counts = {
    sets,
    printings,
    ...rebuiltCounts,
    types: await replaceTypes(tx, snapshot.typeCatalogs),
    ...(setCodesUpdated > 0 && { setCodesUpdated }),
    ...(gainedFinish > 0 && { gainedFinish }),
    ...cardFile?.summary(),
    ...letThroughCounts(brakeOverridden),
  };
  await refreshCardNames(tx);
  let digitalChanged = false;
  let otherChanged = false;
  for (const { before, after } of compare) {
    const differences = await count(
      tx,
      sql`SELECT count(*) AS n FROM (
        (TABLE ${before} EXCEPT TABLE ${after}) UNION ALL
        (TABLE ${after} EXCEPT TABLE ${before})
      ) AS differences`,
    );
    if (differences > 0) {
      if (after === digitalPrinting) digitalChanged = true;
      else otherChanged = true;
    }
  }
  const factsNeedRefresh =
    mergedChanges || setCodesUpdated > 0 || digitalChanged || !beforeFresh.cards;
  if (factsNeedRefresh) {
    await refreshSearchFacts(tx);
  } else {
    await markSearchFactsFresh(tx, beforeFresh.prices ? ["cards", "prices"] : ["cards"]);
  }
  if (mergedChanges || setCodesUpdated > 0 || digitalChanged || otherChanged) {
    return { counts, refresh: "full" };
  }
  return { counts, refresh: null };
}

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
// staging table keeps a long one compressed and out of line, so a first load's insert
// was four times slower (LOC-200). Deleting no keys hands back the same bytes.
const STAGED_DATA = "s.data - '{}'::text[]";

async function mergeTable(
  db: Db,
  spec: TableSpec,
): Promise<TableCounts & { present: number; gainedFinish: number }> {
  const { target, key, staging } = spec;
  const keyMatch = `t.${key} = s.key`;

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

  if (spec === SET_TABLE) {
    await db.execute(
      sql.raw(`UPDATE card_set t SET former_codes = CASE WHEN t.code = ANY(t.former_codes)
         THEN t.former_codes ELSE array_append(t.former_codes, t.code) END,
         data = jsonb_set(t.data, '{code}', to_jsonb(t.scryfall_id::text))
       FROM ${staging} s
       WHERE ${keyMatch} AND t.code <> s.data->>'code'`),
    );
  }

  const [updated] = await rows<{ changed: number; gainedFinish: number }>(
    db,
    sql.raw(`WITH changed AS (
       UPDATE ${target} t SET data = ${STAGED_DATA}, updated_at = now()
       FROM ${staging} s
       WHERE ${keyMatch} AND t.data IS DISTINCT FROM s.data
       RETURNING ${spec.gainedFinish ?? "false"} AS gained)
     SELECT count(*)::int AS changed, count(*) FILTER (WHERE gained)::int AS "gainedFinish"
     FROM changed`),
  );
  const { changed, gainedFinish } = updated!;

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

  return { added, changed, markedMissing, returned, present, gainedFinish };
}

// A printing read from the card file has its set's current code already. One kept as stored,
// because the file is unchanged or its line is odd, takes it here.
async function takeCurrentSetCodes(db: Db): Promise<number> {
  const ofRenamedSet = (printing: typeof cardPrinting | typeof digitalPrinting) =>
    sql`${printing.setId} = ${cardSet.scryfallId} AND ${printing.setCode} <> ${cardSet.code}
      AND ${cardSet.missingSince} IS NULL`;
  const paper = await countChanged(
    db,
    sql`UPDATE ${cardPrinting}
      SET data = jsonb_set(${cardPrinting.data}, '{set}', to_jsonb(${cardSet.code})), updated_at = now()
      FROM ${cardSet}
      WHERE ${ofRenamedSet(cardPrinting)} AND ${cardPrinting.missingSince} IS NULL RETURNING 1`,
  );
  const digital = await countChanged(
    db,
    sql`UPDATE ${digitalPrinting} SET set_code = ${cardSet.code} FROM ${cardSet}
      WHERE ${ofRenamedSet(digitalPrinting)} RETURNING 1`,
  );
  return paper + digital;
}

export async function rebuildFromPrintings(
  db: Db,
  cardFile: Pick<PrintingTally, "digitalKeywords" | "digitalPrintings"> &
    Partial<Pick<PrintingTally, "paperKeywords">> & { oddIds: string[] },
): Promise<{ keywords: number; digitalKept: number }> {
  const { paperKeywords, digitalKeywords, oddIds } = cardFile;
  // A held paper printing's keywords are those its line listed, unless the line was odd
  // and its row kept as stored. Reading only those rows skips decompressing every
  // printing's data, 3.7 GB a run. With no `paperKeywords`, every held row is read.
  const rowsToRead = paperKeywords && inArray(cardPrinting.scryfallId, oddIds);
  // A kept digital-only row holds no keywords, so the list stays as stored for the night.
  const keepStored =
    oddIds.length > 0 &&
    (await count(
      db,
      sql`SELECT count(*) AS n FROM ${digitalPrinting} WHERE ${inArray(digitalPrinting.scryfallId, oddIds)}`,
    )) > 0;
  return {
    keywords: await rebuildKeywords(db, {
      keywords: [...(paperKeywords ?? []), ...digitalKeywords],
      rowsToRead,
      keepStored,
    }),
    digitalKept: await rebuildDigitalPrintings(db, cardFile.digitalPrintings, oddIds),
  };
}

async function rebuildKeywords(
  db: Db,
  {
    keywords,
    rowsToRead,
    keepStored,
  }: { keywords: string[]; rowsToRead: SQL | undefined; keepStored: boolean },
): Promise<number> {
  const listed = JSON.stringify([...new Set(keywords)]);
  const held = and(isNull(cardPrinting.missingSince), rowsToRead);
  if (!keepStored) await db.delete(cardKeyword);
  await db.execute(
    sql`INSERT INTO ${cardKeyword} (keyword)
      SELECT jsonb_array_elements_text(${cardPrinting.data}->'keywords') FROM ${cardPrinting}
      WHERE ${held}
      UNION
      SELECT jsonb_array_elements_text(${listed}::text::jsonb)
      ON CONFLICT (keyword) DO NOTHING`,
  );
  return count(db, sql`SELECT count(*) AS n FROM ${cardKeyword}`);
}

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
