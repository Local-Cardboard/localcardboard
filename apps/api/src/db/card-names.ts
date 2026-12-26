import { getColumns, sql } from "drizzle-orm";
import { integer, pgMaterializedView, text, uuid, type PgTable } from "drizzle-orm/pg-core";
import {
  indexRows,
  keyHalves,
  KeyPostings,
  nameKeys,
  ROW_KIND,
  vocabOf,
  wordKeys,
  type IndexRow,
  type NameSource,
  type VocabRow,
} from "@/lib/search/suggest-keys";
import { foldName, nameAsMatchedText, nameAsSpaced } from "./fold";
import { rows, type Db } from "./query";
import {
  cardNameIndex,
  cardNameMwkey,
  cardNameVkey,
  cardNameVocab,
  cardPrinting,
  flavorNameOf,
} from "./schema";
import { extraPrinting } from "./search/extras";
import { cardKey, isShown } from "./shown-printings";
import { copyEscapeValue, copyFor, type CopyLines } from "./staging";

const FACE_JOIN = " // ";

// A printing's name with each face once: a reversible card repeats its card's name on
// both sides, so Sol Ring // Sol Ring is Sol Ring (LOC-80).
const facesOnce = sql`(SELECT string_agg(face, ${sql.raw(`'${FACE_JOIN}'`)} ORDER BY place)
  FROM (SELECT face, min(place) AS place
    FROM unnest(string_to_array(${cardPrinting.name}, ${sql.raw(`'${FACE_JOIN}'`)})) WITH ORDINALITY AS f(face, place)
    GROUP BY face) AS faces)`;

// A card Commander bans for its strength has no EDHREC rank, since EDHREC ranks only the
// cards Commander allows: Dockside Extortionist, Mana Crypt and Jeweled Lotus. It ranks
// first instead. One banned in Vintage too is banned for what it is, such as an ante or
// Conspiracy card, and stays unranked.
const bannedForStrength = sql`(${cardPrinting.legalities}->>'commander' = 'banned'
  AND ${cardPrinting.legalities}->>'vintage' IN ('legal', 'restricted'))`;

export const cardName = pgMaterializedView("card_name", {
  cardKey: uuid("card_key").notNull(),
  name: text().notNull(),
  face: text().notNull(),
  folded: text().notNull(),
  spaced: text().notNull(),
  prior: integer(),
}).as(sql`
  WITH printing AS (
    SELECT ${cardKey} AS card_key, ${facesOnce} AS name, ${cardPrinting.edhrecRank} AS rank,
      ${bannedForStrength} AS banned
    FROM ${cardPrinting}
    WHERE ${isShown} AND NOT ${extraPrinting}
  ), card AS (
    SELECT card_key, mode() WITHIN GROUP (ORDER BY name) AS name,
      COALESCE(min(rank), CASE WHEN bool_or(banned) THEN 0 END) AS prior
    FROM printing GROUP BY card_key
  )
  SELECT card_key, name, face, ${foldName(sql`face`)} AS folded, ${nameAsSpaced(sql`face`)} AS spaced, prior
  FROM card, LATERAL (
    SELECT unnest(string_to_array(name, ${sql.raw(`'${FACE_JOIN}'`)})) UNION SELECT name
  ) AS faces(face)`);

// Bump when what the index holds changes, so db:migrate builds it again. Add a migration
// too, even an empty one, or the dev updater never asks for db:migrate (deploy/dev/sync.sh).
export const CARD_NAME_INDEX_VERSION = 2;

export async function refreshCardNames(db: Db, copy?: CopyLines | null): Promise<void> {
  await db.execute(sql`REFRESH MATERIALIZED VIEW CONCURRENTLY ${cardName}`);
  await rebuildCardNameIndex(db, copy);
}

