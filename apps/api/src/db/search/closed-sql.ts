import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  cardKeyword,
  cardPrinting,
  cardSet,
  cardType,
  cardNameIndex,
  cardNameMwkey,
  cardNameVkey,
  cardNameVocab,
  tag,
  tagging,
} from "@/db/schema";
import { snapshotCardPricesQuery } from "@/db/prices";
import { cardKey, isShown } from "@/db/shown-printings";
import { snapshotShopsQuery, snapshotStockLinesQuery } from "@/db/stock";
import { hiddenTagIds } from "@/lib/hidden-tag-file";
import { MOST_FACES } from "@/lib/scryfall/shapes";
import { readSearch, type Term } from "@/lib/search/reader";
import { KEY_KIND } from "@/lib/search/suggest-keys";
import { canonicalValue, searchWords } from "@/lib/search/words";
import {
  cardTotals,
  everyGameTotals,
  paperPrintCount,
  paperSetCount,
  printCount,
  setCount,
} from "./card-printings";
import { defaultPrinting } from "./representative";
import { CLOSED_WORDS, closedKey } from "./daemon-ops";
import { termCondition } from "./engine";
import { extraPrinting } from "./extras";
import { frontStat, universesBeyond } from "./sql-helpers";
import { illustrationCount } from "./printing-words";
import { wordRarity } from "./suggest-candidates";
import { heldAlone, setHasPrinting, squashedName } from "./set-lookup";

const ORDERED_COMPARISONS = [":", "!=", "<", "<=", ">", ">="];

const dialect = new PgDialect();

// Sends strings, numbers, and arrays as untyped SQL literals (matching postgres.js) so
// Postgres infers each parameter's type from its place in the query.
function literal(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string" || typeof value === "number") {
    return dialect.escapeString(String(value));
  }
  if (Array.isArray(value)) {
    const items = value.map(arrayItem).join(",");
    return dialect.escapeString(`{${items}}`);
  }
  throw new Error(`a snapshot query has a ${typeof value} parameter`);
}

