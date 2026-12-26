import { sql, type SQL } from "drizzle-orm";
import { isDistance, isOnEarth, type Area } from "@/db/geography";
import { joinableMarketPrice, printingMarketPrice } from "@/db/prices";
import {
  causeWithCode,
  isTimedOut,
  readsBefore,
  readSnapshot,
  rows,
  type Db,
  type TimedRead,
} from "@/db/query";
import { cardPrinting } from "@/db/schema";
import {
  cardKey,
  readShownPrinting,
  shownPrintingJson,
  type ShownPrinting,
} from "@/db/shown-printings";
import { stockCoverage, stockCoverageCounts } from "@/db/stock";
import type { StockCoverage } from "@/lib/contract";
import { hiddenTagIds } from "@/lib/hidden-tag-file";
import type { Group, Part, SearchReading, Span, Term } from "@/lib/search/reader";
import { asNameWord, canonicalValue, readsNoNumber, type Treatment } from "@/lib/search/words";
import { cardWords } from "./card-words";
import {
  hasFittingCopy,
  joinHasFittingCopy,
  joinShownShops,
  matchingAndFitting,
  readShops,
  shownShops,
  shownShopsJson,
  type FittingSearch,
  type SearchShop,
} from "./copies";
import { copyWords, isSelectiveCopyTerm } from "./copy-words";
import { searchWithDaemon } from "./daemon-search";
import { extrasCheck, extrasCondition } from "./extras";
import { isWords } from "./is-words";
import { nameWords, requiresNameFragment, suggestCorrection, type DidYouMean } from "./names";
import { resultOrder, type ResultOrder } from "./order";
import { printingNicknameWords } from "./printing-nicknames";
import { printingWords } from "./printing-words";
import { readText, searchedPart, timedOut, warningsFor } from "./refusals";
import { picksByDefault, picksByMarketPrice, representativeOrder } from "./representative";
import { setWords } from "./sets";
import { termPattern } from "./sql-helpers";
import { cardTaggings, isNarrowArtTag, isNarrowFunctionTag, tagWords } from "./tags";
import { textWords } from "./text";
import {
  KEPT_TERM_WARNINGS,
  NEEDS_A_COPY,
  type CopyCondition,
  type KeptTermWarning,
  type SearchContext,
  type WordGroup,
} from "./word-group";

export interface SearchRequest {
  text: string;
  area?: Area;
  page?: number;
  pageSize?: number;
  hiddenTags?: readonly string[];
  includeUnstocked?: boolean;
}

export interface SearchCard extends ShownPrinting {
  printing: ShownPrinting["printing"];
  inStock: boolean;
  shops: SearchShop[];
}

export interface SearchWarning {
  text: string;
  kind: Exclude<Treatment["kind"], "searched"> | "skipped" | KeptTermWarning;
  reason: string;
  span: Span;
}

export function isKeptWarning({ kind }: SearchWarning): boolean {
  return KEPT_TERM_WARNINGS.some((kept) => kept === kind);
}

type Refusal =
  | "too-long"
  | "nul-character"
  | "empty"
  | "all-ignored"
  | "option-in-brackets"
  | "unpaired-bracket"
  | "timed-out";

export type SearchResult =
  | {
      ok: true;
      cards: SearchCard[];
      coverage: StockCoverage;
      total: number;
      leftOut: number;
      page: number;
      pageSize: number;
      warnings: SearchWarning[];
      didYouMean?: DidYouMean;
    }
  | { ok: false; refusal: Refusal; message: string; warnings: SearchWarning[] };

export function lastPage({ total, pageSize }: { total: number; pageSize: number }): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

const DEFAULT_PAGE_SIZE = 175;

export const TIME_LIMIT_MS = 5_000;

export function search(db: Db, request: SearchRequest): Promise<SearchResult> {
  return searchWithTimeLimit(db, request, TIME_LIMIT_MS);
}

