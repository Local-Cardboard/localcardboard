import { getColumns, sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { nameAsMatched, phraseCaseFolded } from "@/db/fold";
import { joinableMarketPrice } from "@/db/prices";
import {
  cardKeyword,
  cardPrinting,
  cardSet,
  cardType,
  cardNameIndex,
  cardNameMwkey,
  cardNameVkey,
  cardNameVocab,
  digitalPrinting,
  exactNamesOf,
  flavorNameOf,
  tag,
  tagging,
} from "@/db/schema";
import { cardKey, cardKeyOf, printingImagesJson, isShown } from "@/db/shown-printings";
import { snapshotShopsQuery, snapshotStockLinesQuery } from "@/db/stock";
import { hiddenTagIds } from "@/lib/hidden-tag-file";
import { landLists } from "@/lib/land-list-file";
import { readSearch, type Term } from "@/lib/search/reader";
import { KEY_KIND } from "@/lib/search/suggest-keys";
import { canonicalValue, promoKinds, searchWords } from "@/lib/search/words";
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
import { RESULT_KEYS, termCondition } from "./engine";
import { extraPrinting } from "./extras";
import { frontStat, rarityPlace, universesBeyond } from "./sql-helpers";
import { colourPlace } from "./order";
import { illustrationCount } from "./printing-words";
import { scryfallPreview } from "./printing-nicknames";
import { wordRarity } from "./suggest-candidates";
import { squashedName } from "./set-lookup";

const ORDERED_COMPARISONS = [":", "!=", "<", "<=", ">", ">="];

// Closed-term keys that searchd's builder computes directly in Rust from columns already
// streamed in `printings` (plus `sets` and `landLists`), avoiding 18 SQL full-table scans.
// Any key not listed here falls back to SQL evaluation in `Task::Closed`.
const NATIVE_IS_WORDS = new Set([
  // Layout & face words
  "split",
  "flip",
  "transform",
  "meld",
  "leveler",
  "adventure",
  "class",
  "prepare",
  "augmentation",
  "reversible",
  "token",
  "artseries",
  "planar",
  "mdfc",
  "dfc",
  "doublesided",
  "meldpart",
  "meldresult",
  // Type rules
  "spell",
  "permanent",
  "historic",
  "party",
  "outlaw",
  // Card shapes
  "bear",
  "vanilla",
  "hybrid",
  "phyrexian",
  "frenchvanilla",
  "modal",
  "etb",
  "companion",
  // Set types & card-level properties
  "alchemy",
  "masterpiece",
  "memorabilia",
  "funny",
  "related",
  "unique",
  // Present fields
  "indicator",
  "watermark",
  "multiverseid",
  "arenaid",
  "mtgoid",
  "tcgplayer",
  "cardmarket",
  "illustration",
  "artist",
  "flavor",
  "flavorname",
  "localizedname",
  "printedtext",
  "back",
  "lights",
  "stamp",
  // Flags & finishes
  "gamechanger",
  "reserved",
  "booster",
  "promo",
  "spotlight",
  "digital",
  "contentwarning",
  "paperart",
  "default",
  "atypical",
  "extra",
  "reprint",
  "firstprint",
  "full",
  "hires",
  "textless",
  "oversized",
  "variation",
  "foil",
  "nonfoil",
  "etched",
  // Promo kinds & special foils
  ...Object.keys(promoKinds),
  "universesbeyond",
  "notuniversesbeyond",
  "glossy",
  "surgefoil",
  "galaxyfoil",
  "fracturefoil",
  "ff",
  "fbb",
  "scryfallpreview",
  // Frame & border words
  "new",
  "old",
  "modern",
  "future",
  "futureshifted",
  "colorshifted",
  "tombstone",
  "showcase",
  "extended",
  "timeshifted",
  "borderless",
  // Commander roles
  "commander",
  "brawler",
  "duelcommander",
  "oathbreaker",
  "partner",
]);

function isNativeClosedKey(key: string, landNicknames: ReadonlySet<string>): boolean {
  const [word, , value] = key.split("|");
  if (!word || !value) return false;
  if (word === "is") return NATIVE_IS_WORDS.has(value) || landNicknames.has(value);
  return (
    word === "f" ||
    word === "banned" ||
    word === "restricted" ||
    word === "r" ||
    word === "game" ||
    word === "frame" ||
    word === "stamp" ||
    word === "st" ||
    word === "layout" ||
    word === "new" ||
    word === "cheapest"
  );
}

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

const flavor = flavorNameOf(cardPrinting);
const day = (date: SQL) => sql`(${date} - DATE '1970-01-01')`;
const elements = (json: SQL) =>
  sql`CASE WHEN jsonb_typeof(${json}) = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(${json})) END`;

// Decompresses card_printing.data once per row instead of about 20 times. OFFSET 0 is an
// optimization fence that keeps scryfall_id order.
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

const STANDARD_BACK = "0aeebaf5-8c7d-4636-9e82-8c27447861f7";

// Pre-aggregates card_price once per printing instead of 6 correlated card_price_pkey
// lookups per printing (~390x fewer buffer hits).
function buildPrintingsQuery(range?: { printingWhere: SQL; priceWhere: SQL }): SQL {
  const rowsQuery = range
    ? sql`(SELECT ${onePrinting} FROM ${cardPrinting}
        WHERE ${range.printingWhere} ORDER BY ${cardPrinting.scryfallId} OFFSET 0) AS ${cardPrinting}`
    : printingRows;
  const market = joinableMarketPrice(cardPrinting, range ? { where: range.priceWhere } : {});

  return sql`SELECT ${cardPrinting.scryfallId} AS sid,
  ${cardPrinting.oracleId} IS NULL AS oracle_null, ${cardKey} AS card, (${isShown}) IS TRUE AS shown,
  ${cardPrinting.name} AS name,
  ${printingImagesJson}::text AS printing_images,
  ${cardPrinting.setCode} AS set_code, ${cardPrinting.setId} AS set_id,
  ${cardPrinting.collectorNumber} AS collector_number,
  ${day(sql`${cardPrinting.releasedAt}`)} AS released_day,
  ${day(sql`COALESCE(${cardPrinting.previewedAt}, ${cardPrinting.releasedAt})`)} AS spoiled_day,
  extract(year FROM ${cardPrinting.releasedAt})::int AS year,
  ${cardPrinting.lang} AS lang, ${cardPrinting.promo} AS promo, ${cardPrinting.rarity} AS rarity,
  ${cardPrinting.edhrecRank} AS edhrec, ${cardPrinting.pennyRank} AS penny,
  (${rarityPlace(sql`${cardPrinting.rarity}`)})::int AS rarity_place,
  (${defaultPrinting}) IS TRUE AS is_default, (${universesBeyond}) AS ub,
  (${market.price})::text AS price,
  (${market.byFinish.nonfoil})::text AS price_nonfoil,
  (${market.byFinish.foil})::text AS price_foil,
  (${market.byFinish.etched})::text AS price_etched,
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
  ${elements(sql`${cardPrinting.permanentManaCost}`)} AS f_perm_cost,
  ${elements(sql`${cardPrinting.games}`)} AS games,
  ${cardPrinting.illustrationIds} AS illus,
  ${exactNamesOf(cardPrinting)} AS exact_names,
  (${flavor.present}) AS flavor_present, ${flavor.folded} AS flavor_folded,
  ${nameAsMatched(sql`${cardPrinting.name}`)} AS name_matched,
  ${nameAsMatched(flavor.whole)} AS flavor_whole_matched,
  ${phraseCaseFolded(sql`${cardPrinting.name}`)} AS name_phrase,
  ${phraseCaseFolded(flavor.front)} AS flavor_front_phrase,
  ${cardPrinting.foldedName} AS folded_name,
  ${cardPrinting.frame} AS frame,
  ${cardPrinting.securityStamp} AS security_stamp,
  ${cardPrinting.meldRole} AS meld_role,
  ${cardPrinting.faceLayouts}::text AS face_layouts,
  ${cardPrinting.frameEffects}::text AS frame_effects,
  ${cardPrinting.promoTypes}::text AS promo_types,
  ${cardPrinting.presentFields} AS present_fields,
  ${cardPrinting.legalities}::text AS legalities,
  (
    (${cardPrinting.gameChanger})::int
    | ((${cardPrinting.reserved})::int << 1)
    | ((${cardPrinting.booster})::int << 2)
    | ((${cardPrinting.storySpotlight})::int << 3)
    | ((${cardPrinting.reprint})::int << 4)
    | ((${cardPrinting.fullArt})::int << 5)
    | ((${cardPrinting.highresImage})::int << 6)
    | ((${cardPrinting.textless})::int << 7)
    | ((${cardPrinting.oversized})::int << 8)
    | ((${cardPrinting.variation})::int << 9)
    | (COALESCE(${cardPrinting.cardBackId} <> ${STANDARD_BACK}::uuid, false)::int << 10)
    | ((${scryfallPreview})::int << 11)
    | ((${cardPrinting.finishes} ? 'foil')::int << 12)
    | ((${cardPrinting.finishes} ? 'nonfoil')::int << 13)
    | ((${cardPrinting.finishes} ? 'etched')::int << 14)
    | ((CASE WHEN cardinality(${cardPrinting.faceFlavorText}) = 0 THEN false
        WHEN cardinality(${cardPrinting.faceFullOracleText}) <> 1 OR ${cardPrinting.name} LIKE '% // %'
          THEN (COALESCE(${cardPrinting.data}->'card_faces'->0, ${cardPrinting.data})->>'flavor_text') IS NOT NULL
        ELSE ${cardPrinting.faceFlavorText}[1] IS NOT NULL END)::int << 15)
  ) AS flags
FROM ${rowsQuery} LEFT JOIN ${market.prices} ORDER BY ${cardPrinting.scryfallId}`;
}

const printings = buildPrintingsQuery();
// Sharded printings query for --jobs > 1: searchd substitutes __LO__ and __HI__ with validated
// scryfall_id UUIDs so each worker streams its primary-key range in parallel.
const printingsRange = buildPrintingsQuery({
  printingWhere: sql`${cardPrinting.scryfallId} >= '__LO__'::uuid AND ${cardPrinting.scryfallId} <= '__HI__'::uuid`,
  priceWhere: sql`scryfall_id >= '__LO__'::uuid AND scryfall_id <= '__HI__'::uuid`,
});

const printingRanks = sql`SELECT ${cardPrinting.scryfallId} AS sid,
  dense_rank() OVER (ORDER BY ${cardPrinting.foldedName} COLLATE "C", ${cardPrinting.name} COLLATE "C") AS name_rank,
  dense_rank() OVER (ORDER BY ${cardPrinting.setCode} COLLATE "C", ${cardPrinting.collectorDigits},
    ${cardPrinting.collectorPlain} COLLATE "C", ${cardPrinting.collectorNumber} COLLATE "C") AS setnum_rank,
  CASE WHEN ${cardPrinting.foldedArtist} IS NOT NULL THEN
    dense_rank() OVER (ORDER BY ${cardPrinting.foldedArtist} COLLATE "C") END AS artist_rank
FROM ${cardPrinting}`;

const promoSet = sql`${cardSet.setType} = 'promo'`;
const sets = sql`WITH code_holders AS (
    SELECT code, count(DISTINCT scryfall_id) AS holder_count
    FROM (
      SELECT ${cardSet.scryfallId} AS scryfall_id, ${cardSet.code} AS code FROM ${cardSet}
      UNION ALL
      SELECT ${cardSet.scryfallId}, unnest(${cardSet.formerCodes}) FROM ${cardSet}
        WHERE cardinality(${cardSet.formerCodes}) > 0
    ) AS holder
    GROUP BY code
  ), sets_held AS (
    SELECT ${cardSet.scryfallId} AS id, ${cardSet.code} AS code, ${cardSet.name} AS name,
      ${squashedName(cardSet)} AS squashed, ${cardSet.setType} AS set_type,
      ${day(sql`${cardSet.releasedAt}`)} AS released_day, ${cardSet.blockCode} AS block_code,
      ${cardSet.parentSetCode} AS parent, ${cardSet.missingSince} IS NULL AS current,
      (code_holders.holder_count = 1) AS held_alone,
      (${promoSet}) IS TRUE AS promo
    FROM ${cardSet}
    JOIN code_holders ON code_holders.code = ${cardSet.code}
  )
  SELECT s.id, s.code, s.name, s.squashed, s.set_type, s.released_day, s.block_code, s.parent,
    s.current, s.held_alone, s.promo,
    (s.promo OR NOT (
      EXISTS (SELECT FROM ${cardPrinting} WHERE ${cardPrinting.setId} = s.id AND ${isShown} AND NOT ${cardPrinting.promo})
      OR (s.held_alone AND EXISTS (SELECT FROM ${cardPrinting}
        WHERE ${cardPrinting.setId} IS NULL AND ${cardPrinting.setCode} = s.code AND ${isShown} AND NOT ${cardPrinting.promo}))
    )) IS TRUE AS promo_like
  FROM sets_held AS s
  ORDER BY s.code, s.id`;

const everyGameCounts = everyGameTotals(
  sql`ARRAY[${printCount}, ${paperPrintCount}, ${setCount}, ${paperSetCount}]::int[]`,
);

// Rows in the card name index, which a word's rarity counts against.
const indexRows = sql`(SELECT max(row_id) + 1 FROM ${cardNameIndex})`;
// The daemon reads acronyms from each name, so it skips their keys.
const firstAcronymKey = sql.raw((BigInt(KEY_KIND.acronym) << 56n).toString());

const digitalCard = cardKeyOf(digitalPrinting.oracleId, digitalPrinting.scryfallId);

const queries = {
  printingIds: sql`SELECT ${cardPrinting.scryfallId} AS sid FROM ${cardPrinting} ORDER BY 1`,
  printings,
  printingRanks,
  sets,
  printCounts: sql`SELECT counts.card, counts.total AS counts FROM ${everyGameCounts} AS counts`,
  illustrationCounts: sql`SELECT counts.card, counts.total::int AS illustrations
    FROM ${cardTotals(illustrationCount)} AS counts`,
  digitalPrintings: sql`SELECT ${digitalCard} AS card, ${digitalPrinting.setCode} AS set_code,
    ${digitalPrinting.setId} AS set_id
  FROM ${digitalPrinting} WHERE NOT ${digitalPrinting.variation}`,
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
  const lists = landLists();
  const landNicknames = new Set(lists.map(({ nickname }) => nickname));
  return {
    version: 1,
    fallbackTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Chicago",
    hiddenTags: context.hiddenTags,
    landLists: Object.fromEntries(lists.map(({ nickname, names }) => [nickname, names])),
    queries: Object.fromEntries(
      Object.entries(queries).map(([name, query]) => [name, text(query)]),
    ),
    terms: closedTerms().map(({ key, term }) => ({
      key,
      sql: text(termCondition(term, "printing", context)),
      ...(isNativeClosedKey(key, landNicknames) && { native: true }),
    })),
    // Emitted after `queries` and `terms` so callers spying on SQL.toQuery order stay aligned.
    printingsRange: text(printingsRange),
  };
}

export function stockPlan() {
  return { version: 1, shops: text(snapshotShopsQuery), lines: text(snapshotStockLinesQuery) };
}

if (import.meta.main) process.stdout.write(`${JSON.stringify(snapshotPlan())}\n`);
