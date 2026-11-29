import { sql, type SQL } from "drizzle-orm";
import { marksAsRead } from "@/db/fold";
import { isDistance, isOnEarth, type Area } from "@/db/geography";
import { causeWithCode, isTimedOut, readsBefore, rows, type Db, type TimedRead } from "@/db/query";
import { cardPrinting } from "@/db/schema";
import {
  cardKey,
  readShownPrinting,
  shownPrintingJson,
  type ShownPrinting,
} from "@/db/shown-printings";
import { hiddenTagIds } from "@/lib/hidden-tag-file";
import { displayOptionsOf, withoutDisplayOptions } from "@/lib/search/display-options";
import { postgresPattern } from "@/lib/search/patterns";
import {
  readSearch,
  SHORTHANDS,
  type Group,
  type Part,
  type SearchReading,
  type Span,
  type Term,
  type UnpairedBracket,
  unpairedBracket,
} from "@/lib/search/reader";
import { asNameWord, canonicalValue, readsNoNumber, type Treatment } from "@/lib/search/words";
import { blockWords } from "./blocks";
import { cardShapeWords } from "./card-shapes";
import { cheapestWords } from "./cheapest";
import { colourWords } from "./colours";
import { commanderRoleWords } from "./commander-roles";
import { contentWarningWords } from "./content-warnings";
import { matchingAndFitting, type FittingSearch } from "./copies";
import { dateWords } from "./dates";
import { defaultWords } from "./default";
import { devotionWords } from "./devotion";
import { extrasCondition } from "./extras";
import { fieldWords } from "./fields";
import { finishWords } from "./finishes";
import { flagWords } from "./flags";
import { formatWords } from "./formats";
import { landListWords } from "./land-lists";
import { languageWords } from "./languages";
import { layoutWords } from "./layouts";
import { lookWords } from "./look";
import { manaWords } from "./mana";
import { nameWords, suggestCorrection, type DidYouMean } from "./names";
import { newPrintingWords } from "./new-printings";
import { pictureWords } from "./picture";
import { priceWords } from "./prices";
import { printCountWords } from "./print-counts";
import { printedInWords } from "./printed-in";
import { printingNicknameWords } from "./printing-nicknames";
import { promoKindWords } from "./promo-kinds";
import { rarityWords } from "./rarity";
import { reprintWords } from "./reprints";
import { resultOrder, type ResultOrder } from "./order";
import { representativeOrder } from "./representative";
import { setKindWords } from "./set-kinds";
import { setWords } from "./sets";
import { shopWords } from "./shops";
import { tagWords } from "./tags";
import { specialFoilWords } from "./special-foils";
import { statManaRuleWords } from "./stat-mana-rules";
import { statWords } from "./stats";
import { hasFittingCopy, readShops, shopsJson, shownShops, type SearchShop } from "./stock";
import { textPattern, textWords } from "./text";
import { typeRuleWords } from "./type-rules";
import {
  KEPT_TERM_WARNINGS,
  NEEDS_A_COPY,
  type CopyCondition,
  type KeptTermWarning,
  type SearchContext,
  type WordGroup,
} from "./word-group";

// The search engine's one entry point: search text in, one page of cards out (spec
// #35). It reads only our own database, never Scryfall (decision 58). By default it
// shows only cards a counted shop has in stock (decision 60): a listed shop, inside
// the search area when there is one (decision 74), and leaves out extras unless the
// search names them or says include:extras (decision 59, extras.ts). A copy word (a
// finish, a language, a price or a shop) must fit one copy at such a shop, with the
// rest of the search (the fitting copy rule, copies.ts). Each card is shown by one of
// its matching printings, one a shop has a fitting copy of when there is one, picked by
// decision 69's rules (representative.ts), or by prefer:'s (#136). With unique:prints
// each matching printing is a result of its own (#138), and with unique:art each artwork
// (#139), shown by one of its printings as a card is. Results come in name order, or
// as order: and direction: say (order.ts, #140).

