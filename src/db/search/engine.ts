import { sql, type SQL } from "drizzle-orm";
import type { Area } from "@/db/geography";
import { rows, withTimeLimit, type Db } from "@/db/query";
import { cardPrinting } from "@/db/schema";
import { lookUpShops, shopsOutside, type FoundShop } from "@/db/shops";
import { hiddenTagIds } from "@/lib/hidden-tag-file";
import { postgresPattern } from "@/lib/search/patterns";
import {
  readSearch,
  SHORTHANDS,
  type Group,
  type Part,
  type SearchReading,
  type Term,
} from "@/lib/search/reader";
import { isStat } from "@/lib/search/stats";
import { canonicalValue, isPlusSignedNumber, type Treatment } from "@/lib/search/words";
import { blockWords } from "./blocks";
import { card } from "./card-printings";
import { cardShapeWords } from "./card-shapes";
import { cheapestWords } from "./cheapest";
import { colourCondition } from "./colours";
import { commanderRoleWords } from "./commander-roles";
import { contentWarningWords } from "./content-warnings";
import { matchingAndFitting, type FittingSearch } from "./copies";
import { dateWords } from "./dates";
import { defaultWords } from "./default";
import { devotionCondition } from "./devotion";
import { extrasCondition } from "./extras";
import { fieldWords } from "./fields";
import { finishWords } from "./finishes";
import { flagWords } from "./flags";
import { formatWords } from "./formats";
import { landListWords } from "./land-lists";
import { languageWords } from "./languages";
import { layoutWords } from "./layouts";
import { lookWords } from "./look";
import { manaCondition } from "./mana";
import { nameCondition, suggestedName } from "./names";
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
import { manaValueCondition, statCondition } from "./stats";
import { inStock, readShops, resultShops, shopsJson, type SearchShop } from "./stock";
import {
  flavourTextCondition,
  keywordCondition,
  keywordKnown,
  rulesTextCondition,
  typeCondition,
} from "./text";
import { typeRuleWords } from "./type-rules";
import { NEEDS_A_COPY, type CopyCondition, type SearchContext, type WordGroup } from "./word-group";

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
export interface SearchCard {
  // Null only for a reversible card whose sides are different cards (decision 47).
  oracleId: string | null;
  name: string;
  // The representative printing (decision 69, representative.ts): of the card's matching
  // printings, those a shop has a fitting copy of when there are any; of those, the
  // newest released is:default one, else the newest released; English first; an
  // unreleased preview only when nothing else matches; or as prefer: says. With
  // unique:prints, the result's own printing; with unique:art, picked so among the
  // artwork's matching printings.
  printing: { scryfallId: string; setCode: string; collectorNumber: string; releasedAt: string };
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
  text: string;
  kind: Exclude<Treatment["kind"], "searched"> | "skipped" | KeptTermWarning;
  reason: string;
}

// Why a term search kept matches nothing: a shop: naming no listed shop, or only shops
// outside the search area (decision 74).
const KEPT_TERM_WARNINGS = ["no-such-shop", "outside-area"] as const;
export type KeptTermWarning = (typeof KEPT_TERM_WARNINGS)[number];

// Whether the warning is about a term search kept, not one it left out.
export function isKeptWarning({ kind }: SearchWarning): boolean {
  return KEPT_TERM_WARNINGS.some((kept) => kept === kind);
}

export type Refusal = "too-long" | "empty" | "all-ignored" | "option-in-brackets" | "timed-out";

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
      // A name to suggest when a name search finds no card at all (names.ts, #49).
      didYouMean?: string;
    }
  | { ok: false; refusal: Refusal; message: string; warnings: SearchWarning[] };

// Scryfall's page size, until M5 picks its own.
export const DEFAULT_PAGE_SIZE = 175;

// A search still running after this is stopped, so one search can't slow the shared
// server (decision 71).
export const TIME_LIMIT_MS = 5_000;