const shown = sql`${isShown} AND NOT ${extraPrinting}`;
const flavor = flavorNameOf(cardPrinting);
const cardFaces = sql`jsonb_array_elements(NULLIF(${cardPrinting.data}->'card_faces', 'null'::jsonb))`;
const printedNamePresent = sql`${cardPrinting.presentFields} @> ARRAY['printed_name']::text[]`;
const printedName = sql`${cardPrinting.data}->>'printed_name'`;
const foldedPrinted = foldName(printedName);
const foldedAlias = foldName(sql`alias`);
const aliasSpaced = nameAsSpaced(sql`alias`);
// Literals, not parameters: Postgres can't always tell a parameter's type.
const KIND = {
  card: sql.raw(String(ROW_KIND.card)),
  face: sql.raw(String(ROW_KIND.face)),
  flavorName: sql.raw(String(ROW_KIND.flavorName)),
  printedName: sql.raw(String(ROW_KIND.printedName)),
};

// An English printing's printed name is another name, as on a Universes Within card. A
// name folding to under two letters, as a Japanese one does, is left out. COLLATE "C"
// sorts by code point, as the search daemon does.
const nameSources = sql`
  WITH card_stats AS (
    SELECT ${cardKey} AS card_key, count(DISTINCT ${cardPrinting.setCode})::int AS sets,
      bool_or(${cardPrinting.gameChanger}) AS game_changer,
      bool_or(${cardPrinting.typeLine} LIKE 'Basic %Land%') AS basic_land
    FROM ${cardPrinting} WHERE ${shown} GROUP BY card_key
  ), other_name AS (
    SELECT ${cardKey} AS card_key, ${flavor.whole} AS alias, ${KIND.flavorName} AS row_kind
    FROM ${cardPrinting} WHERE ${shown} AND ${flavor.present}
    UNION
    SELECT ${cardKey}, face->>'flavor_name', ${KIND.flavorName}
    FROM ${cardPrinting}, ${cardFaces} AS face
    WHERE ${shown} AND ${flavor.present} AND face->>'flavor_name' <> ''
    UNION
    SELECT ${cardKey}, ${printedName}, ${KIND.printedName}
    FROM ${cardPrinting}
    WHERE ${shown} AND ${printedNamePresent} AND ${cardPrinting.lang} = 'en'
      AND ${printedName} <> '' AND ${foldedPrinted} <> ${cardPrinting.foldedName}
  ), folded_other_name AS (
    SELECT card_key, alias, row_kind, ${foldedAlias} AS folded FROM other_name
  ), source AS (
    SELECT card_key, name, face, folded, spaced, prior,
      CASE WHEN face = name THEN ${KIND.card} ELSE ${KIND.face} END AS row_kind,
      CASE WHEN position(${FACE_JOIN} IN name) = 0 THEN CASE WHEN face = name THEN 1 END
        ELSE array_position(string_to_array(name, ${FACE_JOIN}), face) END AS face_place,
      CASE WHEN position(${FACE_JOIN} IN name) = 0 THEN false
        ELSE starts_with(name, face || ${FACE_JOIN}) END AS is_front
    FROM ${cardName}
    UNION ALL
    SELECT card_key, card.name, other.alias, other.folded, ${aliasSpaced},
      card.prior, other.row_kind, NULL, false
    FROM folded_other_name AS other JOIN ${cardName} AS card USING (card_key)
    WHERE card.face = card.name AND length(other.folded) >= 2
      AND NOT EXISTS (SELECT FROM ${cardName} AS own
        WHERE own.card_key = other.card_key AND own.folded = other.folded)
  )
  SELECT card_key AS "cardKey", name, face, folded, spaced,
    prior, basic_land AS "basicLand", row_kind AS "rowKind", face_place AS "facePlace",
    is_front AS "isFront", sets, game_changer AS "gameChanger"
  FROM source JOIN card_stats USING (card_key)
  ORDER BY row_kind >= ${KIND.flavorName},
    CASE WHEN row_kind >= ${KIND.flavorName} THEN row_kind END,
    CASE WHEN row_kind >= ${KIND.flavorName} THEN name END COLLATE "C",
    card_key, face COLLATE "C"`;

type RawNameSource = Omit<NameSource, "nameMatched">;

interface StoredIndexRow extends IndexRow {
  indexVersion: number;
}

const ROWS_PER_INSERT = 2000;
const KEYS_PER_UNNEST = 10_000;
const IDS_PER_DELETE = 20_000;
const COPY_CHUNK_BYTES = 64 * 1024;
const DIFF_CHANGE_RATIO_LIMIT = 0.25;
const MWKEY_DIFF_LIMIT = 55_000;