export async function searchWithTimeLimit<Refused = never>(
  db: Db,
  request: SearchRequest,
  timeLimitMs: number,
  beforePostgres?: () => Refused | undefined,
): Promise<SearchResult | Refused> {
  const deadline = performance.now() + timeLimitMs;
  const read = readsBefore(db, deadline);
  const { text, area, page = 1, pageSize = DEFAULT_PAGE_SIZE, includeUnstocked } = request;
  const context: SearchContext = { hiddenTags: request.hiddenTags ?? hiddenTagIds(), area };
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1) {
    throw new RangeError(`page ${page} of ${pageSize} cards isn't a page`);
  }
  if (area && !isOnEarth(area.place)) {
    const { lat, lng } = area.place;
    throw new RangeError(`a search area around ${lat},${lng} isn't on the earth`);
  }
  if (area && !isDistance(area.miles)) {
    throw new RangeError(`a search area of ${area.miles} miles isn't an area`);
  }
  const asked = { text, area, page, pageSize, includeUnstocked };
  const fromDaemon = await searchWithDaemon(db, asked, context.hiddenTags, deadline);
  if (fromDaemon) return fromDaemon;

  const refused = beforePostgres?.();
  if (refused !== undefined) return refused;

  const typed = readText(text);
  if (!("reading" in typed)) return typed;
  const kept: SearchWarning[] = [];
  const lookUp = async (step: TimedRead) => {
    const prepared = await prepareSearch(step, typed, context, kept);
    if (!prepared.ok) return { prepared, found: undefined };
    const {
      printing,
      printingCanMatch,
      selectiveCopy,
      pair,
      preference,
      order,
      displayOptions,
      extras,
    } = prepared;
    const fitting = {
      printing: pair && !printingCanMatch ? undefined : printing,
      pair,
      selectiveCopy,
      extras,
      area,
      result: prepared.result,
      orderColumns: order.printingColumns,
    };
    const found = await findCards(step, {
      fitting,
      unique: displayOptions.unique,
      includeUnstocked: Boolean(includeUnstocked) || displayOptions.unstockedShown,
      preference,
      order,
      page,
      pageSize,
    });
    return { prepared, found };
  };
  try {
    // A shop or tag can change between the checks and the cards. Keep those reads on
    // one snapshot. Searches with no catalogue checks still need only one statement.
    const checksTables = typed.reading.terms.some((term) => {
      if (term.treatment.kind !== "searched") return false;
      return (
        groupKeptWarnings[term.word] ||
        (term.form !== "regex" && termChecks(term, context).length > 0)
      );
    });
    const { prepared, found } = checksTables
      ? await readSnapshot(db, deadline, lookUp)
      : await lookUp(read);
    if (!found) return prepared;
    const didYouMean = foundNothing(found)
      ? await suggestionIfInTime(
          read,
          prepared.reading.root!,
          prepared.extras,
          text,
          prepared.defaultExtras,
        )
      : undefined;
    return {
      ok: true,
      ...found,
      page,
      pageSize,
      warnings: prepared.warnings,
      ...(didYouMean && { didYouMean }),
    };
  } catch (error) {
    if (!isTimedOut(error)) throw error;
    return timedOut(warningsFor(typed.reading, kept));
  }
}

export function prepareSqlSearch(read: TimedRead, text: string, context: SearchContext) {
  return prepareSearch(read, readText(text), context);
}

async function prepareSearch(
  read: TimedRead,
  typed: ReturnType<typeof readText>,
  context: SearchContext,
  kept: SearchWarning[] = [],
) {
  if (!("reading" in typed)) return typed;
  const { reading, displayOptions } = typed;
  try {
    await markIgnoredTerms(read, reading, context);
    await collectKeptWarnings(read, reading, context, kept);
    const warnings = warningsFor(reading, kept);
    const filter = searchedPart(reading, displayOptions, warnings);
    if ("ok" in filter) return filter;
    const order = resultOrder(
      displayOptions.order,
      displayOptions.direction,
      displayOptions.unique,
    );
    const preference = displayOptions.prefer ?? order.pick;

    const narrowedByName = requiresNameFragment(filter) || Boolean(context.oneCard);
    const narrowTags =
      !narrowedByName && !context.oneCard ? await findNarrowTags(read, filter, context) : undefined;
    const match: SearchContext = {
      ...context,
      narrowedByName,
      ...(narrowTags?.art && { narrowArtTags: narrowTags.art }),
      ...(narrowTags?.fn && { narrowFunctionTags: narrowTags.fn }),
    };
    const extraTerms = displayOptions.extrasShown ? true : extrasCheck(filter);
    const defaultExtras = extraTerms !== true && extraTerms.length === 0;
    const extras = displayOptions.extrasShown
      ? sql`true`
      : extrasCondition(filter, match.narrowedByName);
    const printing = condition(filter, "printing", match);
    const pair = hasCopyWord(filter) ? condition(filter, "pair", match) : undefined;
    const printingCanMatch = pair ? printingTruth(filter).t : true;
    const selectiveCopy = pair ? hasSelectiveCopyFilter(filter) : false;
    return {
      ok: true as const,
      printing,
      printingCanMatch,
      selectiveCopy,
      pair,
      result: resultKey(displayOptions.unique),
      preference,
      order,
      displayOptions,
      reading,
      extras,
      defaultExtras,
      taggings: cardTaggings(reading.terms, context),
      warnings,
    };
  } catch (error) {
    if (!isTimedOut(error)) throw error;
    return timedOut(warningsFor(reading, kept));
  }
}