export async function search(db: Db, request: SearchRequest): Promise<SearchResult> {
  const { text, area, page = 1, pageSize = DEFAULT_PAGE_SIZE } = request;
  const context: SearchContext = { hiddenTags: request.hiddenTags ?? hiddenTagIds() };
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1) {
    throw new RangeError(`page ${page} of ${pageSize} cards isn't a page`);
  }
  if (area && !(Number.isFinite(area.miles) && area.miles > 0)) {
    throw new RangeError(`a search area of ${area.miles} miles isn't an area`);
  }

  const unchecked = readSearch(text);
  if (!unchecked.ok) {
    return { ok: false, refusal: "too-long", message: unchecked.message, warnings: [] };
  }
  const reading = withLastOptions(await withTermsChecked(db, unchecked, context));
  const warnings = warningsFor(reading, await shopWarnings(db, reading, area));
  const refuse = (refusal: Refusal, message: string): SearchResult => ({
    ok: false,
    refusal,
    message,
    warnings,
  });

  // A display option inside brackets refuses the whole search, as on Scryfall; typed
  // with another comparison than :, Scryfall doesn't read it as one (Nov 2, 2026).
  const bracketedOption = reading.terms.find(
    (term) =>
      REFUSED_IN_BRACKETS.includes(term.word) &&
      term.comparison === ":" &&
      isBracketed(reading, term),
  );
  if (bracketedOption) {
    const { typed } = bracketedOption;
    const named = SHORTHANDS.has(typed) ? typed : `${typed.toLowerCase()}:`;
    return refuse("option-in-brackets", `${named} may not be used inside brackets.`);
  }
  const includeUnstocked = includes(reading.root, "unstocked").some((term) => !term.negated);
  const order = resultOrder(optionValue(reading, "order"), optionValue(reading, "direction"));
  // Without prefer:, as the order says (order:usd's cheapest printing, #145).
  const preference = optionValue(reading, "prefer") ?? order.pick;
  const unique = optionValue(reading, "unique") ?? "cards";
  // Scryfall reads -include:extras as include:extras, with no warning (Oct 30, 2026), and
  // shows extras with unique:art too (Nov 2, 2026, #139), even one a later unique:
  // replaces (Ronny, Nov 2: t:pest unique:art unique:prints gives 23 there).
  const includeExtras = includes(reading.root, "extras").length > 0 || hasUniqueArt(reading);
  const filter = withoutIgnored(withoutOptions(reading.root));
  if (!filter && warnings.length > 0) {
    return refuse(
      "all-ignored",
      "Every search word was ignored, so there's nothing to search for.",
    );
  }
  // include: words switch results on; with nothing else, there's nothing to search for.
  if (!filter) return refuse("empty", "Type something to search for.");

  try {
    const extras = includeExtras ? sql`true` : extrasCondition(filter);
    const fitting = {
      printing: sql`${condition(filter, "printing", context)} AND ${extras}`,
      pair: hasCopyWord(filter)
        ? sql`${condition(filter, "pair", context)} AND ${extras}`
        : undefined,
      area,
      result: resultKey(unique),
    };
    const found = await findCards(db, {
      fitting,
      includeUnstocked,
      preference,
      order,
      page,
      pageSize,
    });
    const didYouMean = foundNothing(found)
      ? await suggestionIfInTime(db, filter, extras)
      : undefined;
    return { ok: true, ...found, page, pageSize, warnings, ...(didYouMean && { didYouMean }) };
  } catch (error) {
    if (!isStatementTimeout(error)) throw error;
    return refuse("timed-out", "This search took too long. Narrow your search and try again.");
  }
}

// Whether the search matched no card at all: not one left out because no counted shop
// has it, which is no typo.
function foundNothing({ total, leftOut }: { total: number; leftOut: number }): boolean {
  return total === 0 && leftOut === 0;
}

// "Did you mean" (#49): none, rather than a refusal, when the lookup takes too long.
async function suggestionIfInTime(db: Db, filter: Part, shown: SQL): Promise<string | undefined> {
  try {
    return await suggestedName(db, filter, shown);
  } catch (error) {
    if (!isStatementTimeout(error)) throw error;
    return undefined;
  }
}