const INDEX_COLUMNS = [
  "row_id",
  "card_key",
  "name",
  "face",
  "folded",
  "spaced",
  "name_matched",
  "prior",
  "named_rank",
  "row_kind",
  "face_place",
  "name_length",
  "face_length",
  "is_front",
  "sets",
  "game_changer",
  "the_stripped",
  "acronyms",
  "first_char_mask",
  "word_count",
  "index_version",
] as const;

const VOCAB_COLUMNS = [
  "word_id",
  "word",
  "doc_freq",
  "first_count",
  "first_min_prior",
  "row_ids",
] as const;

// DELETE (or diff UPDATE/DELETE), never TRUNCATE, so a suggestion reading the tables
// meanwhile sees the old index and never waits.
export async function rebuildCardNameIndex(db: Db, copy?: CopyLines | null): Promise<void> {
  await db.transaction(async (tx) => {
    // An import has only just stored the printings, so Postgres can think there are none. With
    // nested loops it would then group them all again for each name, which can take over an hour.
    await tx.execute(sql`SET LOCAL enable_nestloop = off`);
    const rawSources = await rows<RawNameSource>(tx, nameSources);
    await tx.execute(sql`SET LOCAL enable_nestloop TO DEFAULT`);

    const newIndex = indexRows(
      rawSources.map((source) => ({
        ...source,
        nameMatched: nameAsMatchedText(
          source.rowKind < ROW_KIND.flavorName ? source.name : source.face,
        ),
      })),
    );
    const writer = copy === undefined ? copyFor(tx) : (copy ?? undefined);

    const oldIndex = await rows<StoredIndexRow>(
      tx,
      sql`SELECT row_id AS "rowId", card_key AS "cardKey", name, face, folded, spaced,
          name_matched AS "nameMatched", prior, named_rank AS "namedRank",
          row_kind AS "rowKind", face_place AS "facePlace", name_length AS "nameLength",
          face_length AS "faceLength", is_front AS "isFront", sets,
          game_changer AS "gameChanger", the_stripped AS "theStripped", acronyms,
          first_char_mask AS "firstCharMask", word_count AS "wordCount",
          index_version AS "indexVersion"
        FROM ${cardNameIndex}
        ORDER BY ${cardNameIndex.rowId}`,
    );

    // Cold empty tables, empty target, or non-dense existing row_ids -> full rebuild.
    if (oldIndex.length === 0 || newIndex.length === 0 || !isDenseRowIds(oldIndex)) {
      oldIndex.length = 0;
      await fullRebuild(tx, newIndex, writer);
      return;
    }

    const minLen = Math.min(oldIndex.length, newIndex.length);
    const changedRows: IndexRow[] = [];
    const deleteRowIds: number[] = [];
    const mwkeyDirtyOld: StoredIndexRow[] = [];
    const mwkeyDirtyNew: IndexRow[] = [];

    for (let i = 0; i < minLen; i++) {
      const oldRow = oldIndex[i]!;
      const nextRow = newIndex[i]!;
      if (!indexRowEqual(oldRow, nextRow)) {
        changedRows.push(nextRow);
        deleteRowIds.push(i);
        if (!mwkeyFieldsEqual(oldRow, nextRow)) {
          mwkeyDirtyOld.push(oldRow);
          mwkeyDirtyNew.push(nextRow);
        }
      }
    }
    for (let i = minLen; i < newIndex.length; i++) {
      const nextRow = newIndex[i]!;
      changedRows.push(nextRow);
      mwkeyDirtyNew.push(nextRow);
    }
    for (let i = minLen; i < oldIndex.length; i++) {
      deleteRowIds.push(i);
      mwkeyDirtyOld.push(oldIndex[i]!);
    }
    const oldLength = oldIndex.length;
    // Release the full oldIndex snapshot before writing or reading card_name_vocab.
    oldIndex.length = 0;

    // Case B: zero changes -> early exit with 0 writes, 0 WAL, 0 dead tuples.
    if (changedRows.length === 0 && deleteRowIds.length === 0) return;

    // Case A2: large shift (>= 25% of rows) -> DELETE + single-pass sorted COPY.
    const changedTotal = changedRows.length + Math.max(0, oldLength - newIndex.length);
    const maxLen = Math.max(oldLength, newIndex.length);
    if (changedTotal / maxLen >= DIFF_CHANGE_RATIO_LIMIT) {
      changedRows.length = 0;
      deleteRowIds.length = 0;
      mwkeyDirtyOld.length = 0;
      mwkeyDirtyNew.length = 0;
      await fullRebuild(tx, newIndex, writer);
      return;
    }

    // Case A1: small shift -> diff-only updates.
    // Delete changed/removed row_ids before inserting replacements to avoid named_rank UNIQUE conflicts.
    await deleteIntIds(tx, cardNameIndex, cardNameIndex.rowId.name, deleteRowIds);
    if (changedRows.length > 0) await writeIndexRows(tx, changedRows, writer);

    await diffUpdateVocabAndVkey(tx, newIndex, writer);
    await diffUpdateMwkey(tx, newIndex, mwkeyDirtyOld, mwkeyDirtyNew, writer);
  });
}