function foundNothing({ total, leftOut }: { total: number; leftOut: number }): boolean {
  return total === 0 && leftOut === 0;
}

async function suggestionIfInTime(
  read: TimedRead,
  typed: Part,
  extras: SQL,
  text: string,
  defaultExtras: boolean,
): Promise<DidYouMean | undefined> {
  try {
    return await suggestCorrection(read, typed, extras, text, defaultExtras);
  } catch (error) {
    if (!isTimedOut(error)) throw error;
    return undefined;
  }
}

async function findNarrowTags(
  read: TimedRead,
  filter: Part,
  context: SearchContext,
): Promise<{ art?: ReadonlySet<string>; fn?: ReadonlySet<string> } | undefined> {
  const positiveArt = new Map<string, Term>();
  const positiveFn = new Map<string, Term>();
  const collect = (part: Part, underNegation: boolean): void => {
    const nextNegated = part.negated ? !underNegation : underNegation;
    if (part.type === "term") {
      if (!nextNegated && part.treatment.kind === "searched") {
        if (part.word === "art") positiveArt.set(part.value, part);
        else if (part.word === "function") positiveFn.set(part.value, part);
      }
      return;
    }
    for (const child of part.parts) collect(child, nextNegated);
  };
  collect(filter, false);
  if (positiveArt.size === 0 && positiveFn.size === 0) return undefined;
  let art: Set<string> | undefined;
  if (positiveArt.size > 0) {
    art = new Set<string>();
    for (const [value, term] of positiveArt) {
      if (await isNarrowArtTag(read, term, context)) art.add(value);
    }
  }
  let fn: Set<string> | undefined;
  if (positiveFn.size > 0) {
    fn = new Set<string>();
    for (const [value, term] of positiveFn) {
      if (await isNarrowFunctionTag(read, term, context)) fn.add(value);
    }
  }
  return { art, fn };
}

function termChecks(term: Term, context: SearchContext) {
  const searched = asNameWord(term) ?? term;
  return [groupChecks[searched.word]?.(searched, context) ?? []].flat();
}

// The checks only the database can make, each ignoring its term with a warning, as on
// Scryfall: a pattern PostgreSQL can't read, in PostgreSQL's own words, and a value the
// database doesn't know (a word group's checks), such as a kw: keyword no printing lists.
async function markIgnoredTerms(
  read: TimedRead,
  reading: SearchReading,
  context: SearchContext,
): Promise<void> {
  for (const term of reading.terms) {
    if (term.treatment.kind !== "searched") continue;
    if (term.form === "regex") {
      const problem = await patternProblem(read, termPattern(term));
      if (problem) term.treatment = { kind: "invalid", reason: `invalid pattern: ${problem}` };
    } else {
      for (const check of termChecks(term, context)) {
        if (await read((tx) => isKnown(tx, check.known))) continue;
        term.treatment = { kind: "unknown", reason: check.reason };
        break;
      }
    }
  }
}

async function isKnown(db: Db, known: SQL): Promise<boolean> {
  const [row] = await rows<{ known: boolean }>(db, sql`SELECT ${known} AS known`);
  return row?.known === true;
}

// What PostgreSQL finds wrong with a pattern, if anything. In a transaction of its
// own (a savepoint inside another), so the error can't spoil a caller's.
async function patternProblem(read: TimedRead, pattern: string): Promise<string | undefined> {
  try {
    await read((tx) => tx.execute(sql`SELECT '' ~ ${pattern}`), { recoverable: true });
    return undefined;
  } catch (error) {
    const invalid = causeWithCode(error, INVALID_REGULAR_EXPRESSION);
    if (!invalid) throw error;
    return invalid.message.replace(/^invalid regular expression: /, "");
  }
}