// The reading with the terms only the database can check ignored, with a reason, as
// on Scryfall:
// - a pattern PostgreSQL can't read, in PostgreSQL's own words: `t:/(/ t:pest` finds
//   the 8 Pests, and says "Invalid regular expression: parentheses () not balanced";
// - a kw: keyword no printing lists: `!"Llanowar Elves" kw:fly` finds the card, and
//   says "Unknown keyword “fly”" (both Oct 30, 2026);
// - a value the database doesn't know, such as a date's set code (a word group's
//   checks).
async function withTermsChecked(
  db: Db,
  reading: SearchReading,
  context: SearchContext,
): Promise<SearchReading> {
  const problems = new Map<Term, IgnoredTreatment>();
  for (const term of reading.terms) {
    if (term.treatment.kind !== "searched") continue;
    if (term.form === "regex") {
      const problem = await patternProblem(db, postgresPattern(term.value));
      if (problem) problems.set(term, { kind: "invalid", reason: `invalid pattern: ${problem}` });
    } else if (term.word === "kw" && !(await isKnown(db, keywordKnown(term)))) {
      problems.set(term, { kind: "unknown", reason: `unknown keyword "${term.value}"` });
    } else {
      const checks = [groupChecks[term.word]?.(term, context) ?? []].flat();
      for (const check of checks) {
        if (await isKnown(db, check.known)) continue;
        problems.set(term, { kind: "unknown", reason: check.reason });
        break;
      }
    }
  }
  return withTreatments(reading, problems);
}

// Scryfall counts the last prefer:, unique:, order: and direction:, and ignores the ones
// before them, with no warning (Nov 2, 2026): here the ones before are ignored with one
// (#136, #138, #140).
const LAST_ONE_COUNTS = ["prefer", "unique", "order", "direction"];

function withLastOptions(reading: SearchReading): SearchReading {
  const replaced = new Map<Term, IgnoredTreatment>();
  for (const word of LAST_ONE_COUNTS) {
    const terms = reading.terms.filter((term) => isSearchedOption(term, word));
    for (const term of terms.slice(0, -1)) {
      replaced.set(term, { kind: "replaced", reason: `a later ${word}: replaces it` });
    }
  }
  return withTreatments(reading, replaced);
}

// How a term search leaves out is treated.
type IgnoredTreatment = Exclude<Treatment, { kind: "searched" }>;

// The reading with these terms treated another way.
function withTreatments(
  reading: SearchReading,
  treatments: Map<Term, IgnoredTreatment>,
): SearchReading {
  if (treatments.size === 0) return reading;

  const checked = (term: Term): Term => {
    const treatment = treatments.get(term);
    return treatment ? { ...term, treatment } : term;
  };
  const rebuilt = (part: Part): Part =>
    part.type === "term" ? checked(part) : { ...part, parts: part.parts.map(rebuilt) };
  return {
    ...reading,
    root: reading.root && rebuilt(reading.root),
    terms: reading.terms.map(checked),
  };
}

async function isKnown(db: Db, known: SQL): Promise<boolean> {
  const [row] = await rows<{ known: boolean }>(db, sql`SELECT ${known} AS known`);
  return row?.known === true;
}

// What PostgreSQL finds wrong with a pattern, if anything. In a transaction of its
// own (a savepoint inside another), so the error can't spoil a caller's.
async function patternProblem(db: Db, pattern: string): Promise<string | undefined> {
  try {
    await db.transaction((tx) => tx.execute(sql`SELECT '' ~ ${pattern}`));
    return undefined;
  } catch (error) {
    const invalid = causeWithCode(error, INVALID_REGULAR_EXPRESSION);
    if (!invalid) throw error;
    return invalid.message.replace(/^invalid regular expression: /, "");
  }
}

// A warning, and where its text starts in the search text.
interface PlacedWarning {
  start: number;
  warning: SearchWarning;
}

// Each shop: term that matches nothing, and why (decision 74). Unlike an ignored term,
// it stays in the search: shop:nowhere t:goblin finds nothing, and shop:nowhere or
// t:goblin the goblins. A text naming a shop inside the area gets no warning, though it
// may name others outside it.
async function shopWarnings(
  db: Db,
  reading: SearchReading,
  area: Area | undefined,
): Promise<PlacedWarning[]> {
  const found: PlacedWarning[] = [];
  for (const term of reading.terms) {
    if (term.word !== "shop" || term.treatment.kind !== "searched") continue;
    if ((await lookUpShops(db, term.value, area)).length > 0) continue;
    const text = reading.text.slice(term.span.start, term.span.end);
    const outside = area ? await shopsOutside(db, term.value, area) : [];
    const warning: SearchWarning =
      area && outside.length > 0
        ? { text, kind: "outside-area", reason: outsideReason(outside, area) }
        : { text, kind: "no-such-shop", reason: `no shop matches "${term.value}"` };
    found.push({ start: term.span.start, warning });
  }
  return found;
}

