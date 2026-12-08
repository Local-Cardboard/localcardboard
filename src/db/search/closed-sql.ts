// The SQL the search daemon's snapshot builder runs (decision 159), printed as JSON for
// `lcb-search build --closed-sql -`. Every closed-vocabulary term (is:, f:, r:, frame:,
// st:, layout:, cheapest: and the rest) and every derived printing column comes from the
// code SQL search runs, so the snapshot can't drift from it. Parameters are written into
// the SQL as untyped literals, the way postgres.js sends them, so Postgres reads each the
// same way it reads the search's own parameter.
import { getColumns, sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { cardName } from "@/db/card-names";
import { nameAsMatched, phraseCaseFolded } from "@/db/fold";
import { marketPrice, printingMarketPrice } from "@/db/prices";
import {
  cardKeyword,
  cardPrinting,
  cardSet,
  cardType,
  exactNamesOf,
  flavorNameOf,
  tag,
  tagging,
} from "@/db/schema";
import { cardKey, isShown } from "@/db/shown-printings";
import { hiddenTagIds } from "@/lib/hidden-tag-file";
import { readSearch, type Term } from "@/lib/search/reader";
import { canonicalValue, searchWords } from "@/lib/search/words";
import {
  cardTotals,
  everyGameTotals,
  paperPrintCount,
  paperSetCount,
  printCount,
  setCount,
} from "./card-printings";
import { defaultPrinting } from "./default-printing";
import { RESULT_KEYS, termCondition } from "./engine";
import { extraPrinting } from "./extras";
import { frontStat } from "./front-stats";
import { colourPlace } from "./order";
import { illustrationCount } from "./print-counts";
import { universesBeyond } from "./promo-types";
import { rarityPlace } from "./rarities";
import { heldAlone, setHasPrinting, squashedName } from "./set-lookup";
import { squashed } from "./tags";

// The words whose every value the snapshot holds as one bitset of printings.
const CLOSED_WORDS = [
  "is",
  "f",
  "banned",
  "restricted",
  "r",
  "game",
  "frame",
  "stamp",
  "st",
  "layout",
  "new",
  "cheapest",
] as const;
const ORDERED_COMPARISONS = [":", "!=", "<", "<=", ">", ">="];

const dialect = new PgDialect();

// A parameter as postgres.js sends it: strings, numbers and arrays untyped, so Postgres
// gives each the type its place in the query asks for.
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

function closedKey(word: string, comparison: string, canonical: string): string {
  return `${word}|${comparison === "=" ? ":" : comparison}|${canonical}`;
}

// Every value of every closed word, with each comparison it reads, once per meaning.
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

const flavor = flavorNameOf(cardPrinting);
const day = (date: SQL) => sql`(${date} - DATE '1970-01-01')`;
const elements = (json: SQL) =>
  sql`CASE WHEN jsonb_typeof(${json}) = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(${json})) END`;

// card_printing with its stored Scryfall card decompressed once a row: the columns below
// read `data` some twenty times, and each read decompressed it again (the printings query
// took 13.9 s that way and 5.9 s this way on 110,861 printings, Dec 7, 2026). Ordered by
// scryfall_id, which the query keeps, so the snapshot's printing order is the search's.
const onePrinting = sql.join(
  Object.values(getColumns(cardPrinting)).map((column) =>
    column.name === "data"
      ? sql`CASE WHEN jsonb_typeof(${column}) = 'object' THEN ${column} || '{}'::jsonb ELSE ${column} END AS data`
      : sql`${column}`,
  ),
  sql`, `,
);
const printingRows = sql`(SELECT ${onePrinting} FROM ${cardPrinting}
  ORDER BY ${cardPrinting.scryfallId} OFFSET 0) AS ${cardPrinting}`;

// One row a printing, in scryfall_id order: what search reads of it, as the columns the
// snapshot stores.
const printings = sql`SELECT ${cardPrinting.scryfallId} AS sid,
  ${cardPrinting.oracleId} IS NULL AS oracle_null, ${cardKey} AS card, (${isShown}) IS TRUE AS shown,
  ${cardPrinting.name} AS name,
  ${cardPrinting.setCode} AS set_code, ${cardPrinting.setId} AS set_id,
  ${cardPrinting.collectorNumber} AS collector_number,
  ${day(sql`${cardPrinting.releasedAt}`)} AS released_day,
  ${day(sql`COALESCE(${cardPrinting.previewedAt}, ${cardPrinting.releasedAt})`)} AS spoiled_day,
  extract(year FROM ${cardPrinting.releasedAt})::int AS year,
  ${cardPrinting.lang} AS lang, ${cardPrinting.promo} AS promo, ${cardPrinting.rarity} AS rarity,
  ${cardPrinting.edhrecRank} AS edhrec, ${cardPrinting.pennyRank} AS penny,
  (${rarityPlace(sql`${cardPrinting.rarity}`)})::int AS rarity_place,
  (${defaultPrinting}) IS TRUE AS is_default, (${universesBeyond}) AS ub,
  ${printingMarketPrice(cardPrinting.scryfallId)}::text AS price,
  ${marketPrice(cardPrinting.scryfallId, sql`'nonfoil'`)}::text AS price_nonfoil,
  ${marketPrice(cardPrinting.scryfallId, sql`'foil'`)}::text AS price_foil,
  ${marketPrice(cardPrinting.scryfallId, sql`'etched'`)}::text AS price_etched,
  ${cardPrinting.faceManaValue}[1]::text AS mv1,
  ${frontStat(cardPrinting.facePower)}::text AS power,
  ${frontStat(cardPrinting.faceToughness)}::text AS toughness,
  (${colourPlace})::int AS colour_place, ${RESULT_KEYS.art} AS art_key,
  (${extraPrinting}) IS TRUE AS extra,
  ${cardPrinting.typeLine} AS type_line,
  ${cardPrinting.faceOracleText} AS f_oracle, ${cardPrinting.faceFullOracleText} AS f_full,
  ${cardPrinting.faceTildeOracleText} AS f_tilde, ${cardPrinting.faceTildeFullOracleText} AS f_tilde_full,
  ${cardPrinting.faceFlavorText} AS f_flavor,
  coalesce(${cardPrinting.data}->'card_faces'->0->>'flavor_text', ${cardPrinting.data}->>'flavor_text') AS front_flavor,
  ${cardPrinting.layout} AS layout, ${cardPrinting.foldedKeywords} AS folded_keywords,
  ${cardPrinting.foldedArtist} AS folded_artist, ${cardPrinting.artistCount}::int AS artist_count,
  ${cardPrinting.watermarks} AS watermarks, ${cardPrinting.borderColor} AS border,
  ${cardPrinting.faceColors}::text[] AS face_colors,
  ${cardPrinting.colorIdentity}::int AS color_identity, ${cardPrinting.producedMana}::int AS produced_mana,
  ${cardPrinting.faceManaValue}::text[] AS f_mv, ${cardPrinting.facePower}::text[] AS f_pow,
  ${cardPrinting.faceToughness}::text[] AS f_tou, ${cardPrinting.faceLoyalty}::text[] AS f_loy,
  ${elements(sql`${cardPrinting.faceManaCost}`)} AS f_cost,
  ${elements(sql`${cardPrinting.games}`)} AS games,
  ${cardPrinting.illustrationIds} AS illus,
  ${exactNamesOf(cardPrinting)} AS exact_names,
  (${flavor.present}) AS flavor_present, ${flavor.folded} AS flavor_folded,
  ${nameAsMatched(sql`${cardPrinting.name}`)} AS name_matched,
  ${nameAsMatched(flavor.whole)} AS flavor_whole_matched,
  ${phraseCaseFolded(sql`${cardPrinting.name}`)} AS name_phrase,
  ${phraseCaseFolded(flavor.front)} AS flavor_front_phrase,
  ${cardPrinting.foldedName} AS folded_name
FROM ${printingRows} ORDER BY ${cardPrinting.scryfallId}`;

// The orders search sorts printings by, as dense ranks from 1: by name, by set and
// collector number, and by artist (null without one). Apart from the printings above, as
// a window over their wide rows sorted them three times.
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

const queries = {
  printingIds: sql`SELECT ${cardPrinting.scryfallId} AS sid FROM ${cardPrinting} ORDER BY 1`,
  printings,
  printingRanks,
  sets,
  printCounts: sql`SELECT counts.card, counts.total AS counts FROM ${everyGameCounts} AS counts`,
  illustrationCounts: sql`SELECT counts.card, counts.total::int AS illustrations
    FROM ${cardTotals(illustrationCount)} AS counts`,
  cardTypes: sql`SELECT DISTINCT ${cardType.lowered} AS value FROM ${cardType} ORDER BY 1`,
  keywords: sql`SELECT DISTINCT ${cardKeyword.folded} AS value FROM ${cardKeyword}
    WHERE ${cardKeyword.folded} <> '' ORDER BY 1`,
  tags: sql`SELECT ${tag.id} AS id, ${tag.kind} AS kind, ${tag.childIds} AS children,
    ARRAY(SELECT ${squashed(sql`name`)} FROM unnest(ARRAY[${tag.slug}, ${tag.label}] || ${tag.aliases}) AS name) AS names
  FROM ${tag} ORDER BY ${tag.id}`,
  taggings: sql`SELECT ${tagging.tagId} AS tag, ${tagging.oracleId} AS oracle,
    ${tagging.illustrationId} AS illustration FROM ${tagging}`,
  // card_name, the suggest view, with what its SQL orders by.
  cardNames: sql`SELECT ${cardName.cardKey} AS card, ${cardName.name} AS name, ${cardName.face} AS face,
    ${cardName.folded} AS folded, ${cardName.spaced} AS spaced, ${cardName.prior} AS prior,
    ${nameAsMatched(sql`${cardName.name}`)} AS name_matched,
    array_position(string_to_array(${cardName.name}, ' // '), ${cardName.face}) AS face_place,
    dense_rank() OVER (ORDER BY ${cardName.name}) AS name_rank,
    char_length(${cardName.name}) AS name_length, char_length(${cardName.face}) AS face_length,
    (${cardName.name} LIKE ${cardName.face} || ' // %') IS TRUE AS front
  FROM ${cardName} ORDER BY ${cardName.cardKey}::text, ${cardName.face}`,
};

// The plan `lcb-search build` reads. Hidden tags count as search counts them today; a
// change to the hidden-tag file needs a fresh build. lcb-search build reads Postgres's
// own TimeZone, which sets the day a search counts as today; this one is its fallback,
// should Postgres name none Intl knows.
export function snapshotPlan() {
  const context = { hiddenTags: hiddenTagIds(), area: undefined };
  return {
    version: 1,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Chicago",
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

if (import.meta.main) process.stdout.write(`${JSON.stringify(snapshotPlan())}\n`);