async function collectKeptWarnings(
  read: TimedRead,
  reading: SearchReading,
  context: SearchContext,
  found: SearchWarning[],
): Promise<void> {
  for (const term of reading.terms) {
    if (term.treatment.kind !== "searched") continue;
    const warning = await groupKeptWarnings[term.word]?.(read, term, context);
    if (!warning) continue;
    const { span } = term;
    found.push({ text: reading.text.slice(span.start, span.end), ...warning, span });
  }
}

type Side = keyof CopyCondition;

function condition(part: Part, side: Side, context: SearchContext): SQL {
  const innerContext = part.negated
    ? { ...context, underNegation: !context.underNegation }
    : context;
  const test =
    part.type === "term"
      ? termCondition(part, side, innerContext)
      : groupCondition(part, side, innerContext);
  return part.negated ? sql`NOT (${test})` : test;
}

function groupCondition(group: Group, side: Side, context: SearchContext): SQL {
  const tests = group.parts.map((part) => condition(part, side, context));
  const join = group.join === "or" ? sql` OR ` : sql` AND `;
  const joined = sql.join(tests, join);
  return sql`(${joined})`;
}

export const WORD_GROUPS: WordGroup[] = [
  nameWords,
  textWords,
  cardWords,
  setWords,
  printingWords,
  isWords,
  copyWords,
  tagWords,
  printingNicknameWords,
];

// Only the groups' own words: `__proto__` and `constructor` are typed words like any other.
function fromEveryGroup<K extends keyof WordGroup>(kind: K): NonNullable<WordGroup[K]> {
  const lists = WORD_GROUPS.map((group) => group[kind]);
  return Object.assign(Object.create(null), ...lists);
}

const groupConditions = fromEveryGroup("conditions");
const groupChecks = fromEveryGroup("checks");
const groupKeptWarnings = fromEveryGroup("keptWarnings");
const groupIsWords = fromEveryGroup("isWords");
const groupCopyConditions = fromEveryGroup("copyConditions");
const groupCopyIsWords = fromEveryGroup("copyIsWords");

function groupEntry<T>(
  term: Term,
  byWord: Record<string, T>,
  byIsValue: Record<string, T>,
): T | undefined {
  if (term.word !== "is") return byWord[term.word];
  const value = canonicalValue("is", term.value);
  return value === undefined ? undefined : byIsValue[value];
}

function copyConditionMaker(
  term: Term,
): ((term: Term, context: SearchContext) => CopyCondition) | undefined {
  return groupEntry(term, groupCopyConditions, groupCopyIsWords);
}

function hasCopyWord(part: Part): boolean {
  if (part.type === "group") return part.parts.some(hasCopyWord);
  return copyConditionMaker(asNameWord(part) ?? part) !== undefined;
}

function hasSelectiveCopyFilter(part: Part): boolean {
  if (part.negated) return false;
  if (part.type === "group") return part.join === "and" && part.parts.some(hasSelectiveCopyFilter);
  const searched = asNameWord(part) ?? part;
  if (readsNoNumber(searched)) return false;
  return isSelectiveCopyTerm(searched);
}

// Possible SQL truth values of a part on the printing side (True, False, Null).
// A NEEDS_A_COPY term is NULL on the printing side, so a top-level AND with one
// (such as `shopprice>100` or `shop:slug t:creature`) can never evaluate to TRUE.
// Computing the full 3VL set keeps negated groups like `-(shopprice>100 t:creature)`
// where NOT(NULL AND FALSE) = TRUE.
type TruthSet = { t: boolean; f: boolean; n: boolean };
const ANY_TRUTH: TruthSet = { t: true, f: true, n: true };
const ONLY_NULL: TruthSet = { t: false, f: false, n: true };

function negateTruth({ t, f, n }: TruthSet): TruthSet {
  return { t: f, f: t, n };
}

function andTruth(a: TruthSet, b: TruthSet): TruthSet {
  return {
    t: a.t && b.t,
    f: a.f || b.f,
    n: (a.n && (b.t || b.n)) || (b.n && (a.t || a.n)),
  };
}