// "Test OKC Collectibles is 97.8 miles away, outside the 10-mile search area".
function outsideReason(shops: FoundShop[], area: Area): string {
  const away = shops.map(
    ({ name, distanceMiles = 0 }) => `${name} is ${distanceMiles.toFixed(1)} miles away`,
  );
  return `${away.join(", ")}, outside the ${Number(area.miles.toFixed(1))}-mile search area`;
}

// Every ignored term and skipped stretch, and the kept terms' warnings, in the order of
// the text.
function warningsFor(reading: SearchReading, kept: PlacedWarning[]): SearchWarning[] {
  const found: PlacedWarning[] = [...kept];
  for (const { span, treatment } of reading.terms) {
    if (treatment.kind === "searched") continue;
    const text = reading.text.slice(span.start, span.end);
    found.push({ start: span.start, warning: { text, ...treatment } });
  }
  for (const { span, text, reason } of reading.skipped) {
    found.push({ start: span.start, warning: { text, kind: "skipped", reason } });
  }
  return found.sort((a, b) => a.start - b.start).map(({ warning }) => warning);
}

// Scryfall's display options, which it refuses inside brackets whatever their value or
// minus sign, by an alias or shorthand too (`sort:`, `++`): "Display options may not be
// specified inside parentheses." (include: Oct 31, the rest Nov 2, 2026; Ronny, Oct 31:
// copy Scryfall). Not cheapest:, which Scryfall searches there.
const REFUSED_IN_BRACKETS = ["include", "order", "direction", "prefer", "unique", "display"];

function isBracketed(reading: SearchReading, term: Term): boolean {
  return reading.brackets.some(
    ({ start, end }) => start <= term.span.start && term.span.end <= end,
  );
}

// The search's include: terms with the value, by any of its spellings, anywhere, with
// a minus sign or without. include: changes what the whole search shows, wherever it
// sits, as on Scryfall.
function includes(part: Part | null, value: string): Term[] {
  if (!part) return [];
  if (part.type === "group") return part.parts.flatMap((inner) => includes(inner, value));
  const named =
    part.word === "include" &&
    part.treatment.kind === "searched" &&
    canonicalValue("include", part.value) === value;
  return named ? [part] : [];
}

// The search's prefer:, unique:, order: or direction: value (canonical), from its one
// searched term of that word, wherever it sits and with a minus sign or without, as on
// Scryfall (#136, #138, #140).
// Undefined without one; withLastOptions has left at most one.
function optionValue(reading: SearchReading, word: string): string | undefined {
  const term = reading.terms.find((found) => isSearchedOption(found, word));
  return term && canonicalValue(word, term.value);
}

// Whether the search holds a unique:art, the one that counts or one a later unique:
// replaces.
function hasUniqueArt(reading: SearchReading): boolean {
  return reading.terms.some(
    (term) =>
      term.word === "unique" &&
      (term.treatment.kind === "searched" || term.treatment.kind === "replaced") &&
      canonicalValue("unique", term.value) === "art",
  );
}

function isSearchedOption(term: Term, word: string): boolean {
  return term.word === word && term.treatment.kind === "searched";
}

// The part without its include:, prefer:, unique:, order: and direction: terms, which
// match no printing themselves; null when nothing is left. Any of them alone is refused
// as include: alone is: Scryfall answers each with "All of your terms were ignored."
// (Nov 2, 2026).
function withoutOptions(part: Part | null): Part | null {
  if (!part) return null;
  if (part.type === "term") return SHOWING_OPTIONS.includes(part.word) ? null : part;
  const parts = part.parts.map(withoutOptions).filter((kept) => kept !== null);
  return parts.length > 0 ? { ...part, parts } : null;
}

// The built options, which change what search shows, not which printings match.
const SHOWING_OPTIONS = ["include", "prefer", "unique", "order", "direction"];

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

// Whether a pair, or a printing, matches the part.
function condition(part: Part, side: Side, context: SearchContext): SQL {
  const test =
    part.type === "term" ? termCondition(part, side, context) : groupCondition(part, side, context);
  return part.negated ? sql`NOT (${test})` : test;
}

// Whether a pair, or a printing, matches every part of a group, or any one for `or`.
function groupCondition(group: Group, side: Side, context: SearchContext): SQL {
  const tests = group.parts.map((part) => condition(part, side, context));
  const join = group.join === "or" ? sql` OR ` : sql` AND `;
  return sql`(${sql.join(tests, join)})`;
}