export interface SearchRequest {
  text: string;
  // Beside the text, never in it, so a shared search never carries the player's
  // location (decision 74).
  area?: Area;
  // From 1.
  page?: number;
  pageSize?: number;
  // The IDs of the tags to switch off (decision 63): data/hidden-tags.json's unless
  // given, so a test can hide its own fixture tags.
  hiddenTags?: readonly string[];
}

// One result: a card, or with unique:prints one printing of it (#138), or with
// unique:art one artwork (#139).
// Its display fields are those of the shown printing it is shown by (shown-printings.ts),
// its card's key among them.
export interface SearchCard extends ShownPrinting {
  // Only matching printings with a fitting copy are eligible when the result has any.
  // representative.ts applies prefer: or the default from decision 69.
  printing: ShownPrinting["printing"];
  // False only for a result shown by include:unstocked.
  inStock: boolean;
  // The counted shops with a fitting copy: one of a matching printing (with
  // unique:prints, of the result's printing; with unique:art, of one with its artwork)
  // that passes the whole search with it.
  shops: SearchShop[];
}

// A stretch of the search text that search left out, and why; or a term it kept that
// matches nothing, and why (a KeptTermWarning).
export interface SearchWarning {
  // The stretch as typed: the search text cut at `span`.
  text: string;
  kind: Exclude<Treatment["kind"], "searched"> | "skipped" | KeptTermWarning;
  reason: string;
  // Where the stretch sits in the search text, so the search bar can mark it (#179). A
  // term's takes in its minus sign, and the brackets of a term alone in them, which
  // search leaves out with it (`-(kw:fly)`).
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
      // Every result shown, on every page: cards, or with unique:prints printings, or
      // with unique:art artworks.
      total: number;
      // Matching results left out because no counted shop has them; 0 with
      // include:unstocked.
      leftOut: number;
      page: number;
      pageSize: number;
      warnings: SearchWarning[];
      // A name to suggest when a name search finds no card at all, and the corrected
      // search its link runs (names.ts, #49, #180).
      didYouMean?: DidYouMean;
    }
  | { ok: false; refusal: Refusal; message: string; warnings: SearchWarning[] };

// Scryfall's page size, until M5 picks its own.
const DEFAULT_PAGE_SIZE = 175;

// A search still running after this is stopped, so one search can't slow the shared
// server (decision 71).
export const TIME_LIMIT_MS = 5_000;

export function search(db: Db, request: SearchRequest): Promise<SearchResult> {
  return searchWithTimeLimit(db, request, TIME_LIMIT_MS);
}