function orTruth(a: TruthSet, b: TruthSet): TruthSet {
  return {
    t: a.t || b.t,
    f: a.f && b.f,
    n: (a.n && (b.f || b.n)) || (b.n && (a.f || a.n)),
  };
}

function printingTruth(part: Part): TruthSet {
  let inner: TruthSet;
  if (part.type === "term") {
    const searched = asNameWord(part) ?? part;
    if (readsNoNumber(searched)) {
      inner = { t: false, f: true, n: false };
    } else {
      const makeCopy = copyConditionMaker(searched);
      inner =
        makeCopy && makeCopy(searched, { hiddenTags: [] }).printing === NEEDS_A_COPY
          ? ONLY_NULL
          : ANY_TRUTH;
    }
  } else {
    inner = part.parts
      .map(printingTruth)
      .reduce((acc, next) => (part.join === "and" ? andTruth(acc, next) : orTruth(acc, next)));
  }
  return part.negated ? negateTruth(inner) : inner;
}

function copySide(copyCondition: CopyCondition, side: Side): SQL {
  const test = copyCondition[side];
  return test === NEEDS_A_COPY ? sql`NULL::boolean` : test;
}

export function termCondition(term: Term, side: Side, context: SearchContext): SQL {
  // A term Scryfall reads as a name word is searched as one (asNameWord): t>goblin is
  // tgoblin. A number word's value with a plus sign finds nothing (readsNoNumber).
  const nameWord = asNameWord(term);
  if (nameWord) return termCondition(nameWord, side, context);
  if (readsNoNumber(term)) return sql`false`;
  const makeCopyCondition = copyConditionMaker(term);
  if (makeCopyCondition) return copySide(makeCopyCondition(term, context), side);
  const makeCondition = groupEntry(term, groupConditions, groupIsWords);
  if (makeCondition) return makeCondition(term, context);
  throw new Error(`search has no condition for ${term.typed}:${term.value}`);
}

interface PageRow {
  counted_shops: number;
  shops_with_arrivals: number;
  total: number | string;
  left_out: number | string;
  display: string | null;
  in_stock: boolean;
  shops: string;
}

// Whether a two-faced printing's back shows its front's picture, which illustration_ids
// lists once. Never null. The stored card is read only for a printing with faces and one
// picture, as reading it for every printing is slow.
const frontArt = sql`${cardPrinting.data}->'card_faces'->0->>'illustration_id'`;
const backArt = sql`${cardPrinting.data}->'card_faces'->1->>'illustration_id'`;
const backRepeatsFront = sql`CASE
  WHEN cardinality(${cardPrinting.illustrationIds}) = 1 AND ${cardPrinting.name} LIKE '% // %'
  THEN COALESCE(${frontArt} = ${backArt}, false)
  ELSE false END`;

export const RESULT_KEYS: Record<string, SQL> = {
  cards: cardKey,
  prints: sql`${cardPrinting.scryfallId}`,
  // Every face's illustration ID, as Scryfall tells a two-faced printing's artworks apart
  // by its back too, and whether its back repeats its front's; whatever the card, as two
  // cards sharing a picture are one result; and every printing with no art is one result
  // (research note §2, "unique:art"). Never null, so `IN` finds it. As one text, not a
  // row: Postgres can't hash a row for inStock's IN. Compared byte by byte ("C"), as
  // sorting the keys by the database's collation is slow.
  art: sql`(${cardPrinting.illustrationIds}::text || ${backRepeatsFront}::text) COLLATE "C"`,
};

function resultKey(unique: string): SQL {
  const key = Object.hasOwn(RESULT_KEYS, unique) ? RESULT_KEYS[unique] : undefined;
  if (!key) throw new Error(`unique:${unique} has no results`);
  return key;
}

interface FindOptions {
  fitting: FittingSearch;
  unique: string;
  includeUnstocked: boolean;
  preference: string | undefined;
  order: ResultOrder;
  page: number;
  pageSize: number;
}