// The word groups, each in a file of its own (docs/agents/search-words.md). A new
// group adds its file and one line here.
export const WORD_GROUPS: WordGroup[] = [
  setWords, // Sets, collector numbers, set types and oracle IDs (#70)
  blockWords, // Blocks and set groups (#71)
  rarityWords, // Rarity and EDHREC rank (#72)
  formatWords, // Formats and games (#73)
  dateWords, // Dates (#74)
  lookWords, // How a printing looks: artists (#78), wm, border and stamp (#79), frame (#80),
  // and the frame and border is: words (#94)
  contentWarningWords, // is:contentwarning (#81)
  layoutWords, // Layouts: is:split, is:token, … (#85); faces: is:dfc, is:meldpart, … (#86)
  typeRuleWords, // is:spell, permanent, historic, party and outlaw (#87)
  statManaRuleWords, // is:bear, vanilla, hybrid and phyrexian (#88)
  setKindWords, // Kinds of set: is:alchemy, masterpiece, memorabilia and funny (#90)
  flagWords, // Lists and flags: is:gamechanger, reserved, booster, promo, … (#89)
  promoKindWords, // Kinds of promo: is:prerelease, fnm, judge_gift, … (#91)
  pictureWords, // The picture: is:full, hires, textless, oversized and variation (#93)
  specialFoilWords, // Universes Beyond and the special foils: is:surgefoil, … (#92)
  fieldWords, // has: words for ID numbers and pictures: has:indicator, … (#96); text and
  // parts: has:artist, flavor, related, back, … (#97)
  defaultWords, // Default and atypical printings: is:default and is:atypical (#95)
  finishWords, // Copy words: the finishes, is:foil, nonfoil and etched (#107)
  languageWords, // Copy words: lang: (#108)
  priceWords, // Copy words: the prices, usd and shopprice (#109)
  shopWords, // Copy words: our own shop: (#110)
  tagWords, // Tags: otag: (#117), art: (#118), names, child and hidden tags (#119–#122)
  printCountWords, // A card's printing history: prints, sets, illustrations, … (#123)
  printedInWords, // A card's printing history: in: (#124)
  reprintWords, // A card's printing history: is:reprint, firstprint, unique and paperart (#125)
  newPrintingWords, // A card's printing history: new:rarity, art, artist, flavor and frame (#126)
  cheapestWords, // A card's cheapest printing: cheapest:usd (#144)
  landListWords, // Land nicknames, lists of card names: is:fetchland, dual, shockland, … (#127)
  commanderRoleWords, // Commander roles: is:commander, brawler, duelcommander, … (#130)
  cardShapeWords, // Card shapes: is:frenchvanilla, modal, etb and companion (#131)
  printingNicknameWords, // Printing nicknames: is:scryfallpreview, ff, fbb and extra (#132)
];

// Every group's entries of one kind in one list. A test checks that no two groups list
// the same entry, which would quietly replace one group's with the other's.
function fromEveryGroup<K extends keyof WordGroup>(kind: K): NonNullable<WordGroup[K]> {
  const lists = WORD_GROUPS.map((group) => group[kind]);
  return Object.assign({}, ...lists);
}

const groupConditions = fromEveryGroup("conditions");
const groupChecks = fromEveryGroup("checks");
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

// What makes the copy word's conditions, when the term is one.
function copyConditionMaker(term: Term): ((term: Term) => CopyCondition) | undefined {
  return groupEntry(term, groupCopyConditions, groupCopyIsWords);
}

function hasCopyWord(part: Part): boolean {
  if (part.type === "group") return part.parts.some(hasCopyWord);
  return copyConditionMaker(part) !== undefined;
}

// One side of a copy word's conditions, with NEEDS_A_COPY as null (word-group.ts).
function copySide(copyCondition: CopyCondition, side: Side): SQL {
  const test = copyCondition[side];
  return test === NEEDS_A_COPY ? sql`NULL::boolean` : test;
}