// `search` with another time limit, so tests of the limit wait less than 5 seconds.
export async function searchWithTimeLimit(
  db: Db,
  request: SearchRequest,
  timeLimitMs: number,
): Promise<SearchResult> {
  const read = readsBefore(db, performance.now() + timeLimitMs);
  const { text, area, page = 1, pageSize = DEFAULT_PAGE_SIZE } = request;
  const context: SearchContext = { hiddenTags: request.hiddenTags ?? hiddenTagIds(), area };
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1) {
    throw new RangeError(`page ${page} of ${pageSize} cards isn't a page`);
  }
  if (area && !isOnEarth(area.place)) {
    const { lat, lng } = area.place;
    throw new RangeError(`a search area around ${lat},${lng} isn't on the earth`);
  }
  if (area && !isDistance(area.miles)) {
    throw new RangeError(`a search area of ${area.miles} miles isn't an area`);
  }

  const reading = readSearch(text);
  if (!reading.ok) {
    return { ok: false, refusal: reading.reason, message: reading.message, warnings: [] };
  }
  const displayOptions = displayOptionsOf(reading);
  const kept: SearchWarning[] = [];
  try {
    await markIgnoredTerms(read, reading, context, displayOptions.replaced);
    await collectKeptWarnings(read, reading, context, kept);
    const warnings = warningsFor(reading, kept);
    const refuse = (refusal: Refusal, message: string): SearchResult => ({
      ok: false,
      refusal,
      message,
      warnings,
    });

    // A display option inside brackets refuses the whole search, as on Scryfall.
    const [bracketedOption] = displayOptions.bracketed;
    if (bracketedOption) {
      const { typed } = bracketedOption;
      const named = SHORTHANDS.has(typed) ? typed : `${typed.toLowerCase()}:`;
      return refuse("option-in-brackets", `${named} may not be used inside brackets.`);
    }
    // Then brackets that don't pair, as on Scryfall, which names a display option inside a
    // `(` left open first (decision 141).
    const unpaired = unpairedBracket(reading);
    if (unpaired) return refuse("unpaired-bracket", unpairedMessage(unpaired, reading.unclosed));
    const order = resultOrder(displayOptions.order, displayOptions.direction);
    // Without prefer:, as the order says (order:usd's cheapest printing, #145).
    const preference = displayOptions.prefer ?? order.pick;
    const filter = withoutIgnored(withoutDisplayOptions(reading.root));
    if (!filter && warnings.length > 0) {
      return refuse(
        "all-ignored",
        "Every search word was ignored, so there's nothing to search for.",
      );
    }
    // include: words switch results on; with nothing else, there's nothing to search for.
    if (!filter) return refuse("empty", "Type something to search for.");

    const extras = displayOptions.extrasShown ? sql`true` : extrasCondition(filter);
    const printing = condition(filter, "printing", context);
    const pair = hasCopyWord(filter) ? condition(filter, "pair", context) : undefined;
    const fitting = {
      printing: sql`${printing} AND ${extras}`,
      pair: pair && sql`${pair} AND ${extras}`,
      area,
      result: resultKey(displayOptions.unique),
      orderColumns: order.printingColumns,
    };
    const found = await findCards(read, {
      fitting,
      includeUnstocked: displayOptions.unstockedShown,
      preference,
      order,
      page,
      pageSize,
    });
    // The search as read, ignored terms too (#549); not null, as `filter` isn't.
    const didYouMean = foundNothing(found)
      ? await suggestionIfInTime(read, reading.root!, extras, text)
      : undefined;
    return { ok: true, ...found, page, pageSize, warnings, ...(didYouMean && { didYouMean }) };
  } catch (error) {
    if (!isTimedOut(error)) throw error;
    return {
      ok: false,
      refusal: "timed-out",
      message: "This search took too long. Narrow your search and try again.",
      warnings: warningsFor(reading, kept),
    };
  }
}

// Whether the search matched no card at all: not one left out because no counted shop
// has it, which is no typo.
function foundNothing({ total, leftOut }: { total: number; leftOut: number }): boolean {
  return total === 0 && leftOut === 0;
}

// "Did you mean" (#49): none, rather than a refusal, when the lookup takes too long.
async function suggestionIfInTime(
  read: TimedRead,
  typed: Part,
  extras: SQL,
  text: string,
): Promise<DidYouMean | undefined> {
  try {
    return await suggestCorrection(read, typed, extras, text);
  } catch (error) {
    if (!isTimedOut(error)) throw error;
    return undefined;
  }
}