async function fullRebuild(
  tx: Db,
  index: IndexRow[],
  writer: CopyLines | undefined,
): Promise<void> {
  for (const table of [cardNameIndex, cardNameVocab, cardNameVkey, cardNameMwkey]) {
    await tx.execute(sql`DELETE FROM ${table}`);
  }
  if (index.length === 0) return;
  await writeIndexRows(tx, index, writer);
  {
    const vocab = vocabOf(index);
    await writeVocabRows(tx, vocab, writer);
    await writeWordKeys(tx, vocab, writer);
  }
  await writeNameKeys(tx, index, writer);
}

async function diffUpdateVocabAndVkey(
  tx: Db,
  newIndex: IndexRow[],
  writer: CopyLines | undefined,
): Promise<void> {
  const newVocab = vocabOf(newIndex);
  const oldVocab = await rows<VocabRow>(
    tx,
    sql`SELECT word_id AS "wordId", word, doc_freq AS "docFreq",
        first_count AS "firstCount", first_min_prior AS "firstMinPrior",
        row_ids AS "rowIds"
      FROM ${cardNameVocab}
      ORDER BY ${cardNameVocab.wordId}`,
  );
  const wordsChanged =
    oldVocab.length !== newVocab.length ||
    oldVocab.some((old, i) => old.wordId !== i || old.word !== newVocab[i]!.word);

  if (wordsChanged) {
    await tx.execute(sql`DELETE FROM ${cardNameVocab}`);
    if (newVocab.length > 0) await writeVocabRows(tx, newVocab, writer);
    await tx.execute(sql`DELETE FROM ${cardNameVkey}`);
    if (newVocab.length > 0) await writeWordKeys(tx, newVocab, writer);
    return;
  }

  // Vocabulary words and their dense word_ids are unchanged, so card_name_vkey is untouched.
  const changedVocab: VocabRow[] = [];
  for (let i = 0; i < newVocab.length; i++) {
    const oldRow = oldVocab[i]!;
    const nextRow = newVocab[i]!;
    if (
      oldRow.docFreq !== nextRow.docFreq ||
      oldRow.firstCount !== nextRow.firstCount ||
      oldRow.firstMinPrior !== nextRow.firstMinPrior ||
      !intArraysEqual(oldRow.rowIds, nextRow.rowIds)
    ) {
      changedVocab.push(nextRow);
    }
  }
  for (let start = 0; start < changedVocab.length; start += ROWS_PER_INSERT) {
    const batch = changedVocab.slice(start, start + ROWS_PER_INSERT);
    const wordIds = pgArray(batch.map((r) => r.wordId));
    const docFreqs = pgArray(batch.map((r) => r.docFreq));
    const firstCounts = pgArray(batch.map((r) => r.firstCount));
    const firstMinPriors = pgArray(batch.map((r) => r.firstMinPrior));
    const rowIdArrays = pgQuotedArray(batch.map((r) => pgArray(r.rowIds)));
    await tx.execute(sql`UPDATE ${cardNameVocab} AS target
      SET doc_freq = u.doc_freq,
          first_count = u.first_count,
          first_min_prior = u.first_min_prior,
          row_ids = u.row_ids::int[]
      FROM unnest(
        ${wordIds}::text::int[],
        ${docFreqs}::text::int[],
        ${firstCounts}::text::int[],
        ${firstMinPriors}::text::int[],
        ${rowIdArrays}::text::text[]
      ) AS u(word_id, doc_freq, first_count, first_min_prior, row_ids)
      WHERE target.word_id = u.word_id`);
  }
}