function termCondition(term: Term, side: Side, context: SearchContext): SQL {
  // A number word's value with a plus sign: the words module ignored it with : or =,
  // and with any other comparison it finds nothing, as on Scryfall.
  if (isPlusSignedNumber(term.word, term.value)) return sql`false`;
  const makeCopyCondition = copyConditionMaker(term);
  if (makeCopyCondition) return copySide(makeCopyCondition(term), side);
  if (term.word === "name") return nameCondition(term);
  if (term.word === "c" || term.word === "id" || term.word === "produces") {
    return colourCondition(term);
  }
  if (term.word === "m") return manaCondition(term);
  if (term.word === "devotion") return devotionCondition(term);
  if (term.word === "mv") return manaValueCondition(term);
  if (isStat(term.word)) return statCondition(term.word, term);
  if (term.word === "t") return typeCondition(term);
  if (term.word === "o" || term.word === "fo") return rulesTextCondition(term);
  if (term.word === "kw") return keywordCondition(term);
  if (term.word === "ft") return flavourTextCondition(term);
  const makeCondition = groupEntry(term, groupConditions, groupIsWords);
  if (makeCondition) return makeCondition(term, context);
  throw new Error(`search has no condition for ${term.typed}:${term.value}`);
}

interface PageRow {
  total: number | string;
  left_out: number | string;
  // Null on the one row a page past the last returns, which carries only the total;
  // the other columns are null with it.
  scryfall_id: string | null;
  oracle_id: string | null;
  name: string;
  set_code: string;
  collector_number: string;
  released_at: string;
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
  cards: card,
  prints: sql`${cardPrinting.scryfallId}`,
  // Every face's illustration ID, as Scryfall tells a two-faced printing's artworks apart
  // by its back too, and whether its back repeats its front's, as Scryfall tells a token
  // with one picture on both faces from a one-faced one with that picture; whatever the
  // card, as two cards sharing a picture are one result; and every printing with no art
  // is one result, an empty list (research note §2, "unique:art"). Never null, so `IN`
  // finds it. As one text, `{id,id}false`, not a row of the two: Postgres can't hash a
  // row for inStock's IN, and looked up each artwork's shops one by one instead
  // (game:paper unique:art past the 5-second limit with shops' stock, 1.5 s as text).
  art: sql`${cardPrinting.illustrationIds}::text || ${backRepeatsFront}::text`,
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
  db: Db,
  { fitting, includeUnstocked, preference, order, page, pageSize }: FindOptions,
): Promise<{ cards: SearchCard[]; total: number; leftOut: number }> {
  // One statement finds the page and the total, so the limit covers the whole search.
  return withTimeLimit(db, TIME_LIMIT_MS, async (tx) => {
    const found = await rows<PageRow>(
      tx,
      sql`
        WITH ${matchingAndFitting(fitting)},
        ${resultShops()},
        -- One printing per result: a card's representative printing (representative.ts),
        -- or with unique:prints the printing itself, or with unique:art an artwork's
        -- printing picked the same way.
        results AS (
          SELECT DISTINCT ON (result) *, ${inStock(sql`matching.result`)} AS in_stock
          FROM matching
          ORDER BY result, ${representativeOrder(preference)}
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
        )
        -- The counts joined to the page, so a page past the last still has a row.
        SELECT counted.total, counted.left_out, placed.scryfall_id, placed.oracle_id,
          placed.name, placed.set_code, placed.collector_number,
          placed.released_at::text AS released_at, placed.in_stock,
          ${shopsJson(sql`placed.result`)} AS shops
        FROM (
          SELECT (SELECT count(*) FROM kept) AS total,
            (SELECT count(*) FROM results) - (SELECT count(*) FROM kept) AS left_out
        ) AS counted
        LEFT JOIN placed ON true
        ORDER BY placed.place`,
    );
    const cards = found.flatMap((row): SearchCard[] =>
      row.scryfall_id === null
        ? []
        : [
            {
              oracleId: row.oracle_id,
              name: row.name,
              printing: {
                scryfallId: row.scryfall_id,
                setCode: row.set_code,
                collectorNumber: row.collector_number,
                releasedAt: row.released_at,
              },
              inStock: row.in_stock,
              shops: readShops(row.shops),
            },
          ],
    );
    const counts = found[0];
    return { cards, total: Number(counts?.total ?? 0), leftOut: Number(counts?.left_out ?? 0) };
  });
}

// Postgres stops a statement past its timeout with "query_canceled" (57014).
function isStatementTimeout(error: unknown): boolean {
  return causeWithCode(error, "57014") !== undefined;
}

const INVALID_REGULAR_EXPRESSION = "2201B";

// The error, or one of its causes, with the Postgres error code. Drizzle wraps the
// driver's error in its own, so look through the causes.
function causeWithCode(error: unknown, code: string): Error | undefined {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if ((cause as { code?: unknown }).code === code) return cause;
  }
  return undefined;
}