// The checks only the database can make, as on Scryfall:
// - a pattern PostgreSQL can't read, in PostgreSQL's own words: `t:/(/ t:pest` finds
//   the 8 Pests, and says "Invalid regular expression: parentheses () not balanced".
//   It checks the pattern as the word reads it: Scryfall's
//   `t:dragon o:/[a--]/` finds 425 cards, reading `[a—]` (Nov 24, 2026);
// - a value the database doesn't know (a word group's checks), such as a date's set
//   code, or a kw: keyword no printing lists: `!"Llanowar Elves" kw:fly` finds the
//   card, and says "Unknown keyword “fly”" (both Oct 30, 2026).
async function markIgnoredTerms(
  read: TimedRead,
  reading: SearchReading,
  context: SearchContext,
  replaced: readonly Term[],
): Promise<void> {
  for (const term of replaced) {
    term.treatment = { kind: "replaced", reason: `a later ${term.word}: replaces it` };
  }
  for (const term of reading.terms) {
    if (term.treatment.kind !== "searched") continue;
    if (term.form === "regex") {
      const pattern =
        term.word === "name" ? postgresPattern(marksAsRead(term.value)) : textPattern(term.value);
      const problem = await patternProblem(read, pattern);
      if (problem) term.treatment = { kind: "invalid", reason: `invalid pattern: ${problem}` };
    } else {
      // A term searched as a name word takes none of its word's checks: kw<fly is the name
      // word kwfly, not the keyword fly.
      const searched = asNameWord(term) ?? term;
      const checks = [groupChecks[searched.word]?.(searched, context) ?? []].flat();
      for (const check of checks) {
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
    await read((tx) => tx.execute(sql`SELECT '' ~ ${pattern}`));
    return undefined;
  } catch (error) {
    const invalid = causeWithCode(error, INVALID_REGULAR_EXPRESSION);
    if (!invalid) throw error;
    return invalid.message.replace(/^invalid regular expression: /, "");
  }
}

// Each term that matches nothing though it stays in the search, and why: its word
// group's kept warning (word-group.ts), such as shop:'s (decision 74). Unlike an
// ignored term, shop:nowhere t:goblin finds nothing, and shop:nowhere or t:goblin the
// goblins.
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

// A `"` with no `"` after it runs to the end of the text (not followed, #165), so a `)`
// typed after it closes nothing there: `(o:"flying)` leaves its `(` open.
function unpairedMessage(bracket: UnpairedBracket, unclosed: string): string {
  if (bracket === ")") return "This search has a ) that closes no bracket.";
  const quote = unclosed.startsWith('"')
    ? ': a " with no " after it takes in the rest of the search'
    : "";
  return `This search has a ( that no ) closes${quote}.`;
}

// Every ignored term and skipped stretch, and the kept terms' warnings, in the order of
// the text.
function warningsFor(reading: SearchReading, kept: SearchWarning[]): SearchWarning[] {
  const found: SearchWarning[] = [...kept];
  for (const { span, treatment } of reading.terms) {
    if (treatment.kind === "searched") continue;
    const text = reading.text.slice(span.start, span.end);
    found.push({ text, ...treatment, span });
  }
  for (const { span, text, reason } of reading.skipped) {
    found.push({ text, kind: "skipped", reason, span });
  }
  return found.sort((a, b) => a.span.start - b.span.start);
}

// The part without its ignored terms; null when nothing is left. An ignored term
// drops out of an "or" as well as an "and", as on Scryfall.
function withoutIgnored(part: Part | null): Part | null {
  if (!part) return null;
  if (part.type === "term") return part.treatment.kind === "searched" ? part : null;
  const parts = part.parts.map(withoutIgnored).filter((kept) => kept !== null);
  return parts.length > 0 ? { ...part, parts } : null;
}

// What a search is tested on (the fitting copy rule, copies.ts): a pair of a printing
// and one of its copies, or a printing alone, for a card with no fitting copy. A
// printing word tests the printing either way. A printing's condition may be null, so
// never met, where a word that needs a copy decides it (NEEDS_A_COPY, word-group.ts).
type Side = keyof CopyCondition;

function condition(part: Part, side: Side, context: SearchContext): SQL {
  const test =
    part.type === "term" ? termCondition(part, side, context) : groupCondition(part, side, context);
  return part.negated ? sql`NOT (${test})` : test;
}

function groupCondition(group: Group, side: Side, context: SearchContext): SQL {
  const tests = group.parts.map((part) => condition(part, side, context));
  const join = group.join === "or" ? sql` OR ` : sql` AND `;
  const joined = sql.join(tests, join);
  return sql`(${joined})`;
}

// The word groups, each in a file of its own (docs/agents/search-words.md). A new
// group adds its file and one line here.
export const WORD_GROUPS: WordGroup[] = [
  nameWords,
  textWords,
  colourWords,
  manaWords,
  devotionWords,
  statWords,
  setWords,
  blockWords,
  rarityWords,
  formatWords,
  dateWords,
  lookWords,
  contentWarningWords,
  layoutWords,
  typeRuleWords,
  statManaRuleWords,
  setKindWords,
  flagWords,
  promoKindWords,
  pictureWords,
  specialFoilWords,
  fieldWords,
  defaultWords,
  finishWords,
  languageWords,
  priceWords,
  shopWords,
  tagWords,
  printCountWords,
  printedInWords,
  reprintWords,
  newPrintingWords,
  cheapestWords,
  landListWords,
  commanderRoleWords,
  cardShapeWords,
  printingNicknameWords,
];

// Every group's entries of one kind in one list. A test checks that no two groups list
// the same entry, which would quietly replace one group's with the other's.
function fromEveryGroup<K extends keyof WordGroup>(kind: K): NonNullable<WordGroup[K]> {
  const lists = WORD_GROUPS.map((group) => group[kind]);
  return Object.assign({}, ...lists);
}

const groupConditions = fromEveryGroup("conditions");
const groupChecks = fromEveryGroup("checks");
const groupKeptWarnings = fromEveryGroup("keptWarnings");
const groupIsWords = fromEveryGroup("isWords");
const groupCopyConditions = fromEveryGroup("copyConditions");
const groupCopyIsWords = fromEveryGroup("copyIsWords");

// The group entry for the term: its word's, or for an is: word, the one listed under
// its value (`spotlight`, not its alias `story`). has: is the same word, and not: the
// same word negated.
function groupEntry<T>(
  term: Term,
  byWord: Record<string, T>,
  byIsValue: Record<string, T>,
): T | undefined {
  if (term.word !== "is") return byWord[term.word];
  const value = canonicalValue("is", term.value);
  return value === undefined ? undefined : byIsValue[value];
}

function copyConditionMaker(term: Term): ((term: Term) => CopyCondition) | undefined {
  return groupEntry(term, groupCopyConditions, groupCopyIsWords);
}

function hasCopyWord(part: Part): boolean {
  if (part.type === "group") return part.parts.some(hasCopyWord);
  // A term searched as a name word is no copy word: usd>abc is the name word usdabc.
  return copyConditionMaker(asNameWord(part) ?? part) !== undefined;
}

// One side of a copy word's conditions, with NEEDS_A_COPY as null (word-group.ts).
function copySide(copyCondition: CopyCondition, side: Side): SQL {
  const test = copyCondition[side];
  return test === NEEDS_A_COPY ? sql`NULL::boolean` : test;
}

function termCondition(term: Term, side: Side, context: SearchContext): SQL {
  // A term Scryfall reads as a name word is searched as one (asNameWord): pow>"er" and
  // pow>er are power, and t>goblin tgoblin. A number word's value with a plus sign and any
  // comparison but : and = finds nothing, as on Scryfall; the words module ignored it with
  // : or =.
  const nameWord = asNameWord(term);
  if (nameWord) return termCondition(nameWord, side, context);
  if (readsNoNumber(term)) return sql`false`;
  const makeCopyCondition = copyConditionMaker(term);
  if (makeCopyCondition) return copySide(makeCopyCondition(term), side);
  const makeCondition = groupEntry(term, groupConditions, groupIsWords);
  if (makeCondition) return makeCondition(term, context);
  throw new Error(`search has no condition for ${term.typed}:${term.value}`);
}

interface PageRow {
  total: number | string;
  left_out: number | string;
  // The display fields as JSON (shown-printings.ts). Null on the one row a page past
  // the last returns, which carries only the total; the other columns are null with it.
  display: string | null;
  in_stock: boolean;
  shops: string;
}

// Whether a two-faced printing's back shows its front's picture, which illustration_ids
// lists once (31 printings, Nov 2, 2026: Unstable's double-faced tokens among them).
// Never null. The stored card is read only for a printing with faces and one picture:
// reading it for every printing took game:paper unique:art from 0.5 s to 2.6.
const frontArt = sql`${cardPrinting.data}->'card_faces'->0->>'illustration_id'`;
const backArt = sql`${cardPrinting.data}->'card_faces'->1->>'illustration_id'`;
const backRepeatsFront = sql`CASE
  WHEN cardinality(${cardPrinting.illustrationIds}) = 1 AND ${cardPrinting.name} LIKE '% // %'
  THEN COALESCE(${frontArt} = ${backArt}, false)
  ELSE false END`;

// What one result stands for, by the search's unique: value (words.ts), read through
// cardPrinting: a card, a printing (#138), or an artwork (#139).
const RESULT_KEYS: Record<string, SQL> = {
  cards: cardKey,
  prints: sql`${cardPrinting.scryfallId}`,
  // Every face's illustration ID, as Scryfall tells a two-faced printing's artworks apart
  // by its back too, and whether its back repeats its front's, as Scryfall tells a token
  // with one picture on both faces from a one-faced one with that picture; whatever the
  // card, as two cards sharing a picture are one result; and every printing with no art
  // is one result, an empty list (research note §2, "unique:art"). Never null, so `IN`
  // finds it. As one text, `{id,id}false`, not a row of the two: Postgres can't hash a
  // row for inStock's IN, and looked up each artwork's shops one by one instead
  // (game:paper unique:art past the 5-second limit with shops' stock, 1.5 s as text).
  // Compared byte by byte ("C"): two keys are equal either way, and sorting 110,000 of
  // them by the database's collation, as `results` does to keep one printing of each,
  // took 260 ms of game:paper unique:art.
  art: sql`(${cardPrinting.illustrationIds}::text || ${backRepeatsFront}::text) COLLATE "C"`,
};

function resultKey(unique: string): SQL {
  const key = Object.hasOwn(RESULT_KEYS, unique) ? RESULT_KEYS[unique] : undefined;
  if (!key) throw new Error(`unique:${unique} has no results`);
  return key;
}

interface FindOptions {
  fitting: FittingSearch;
  includeUnstocked: boolean;
  // The search's prefer: value, canonical (representative.ts).
  preference: string | undefined;
  // The order results are shown in, over the columns of `kept` (order.ts).
  order: ResultOrder;
  page: number;
  pageSize: number;
}

async function findCards(
  read: TimedRead,
  { fitting, includeUnstocked, preference, order, page, pageSize }: FindOptions,
): Promise<{ cards: SearchCard[]; total: number; leftOut: number }> {
  const matching = matchingAndFitting(fitting);
  const representative = representativeOrder(preference);
  const display = shownPrintingJson(sql`placed.scryfall_id`);
  const pageShops = shownShops(sql`SELECT shown.result FROM shown`);
  const shopsColumn = shopsJson(sql`placed.result`, fitting.area);
  return read(async (tx) => {
    const found = await rows<PageRow>(
      tx,
      sql`
        WITH ${matching},
        -- One printing per result: a card's representative printing (representative.ts),
        -- or with unique:prints the printing itself, or with unique:art an artwork's
        -- printing picked the same way. The pick puts a printing with a fitting copy
        -- first, so the result is in stock when the printing kept has one (stock.ts).
        results AS (
          SELECT DISTINCT ON (result) *
          FROM (SELECT *, ${hasFittingCopy} AS in_stock FROM matching) AS matching
          ORDER BY result, ${representative}
        ),
        -- With what the order looks up for each result (order.ts).
        kept AS (
          SELECT ${order.columns} FROM results ${order.join}
          WHERE results.in_stock OR ${includeUnstocked}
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
        SELECT counted.total, counted.left_out,
          ${display} AS display, placed.in_stock,
          ${shopsColumn} AS shops
        FROM (
          SELECT (SELECT count(*) FROM kept) AS total,
            (SELECT count(*) FROM results) - (SELECT count(*) FROM kept) AS left_out
        ) AS counted
        LEFT JOIN placed ON true
        ORDER BY placed.place`,
    );
    const cards = found.flatMap((row): SearchCard[] => {
      if (row.display === null) return [];
      const shops = readShops(row.shops);
      return [{ ...readShownPrinting(row.display), inStock: row.in_stock, shops }];
    });
    const counts = found[0];
    return { cards, total: Number(counts?.total ?? 0), leftOut: Number(counts?.left_out ?? 0) };
  });
}

const INVALID_REGULAR_EXPRESSION = "2201B";