async function diffUpdateMwkey(
  tx: Db,
  newIndex: IndexRow[],
  dirtyOld: StoredIndexRow[],
  dirtyNew: IndexRow[],
  writer: CopyLines | undefined,
): Promise<void> {
  if (dirtyOld.length === 0 && dirtyNew.length === 0) return;

  const dirtyLows = new Set<number>();
  const dirtyMap = new Map<bigint, number[]>();
  const markDirty = (row: { folded: string; spaced: string; acronyms: string[] }) => {
    nameKeys(row, (kind, text) => {
      const { high, low } = keyHalves(kind, text);
      dirtyLows.add(low);
      const key = (BigInt(high) << 32n) | BigInt(low);
      if (!dirtyMap.has(key)) dirtyMap.set(key, []);
    });
  };
  for (const row of dirtyOld) markDirty(row);
  for (const row of dirtyNew) markDirty(row);

  if (dirtyMap.size >= MWKEY_DIFF_LIMIT) {
    await tx.execute(sql`DELETE FROM ${cardNameMwkey}`);
    await writeNameKeys(tx, newIndex, writer);
    return;
  }

  // Visiting rows in ascending namedRank order builds each dirty key's row_ids already
  // sorted by popularity and deduplicated in O(1).
  const byRank = new Array<IndexRow>(newIndex.length);
  for (const row of newIndex) byRank[row.namedRank] = row;
  for (let rank = 0; rank < byRank.length; rank++) {
    const row = byRank[rank]!;
    nameKeys(row, (kind, text) => {
      const { high, low } = keyHalves(kind, text);
      if (!dirtyLows.has(low)) return;
      const list = dirtyMap.get((BigInt(high) << 32n) | BigInt(low));
      if (list && (list.length === 0 || list[list.length - 1] !== row.rowId)) {
        list.push(row.rowId);
      }
    });
  }

  const deletedKeys: string[] = [];
  const upsertEntries: [bigint, number[]][] = [];
  for (const [key, ids] of dirtyMap) {
    if (ids.length === 0) deletedKeys.push(key.toString());
    else upsertEntries.push([key, ids]);
  }
  upsertEntries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  for (let start = 0; start < deletedKeys.length; start += IDS_PER_DELETE) {
    const batch = pgArray(deletedKeys.slice(start, start + IDS_PER_DELETE));
    await tx.execute(sql`DELETE FROM ${cardNameMwkey} WHERE k = ANY(${batch}::text::bigint[])`);
  }

  for (let start = 0; start < upsertEntries.length; start += KEYS_PER_UNNEST) {
    const batch = upsertEntries.slice(start, start + KEYS_PER_UNNEST);
    const keyList = pgArray(batch.map(([k]) => k.toString()));
    const idArrays = pgQuotedArray(batch.map(([, ids]) => pgArray(ids)));
    await tx.execute(sql`INSERT INTO ${cardNameMwkey} (k, row_ids)
      SELECT k, ids::int[]
      FROM unnest(${keyList}::text::bigint[], ${idArrays}::text::text[]) AS pair(k, ids)
      ON CONFLICT (k) DO UPDATE
      SET row_ids = EXCLUDED.row_ids
      WHERE ${cardNameMwkey.rowIds} IS DISTINCT FROM EXCLUDED.row_ids`);
  }
}

function isDenseRowIds(stored: StoredIndexRow[]): boolean {
  for (let i = 0; i < stored.length; i++) {
    if (stored[i]!.rowId !== i) return false;
  }
  return true;
}