async function findCards(
  read: TimedRead,
  { fitting, unique, includeUnstocked, preference, order, page, pageSize }: FindOptions,
) {
  const representative = representativeOrder(preference);
  // The printing's market price (src/db/prices.ts), looked up once for a pick or an order by it:
  // for every matching printing when the pick goes by it, or with unique:prints, where
  // each is its own result. Else only the order needs it, so it's looked up for each
  // result kept, one by one, which beat a join. The prices joined are only of matching
  // printings, so FULL JOIN finds what LEFT JOIN would, but Postgres can only hash or sort
  // for it. Expecting few printings, it worked every price out again for each one it found
  // and ran past the time limit.
  const pricesPick = unique !== "prints" && picksByMarketPrice(preference);
  const pricesMatching = pricesPick || (order.marketPrice && unique === "prints");
  const includeDefault = unique !== "cards" || picksByDefault(preference);
  const matching = matchingAndFitting(
    pricesPick || order.marketPrice
      ? {
          ...fitting,
          orderColumns: sql`${fitting.orderColumns}, ${cardPrinting.finishes}`,
          includeDefault,
        }
      : { ...fitting, includeDefault },
  );
  const matchingPrice = joinableMarketPrice(
    { scryfallId: sql`matching.scryfall_id`, finishes: sql`matching.finishes` },
    { among: sql`SELECT scryfall_id FROM matching` },
  );
  const withStock = pricesMatching
    ? sql`SELECT matching.*, ${hasFittingCopy} AS in_stock, ${matchingPrice.price} AS market_price
        FROM matching
        ${joinHasFittingCopy}
        FULL JOIN ${matchingPrice.prices}`
    : sql`SELECT matching.*, ${hasFittingCopy} AS in_stock
        FROM matching
        ${joinHasFittingCopy}`;
  const keptPrice =
    order.marketPrice && !pricesMatching
      ? sql`, ${printingMarketPrice({
          scryfallId: sql`results.scryfall_id`,
          finishes: sql`results.finishes`,
        })} AS market_price`
      : sql``;
  // With unique:prints each printing is its own result, so there's none to pick.
  const results =
    unique === "prints"
      ? withStock
      : sql`SELECT DISTINCT ON (result) * FROM (${withStock}) AS matching
          ORDER BY result, ${representative}`;
  const isKept = sql`(results.in_stock OR ${includeUnstocked})`;
  const display = shownPrintingJson(sql`placed.scryfall_id`);
  const pageShops = shownShops(sql`SELECT shown.result FROM shown`, fitting.area);
  return read(async (tx) => {
    const found = await rows<PageRow>(
      tx,
      sql`
        WITH ${matching},
        -- One printing per result: a card's representative printing (representative.ts),
        -- or with unique:prints the printing itself, or with unique:art an artwork's
        -- printing picked the same way. The pick puts a printing with a fitting copy
        -- first, so the result is in stock when the printing kept has one (copies.ts).
        results AS (${results}),
        -- With what the order looks up for each result (order.ts).
        kept AS (
          SELECT ${order.columns}${keptPrice}
          FROM (SELECT * FROM results WHERE ${isKept}) AS results ${order.join}
        ),
        shown AS (
          SELECT * FROM kept
          ORDER BY ${order.by}
          LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
        ),
        -- The page's place for each result, so the statement's last step keeps the order.
        placed AS (
          SELECT *, row_number() OVER (ORDER BY ${order.by}) AS place FROM shown
        ),
        ${pageShops}
        -- The counts joined to the page, so a page past the last still has a row.
        -- The display fields and the shops' fields are looked up here, for the shown page
        -- only (shown-printings.ts, src/db/shops.ts).
        SELECT counted.total, counted.left_out, coverage.counted_shops, coverage.shops_with_arrivals,
          ${display} AS display, placed.in_stock,
          ${shownShopsJson} AS shops
        FROM (
          SELECT count(*) FILTER (WHERE ${isKept}) AS total,
            count(*) FILTER (WHERE NOT ${isKept}) AS left_out
          FROM results
        ) AS counted
        CROSS JOIN (${stockCoverageCounts(fitting.area)}) AS coverage
        LEFT JOIN placed ON true
        ${joinShownShops(sql`placed.result`)}
        ORDER BY placed.place`,
    );
    const cards = found.flatMap((row): SearchCard[] => {
      if (row.display === null) return [];
      const shops = readShops(row.shops);
      return [{ ...readShownPrinting(row.display), inStock: row.in_stock, shops }];
    });
    const counts = found[0]!;
    return {
      cards,
      coverage: stockCoverage(counts.counted_shops, counts.shops_with_arrivals),
      total: Number(counts.total),
      leftOut: Number(counts.left_out),
    };
  });
}

const INVALID_REGULAR_EXPRESSION = "2201B";