function arrayItem(value: unknown): string {
  if (value === null) return "NULL";
  if (typeof value !== "string" && typeof value !== "number") {
    throw new Error(`a snapshot query has a ${typeof value} in an array parameter`);
  }
  return `"${String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function text(query: SQL): string {
  const { sql: rendered } = query.toQuery({
    escapeName: (name: string) => dialect.escapeName(name),
    escapeParam: (_number: number, value: unknown) => literal(value),
    escapeString: (value: string) => dialect.escapeString(value),
    codecs: dialect.codecs,
  });
  return rendered;
}

function closedTerms(): { key: string; term: Term }[] {
  const terms = new Map<string, Term>();
  for (const word of CLOSED_WORDS) {
    const comparisons = word === "r" ? ORDERED_COMPARISONS : [":"];
    for (const value of Object.keys(searchWords[word]?.values ?? {})) {
      for (const comparison of comparisons) {
        const reading = readSearch(`${word}${comparison}${value}`);
        if (!reading.ok || reading.terms.length !== 1) continue;
        const term = reading.terms[0]!;
        if (term.treatment.kind !== "searched" || term.word !== word) continue;
        const canonical = canonicalValue(word, term.value);
        if (canonical === undefined) continue;
        const key = closedKey(word, term.comparison, canonical);
        if (!terms.has(key)) terms.set(key, term);
      }
    }
  }
  return [...terms].map(([key, term]) => ({ key, term }));
}

const day = (date: SQL) => sql`(${date} - DATE '1970-01-01')`;
const flavorPresent = sql`${cardPrinting.presentFields} @> ARRAY['flavor_name']::text[]`;
const faceFieldArray = (field: string) => {
  const items = Array.from({ length: MOST_FACES }, (_, number) => {
    const face = sql.raw(String(number));
    return sql`d.card_faces->${face}->>${sql.raw(`'${field}'`)}`;
  });
  return sql`ARRAY[${sql.join(items, sql`, `)}]`;
};
const sameFaceIllus = sql`CASE
  WHEN cardinality(${cardPrinting.illustrationIds}) = 1 AND ${cardPrinting.name} LIKE '% // %'
  THEN COALESCE(d.card_faces->0->>'illustration_id' = d.card_faces->1->>'illustration_id', false)
  ELSE false END`;

// Unordered single-detoast scan over card_printing. `lcb-search build` splits large tables
// across workers by appending a `ctid` heap-page range filter (`WHERE "card_printing"."ctid" ...`)
// and computes market prices, printing images JSON, JSONB array extraction, and name/flavor
// folding in Rust.
const printings = sql`SELECT ${cardPrinting.scryfallId} AS sid,
  ${cardPrinting.oracleId} IS NULL AS oracle_null, ${cardKey} AS card, (${isShown}) IS TRUE AS shown,
  ${cardPrinting.name} AS name,
  (d.image_uris->>'grid' IS NOT NULL) AS img_is_card,
  CASE WHEN d.image_uris->>'grid' IS NOT NULL THEN d.image_uris
    ELSE NULLIF(d.card_faces, 'null'::jsonb) END::text AS img_or_faces,
  ${cardPrinting.setCode} AS set_code, ${cardPrinting.setId} AS set_id,
  ${cardPrinting.collectorNumber} AS collector_number,
  ${day(sql`${cardPrinting.releasedAt}`)} AS released_day,
  ${day(sql`COALESCE(${cardPrinting.previewedAt}, ${cardPrinting.releasedAt})`)} AS spoiled_day,
  extract(year FROM ${cardPrinting.releasedAt})::int AS year,
  ${cardPrinting.lang} AS lang, ${cardPrinting.promo} AS promo, ${cardPrinting.rarity} AS rarity,
  ${cardPrinting.edhrecRank} AS edhrec, ${cardPrinting.pennyRank} AS penny,
  (${defaultPrinting}) IS TRUE AS is_default, (${universesBeyond}) AS ub,
  ${cardPrinting.finishes}::text AS finishes_json,
  ${cardPrinting.faceManaValue}[1]::text AS mv1,
  ${frontStat(cardPrinting.facePower)}::text AS power,
  ${frontStat(cardPrinting.faceToughness)}::text AS toughness,
  ${sameFaceIllus} AS same_face_illus,
  (${extraPrinting}) IS TRUE AS extra,
  ${cardPrinting.typeLine} AS type_line,
  ${cardPrinting.faceOracleText} AS f_oracle, ${cardPrinting.faceFullOracleText} AS f_full,
  ${cardPrinting.faceTildeOracleText} AS f_tilde, ${cardPrinting.faceTildeFullOracleText} AS f_tilde_full,
  ${cardPrinting.faceFlavorText} AS f_flavor,
  coalesce(d.card_faces->0->>'flavor_text', d.flavor_text) AS front_flavor,
  ${cardPrinting.layout} AS layout, ${cardPrinting.foldedKeywords} AS folded_keywords,
  ${cardPrinting.foldedArtist} AS folded_artist, ${cardPrinting.artistCount}::int AS artist_count,
  ${cardPrinting.watermarks} AS watermarks, ${cardPrinting.borderColor} AS border,
  ${cardPrinting.faceColors} AS face_colors,
  ${cardPrinting.colorIdentity}::int AS color_identity, ${cardPrinting.producedMana}::int AS produced_mana,
  ${cardPrinting.faceManaValue}::text[] AS f_mv, ${cardPrinting.facePower}::text[] AS f_pow,
  ${cardPrinting.faceToughness}::text[] AS f_tou, ${cardPrinting.faceLoyalty}::text[] AS f_loy,
  ${cardPrinting.faceManaCost}::text AS f_cost_json,
  ${cardPrinting.permanentManaCost}::text AS f_perm_cost_json,
  ${cardPrinting.games}::text AS games_json,
  ${cardPrinting.illustrationIds} AS illus,
  (${flavorPresent}) AS flavor_present,
  d.flavor_name AS own_flavor_name,
  CASE WHEN jsonb_typeof(d.card_faces) = 'array'
    AND (${flavorPresent} OR d.card_faces->0 ? 'flavor_name')
    THEN ${faceFieldArray("flavor_name")} END AS face_flavor_names,
  CASE WHEN ${cardPrinting.name} LIKE '% // % // %' AND jsonb_typeof(d.card_faces) = 'array'
    THEN ${faceFieldArray("name")} END AS face_names,
  ${cardPrinting.foldedName} AS folded_name
FROM ${cardPrinting}
CROSS JOIN LATERAL jsonb_to_record(${cardPrinting.data}) AS d(
  image_uris jsonb,
  card_faces jsonb,
  flavor_text text,
  flavor_name text
)`;

const printingRanks = sql`SELECT ${cardPrinting.scryfallId} AS sid,
  dense_rank() OVER (ORDER BY ${cardPrinting.foldedName} COLLATE "C", ${cardPrinting.name} COLLATE "C") AS name_rank,
  dense_rank() OVER (ORDER BY ${cardPrinting.setCode} COLLATE "C", ${cardPrinting.collectorDigits},
    ${cardPrinting.collectorPlain} COLLATE "C", ${cardPrinting.collectorNumber} COLLATE "C") AS setnum_rank,
  CASE WHEN ${cardPrinting.foldedArtist} IS NOT NULL THEN
    dense_rank() OVER (ORDER BY ${cardPrinting.foldedArtist} COLLATE "C") END AS artist_rank
FROM ${cardPrinting}`;

const promoSet = sql`${cardSet.setType} = 'promo'`;
const promoLike = sql`(${promoSet} OR NOT ${setHasPrinting(cardSet, sql`NOT ${cardPrinting.promo}`)})`;
const sets = sql`SELECT ${cardSet.scryfallId} AS id, ${cardSet.code} AS code, ${cardSet.name} AS name,
  ${squashedName(cardSet)} AS squashed, ${cardSet.setType} AS set_type,
  ${day(sql`${cardSet.releasedAt}`)} AS released_day, ${cardSet.blockCode} AS block_code,
  ${cardSet.parentSetCode} AS parent, ${cardSet.missingSince} IS NULL AS current,
  (${heldAlone(cardSet)}) IS TRUE AS held_alone, (${promoSet}) IS TRUE AS promo,
  (${promoLike}) IS TRUE AS promo_like
FROM ${cardSet} ORDER BY ${cardSet.code}, ${cardSet.scryfallId}`;

const everyGameCounts = everyGameTotals(
  sql`ARRAY[${printCount}, ${paperPrintCount}, ${setCount}, ${paperSetCount}]::int[]`,
);

// Rows in the card name index, which a word's rarity counts against.
const indexRows = sql`(SELECT max(row_id) + 1 FROM ${cardNameIndex})`;
// The daemon reads acronyms from each name, so it skips their keys.
const firstAcronymKey = sql.raw((BigInt(KEY_KIND.acronym) << 56n).toString());

const queries = {
  printingIds: sql`SELECT ${cardPrinting.scryfallId} AS sid FROM ${cardPrinting} ORDER BY 1`,
  printings,
  cardPrices: snapshotCardPricesQuery,
  printingRanks,
  sets,
  printCounts: sql`SELECT counts.card, counts.total AS counts FROM ${everyGameCounts} AS counts`,
  illustrationCounts: sql`SELECT counts.card, counts.total::int AS illustrations
    FROM ${cardTotals(illustrationCount)} AS counts`,
  cardTypes: sql`SELECT DISTINCT ${cardType.lowered} AS value FROM ${cardType} ORDER BY 1`,
  keywords: sql`SELECT DISTINCT ${cardKeyword.folded} AS value FROM ${cardKeyword}
    WHERE ${cardKeyword.folded} <> '' ORDER BY 1`,
  tags: sql`SELECT ${tag.id} AS id, ${tag.kind} AS kind, ${tag.childIds} AS children,
    ${tag.squashedNames} AS names
  FROM ${tag} ORDER BY ${tag.id}`,
  taggings: sql`SELECT ${tagging.tagId} AS tag, ${tagging.oracleId} AS oracle,
    ${tagging.illustrationId} AS illustration FROM ${tagging}`,
  cardNames: sql`SELECT i.row_id, i.card_key AS card, i.name, i.face, i.folded, i.spaced,
    i.name_matched, i.prior, i.named_rank, i.row_kind::int, i.face_place::int,
    i.face_length::int, i.is_front, i.sets::int, i.game_changer, i.word_count::int,
    i.the_stripped, i.acronyms
  FROM ${cardNameIndex} AS i ORDER BY i.row_id`,
  nameWords: sql`SELECT v.word_id, v.word, v.first_count, v.first_min_prior, v.row_ids,
    ${wordRarity(sql`v.doc_freq`, indexRows)} AS rarity
  FROM ${cardNameVocab} AS v ORDER BY v.word_id`,
  nameWordKeys: sql`SELECT k.k, k.word_ids FROM ${cardNameVkey} AS k ORDER BY k.k`,
  nameKeys: sql`SELECT k.k, k.row_ids FROM ${cardNameMwkey} AS k
    WHERE k.k < ${firstAcronymKey} ORDER BY k.k`,
  shops: snapshotShopsQuery,
  lines: snapshotStockLinesQuery,
};

export function snapshotPlan() {
  const context = { hiddenTags: hiddenTagIds(), area: undefined };
  return {
    version: 1,
    fallbackTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Chicago",
    hiddenTags: context.hiddenTags,
    queries: Object.fromEntries(
      Object.entries(queries).map(([name, query]) => [name, text(query)]),
    ),
    terms: closedTerms().map(({ key, term }) => ({
      key,
      sql: text(termCondition(term, "printing", context)),
    })),
  };
}

export function stockPlan() {
  return { version: 1, shops: text(snapshotShopsQuery), lines: text(snapshotStockLinesQuery) };
}

if (import.meta.main) process.stdout.write(`${JSON.stringify(snapshotPlan())}\n`);