function indexRowEqual(old: StoredIndexRow, next: IndexRow): boolean {
  return (
    old.indexVersion === CARD_NAME_INDEX_VERSION &&
    old.cardKey === next.cardKey &&
    old.name === next.name &&
    old.face === next.face &&
    old.folded === next.folded &&
    old.spaced === next.spaced &&
    old.nameMatched === next.nameMatched &&
    old.prior === next.prior &&
    old.namedRank === next.namedRank &&
    old.rowKind === next.rowKind &&
    old.facePlace === next.facePlace &&
    old.nameLength === next.nameLength &&
    old.faceLength === next.faceLength &&
    old.isFront === next.isFront &&
    old.sets === next.sets &&
    old.gameChanger === next.gameChanger &&
    old.theStripped === next.theStripped &&
    old.firstCharMask === next.firstCharMask &&
    old.wordCount === next.wordCount &&
    stringArraysEqual(old.acronyms, next.acronyms)
  );
}

function mwkeyFieldsEqual(old: StoredIndexRow, next: IndexRow): boolean {
  return (
    old.namedRank === next.namedRank &&
    old.folded === next.folded &&
    old.spaced === next.spaced &&
    stringArraysEqual(old.acronyms, next.acronyms)
  );
}

function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function intArraysEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function pgArray(values: readonly (string | number)[]): string {
  return `{${values.join(",")}}`;
}

function pgQuotedArray(values: readonly string[]): string {
  const quoted = values.map((v) => `"${v}"`);
  return `{${quoted.join(",")}}`;
}

async function deleteIntIds(tx: Db, table: PgTable, column: string, ids: number[]): Promise<void> {
  const col = sql.identifier(column);
  for (let start = 0; start < ids.length; start += IDS_PER_DELETE) {
    const batch = pgArray(ids.slice(start, start + IDS_PER_DELETE));
    await tx.execute(sql`DELETE FROM ${table} WHERE ${col} = ANY(${batch}::text::int[])`);
  }
}

function pgTextArrayCopyField(items: readonly string[]): string {
  if (items.length === 0) return "{}";
  const escaped = items.map((item) => `"${item.replace(/[\\"]/g, "\\$&")}"`);
  return copyEscapeValue(`{${escaped.join(",")}}`);
}

function* indexCopyChunks(all: readonly IndexRow[]): Generator<string> {
  let chunk = "";
  for (const row of all) {
    chunk +=
      `${row.rowId}\t${row.cardKey}\t${copyEscapeValue(row.name)}\t${copyEscapeValue(row.face)}\t` +
      `${row.folded}\t${row.spaced}\t${copyEscapeValue(row.nameMatched)}\t` +
      `${row.prior === null ? "\\N" : row.prior}\t${row.namedRank}\t${row.rowKind}\t` +
      `${row.facePlace === null ? "\\N" : row.facePlace}\t${row.nameLength}\t${row.faceLength}\t` +
      `${row.isFront ? "t" : "f"}\t${row.sets}\t${row.gameChanger ? "t" : "f"}\t` +
      `${row.theStripped === null ? "\\N" : copyEscapeValue(row.theStripped)}\t` +
      `${pgTextArrayCopyField(row.acronyms)}\t${row.firstCharMask}\t${row.wordCount}\t` +
      `${CARD_NAME_INDEX_VERSION}\n`;
    if (chunk.length >= COPY_CHUNK_BYTES) {
      yield chunk;
      chunk = "";
    }
  }
  if (chunk.length > 0) yield chunk;
}

function* vocabCopyChunks(vocab: readonly VocabRow[]): Generator<string> {
  let chunk = "";
  for (const row of vocab) {
    chunk +=
      `${row.wordId}\t${copyEscapeValue(row.word)}\t${row.docFreq}\t` +
      `${row.firstCount}\t${row.firstMinPrior}\t{${row.rowIds.join(",")}}\n`;
    if (chunk.length >= COPY_CHUNK_BYTES) {
      yield chunk;
      chunk = "";
    }
  }
  if (chunk.length > 0) yield chunk;
}

function* keyCopyChunks(groups: Iterable<{ key: string; idsLiteral: string }>): Generator<string> {
  let chunk = "";
  for (const { key, idsLiteral } of groups) {
    chunk += `${key}\t${idsLiteral}\n`;
    if (chunk.length >= COPY_CHUNK_BYTES) {
      yield chunk;
      chunk = "";
    }
  }
  if (chunk.length > 0) yield chunk;
}

