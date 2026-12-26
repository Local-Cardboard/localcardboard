import { getColumns, sql } from "drizzle-orm";
import { integer, pgMaterializedView, text, uuid, type PgTable } from "drizzle-orm/pg-core";
import {
  indexRows,
  KeyPostings,
  nameKeys,
  ROW_KIND,
  vocabOf,
  wordKeys,
  type IndexRow,
  type NameSource,
  type VocabRow,
} from "@/lib/search/suggest-keys";
import { foldName, nameAsMatched, nameAsSpaced } from "./fold";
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

export async function refreshCardNames(db: Db): Promise<void> {
  await db.execute(sql`REFRESH MATERIALIZED VIEW CONCURRENTLY ${cardName}`);
  await rebuildCardNameIndex(db);
}

const shown = sql`${isShown} AND NOT ${extraPrinting}`;
const flavor = flavorNameOf(cardPrinting);
const cardFaces = sql`jsonb_array_elements(NULLIF(${cardPrinting.data}->'card_faces', 'null'::jsonb))`;
const printedName = sql`${cardPrinting.data}->>'printed_name'`;
const printedNamePresent = sql`${cardPrinting.presentFields} @> ARRAY['printed_name']::text[]`;
const foldedPrinted = foldName(printedName);
const foldedAlias = foldName(sql`alias`);
const aliasMatched = nameAsMatched(sql`alias`);
const aliasSpaced = nameAsSpaced(sql`alias`);
const cardMatched = nameAsMatched(sql`name`);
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
    WHERE ${shown} AND ${printedNamePresent} AND ${cardPrinting.lang} = 'en' AND ${printedName} <> ''
      AND ${foldedPrinted} <> ${cardPrinting.foldedName}
  ), folded_other_name AS (
    SELECT card_key, alias, row_kind, ${foldedAlias} AS folded FROM other_name
  ), source AS (
    SELECT card_key, name, face, folded, spaced, ${cardMatched} AS name_matched, prior,
      CASE WHEN face = name THEN ${KIND.card} ELSE ${KIND.face} END AS row_kind,
      array_position(string_to_array(name, ${FACE_JOIN}), face) AS face_place,
      starts_with(name, face || ${FACE_JOIN}) AS is_front
    FROM ${cardName}
    UNION ALL
    SELECT card_key, card.name, other.alias, other.folded, ${aliasSpaced}, ${aliasMatched},
      card.prior, other.row_kind, NULL, false
    FROM folded_other_name AS other JOIN ${cardName} AS card USING (card_key)
    WHERE card.face = card.name AND length(other.folded) >= 2
      AND NOT EXISTS (SELECT FROM ${cardName} AS own
        WHERE own.card_key = other.card_key AND own.folded = other.folded)
  )
  SELECT card_key AS "cardKey", name, face, folded, spaced, name_matched AS "nameMatched",
    prior, basic_land AS "basicLand", row_kind AS "rowKind", face_place AS "facePlace",
    is_front AS "isFront", sets, game_changer AS "gameChanger"
  FROM source JOIN card_stats USING (card_key)
  ORDER BY row_kind >= ${KIND.flavorName},
    CASE WHEN row_kind >= ${KIND.flavorName} THEN row_kind END,
    CASE WHEN row_kind >= ${KIND.flavorName} THEN name END COLLATE "C",
    card_key, face COLLATE "C"`;

const ROWS_PER_INSERT = 2000;
const KEYS_PER_INSERT = 50_000;

// DELETE, not TRUNCATE, so a suggestion reading the tables meanwhile sees the old index
// and never waits.
export async function rebuildCardNameIndex(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    // An import has only just stored the printings, so Postgres can think there are none. With
    // nested loops it would then group them all again for each name, which can take over an hour.
    await tx.execute(sql`SET LOCAL enable_nestloop = off`);
    const index = indexRows(await rows<NameSource>(tx, nameSources));
    await tx.execute(sql`SET LOCAL enable_nestloop TO DEFAULT`);
    for (const table of [cardNameIndex, cardNameVocab, cardNameVkey, cardNameMwkey]) {
      await tx.execute(sql`DELETE FROM ${table}`);
    }
    await insertAsJson(tx, cardNameIndex, index, { indexVersion: CARD_NAME_INDEX_VERSION });
    const vocab = vocabOf(index);
    await insertAsJson(tx, cardNameVocab, vocab);
    await insertKeys(tx, cardNameVkey, wordPostings(vocab));
    await insertKeys(tx, cardNameMwkey, namePostings(index));
  });
}

function wordPostings(vocab: VocabRow[]): KeyPostings {
  const postings = new KeyPostings();
  for (const { wordId, word } of vocab) {
    wordKeys(word, (kind, text) => postings.add(kind, text, wordId));
  }
  return postings;
}

function namePostings(index: IndexRow[]): KeyPostings {
  const postings = new KeyPostings();
  for (const row of index) {
    nameKeys(row, (kind, text) => postings.add(kind, text, row.rowId, row.namedRank));
  }
  return postings;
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

// A JavaScript number can't hold a 64-bit key, so keys go as text for ::bigint.
async function insertKeys(
  tx: Db,
  table: typeof cardNameVkey | typeof cardNameMwkey,
  postings: KeyPostings,
): Promise<void> {
  const list = "wordIds" in table ? table.wordIds : table.rowIds;
  const columns = sql`${sql.identifier(table.k.name)}, ${sql.identifier(list.name)}`;
  for (const { keys, ids, ranks } of postings.parts(KEYS_PER_INSERT)) {
    const keyList = `{${keys.join(",")}}`;
    const idList = `{${ids.join(",")}}`;
    const rankList = `{${ranks.join(",")}}`;
    await tx.execute(sql`INSERT INTO ${table} (${columns})
      SELECT k, array_agg(id ORDER BY rank, id) FROM (
        SELECT DISTINCT k, id, rank
        FROM unnest(${keyList}::text::bigint[], ${idList}::text::int[], ${rankList}::text::int[])
          AS pair (k, id, rank)
      ) AS pairs
      GROUP BY k`);
  }
}