async function writeIndexRows(
  tx: Db,
  all: IndexRow[],
  writer: CopyLines | undefined,
): Promise<void> {
  if (writer) {
    await writer("card_name_index", INDEX_COLUMNS, indexCopyChunks(all));
    return;
  }
  await insertAsJson(tx, cardNameIndex, all, { indexVersion: CARD_NAME_INDEX_VERSION });
}

async function writeVocabRows(
  tx: Db,
  vocab: VocabRow[],
  writer: CopyLines | undefined,
): Promise<void> {
  if (writer) {
    await writer("card_name_vocab", VOCAB_COLUMNS, vocabCopyChunks(vocab));
    return;
  }
  await insertAsJson(tx, cardNameVocab, vocab);
}

async function writeWordKeys(
  tx: Db,
  vocab: VocabRow[],
  writer: CopyLines | undefined,
): Promise<void> {
  const postings = new KeyPostings(false);
  for (const { wordId, word } of vocab) {
    wordKeys(word, (kind, text) => postings.add(kind, text, wordId));
  }
  await writePartitionedKeys(tx, cardNameVkey, "card_name_vkey", "word_ids", postings, writer);
}

async function writeNameKeys(
  tx: Db,
  index: IndexRow[],
  writer: CopyLines | undefined,
): Promise<void> {
  const postings = new KeyPostings(true);
  for (const row of index) {
    nameKeys(row, (kind, text) => postings.add(kind, text, row.rowId, row.namedRank));
  }
  await writePartitionedKeys(tx, cardNameMwkey, "card_name_mwkey", "row_ids", postings, writer);
}

// Streams pre-grouped, deduplicated keys in ascending k order via COPY when available,
// falling back to driver-agnostic batched unnest on PGlite and non-node-postgres callers.
async function writePartitionedKeys(
  tx: Db,
  table: typeof cardNameVkey | typeof cardNameMwkey,
  tableName: "card_name_vkey" | "card_name_mwkey",
  listColumn: "word_ids" | "row_ids",
  postings: KeyPostings,
  writer: CopyLines | undefined,
): Promise<void> {
  if (writer) {
    await writer(tableName, ["k", listColumn], keyCopyChunks(postings.sortedGroups()));
    return;
  }
  const columns = sql`${sql.identifier("k")}, ${sql.identifier(listColumn)}`;
  let keys: string[] = [];
  let ids: string[] = [];
  const flush = async () => {
    if (keys.length === 0) return;
    const keyList = pgArray(keys);
    const idArrays = pgQuotedArray(ids);
    await tx.execute(sql`INSERT INTO ${table} (${columns})
      SELECT k, ids::int[]
      FROM unnest(${keyList}::text::bigint[], ${idArrays}::text::text[]) AS pair(k, ids)`);
    keys = [];
    ids = [];
  };
  for (const { key, idsLiteral } of postings.sortedGroups()) {
    keys.push(key);
    ids.push(idsLiteral);
    if (keys.length >= KEYS_PER_UNNEST) await flush();
  }
  await flush();
}

async function insertAsJson(
  tx: Db,
  table: PgTable,
  all: object[],
  shared: object = {},
): Promise<void> {
  const columns = Object.entries(getColumns(table));
  const names = sql.join(
    columns.map(([, column]) => sql.identifier(column.name)),
    sql`, `,
  );
  const fields = sql.join(
    columns.map(([key]) => sql.identifier(key)),
    sql`, `,
  );
  const types = sql.join(
    columns.map(([key, column]) => {
      const type = sql.raw(column.getSQLType() + "[]".repeat(column.dimensions ?? 0));
      return sql`${sql.identifier(key)} ${type}`;
    }),
    sql`, `,
  );
  for (let start = 0; start < all.length; start += ROWS_PER_INSERT) {
    const batch = all.slice(start, start + ROWS_PER_INSERT).map((row) => ({ ...row, ...shared }));
    const json = JSON.stringify(batch);
    await tx.execute(sql`INSERT INTO ${table} (${names})
      SELECT ${fields} FROM jsonb_to_recordset(${json}::text::jsonb) AS row (${types})`);
  }
}
