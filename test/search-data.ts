import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import {
  search,
  type SearchCard,
  type SearchRequest,
  type SearchWarning,
} from "@/db/search/engine";
import {
  layeredLoad,
  openTestDatabase,
  resetScryfall,
  resetShops,
  resetTags,
  type TestDatabase,
  watchDatabaseWrites,
  type WatchedDatabase,
} from "./db";
import { importSnapshot, importTags, type TestTag } from "./search-fixtures";

// Call searchData at the top of a test file or describe. Its fixtures load through the
// Scryfall import (#426) before the first test and again after a test that wrote to them;
// after a test that wrote only shops and stock, those tables are emptied instead. Its
// `also` adds a describe's own load on top.

// The test file's database, from its beforeAll on.
export let database: TestDatabase;

// The fixture card expectIgnored finds alongside the word it ignores, and the search
// that finds it.
let control: string;
let controlSearch: string;

export function searchData(fixtures: {
  sets?: string[];
  printings: string[];
  // Tags tagging those printings, loaded through the tag import, when the test file
  // needs them.
  tags?: TestTag[];
  // Digital-only printings' lines, for the print counts and kw:, in the same card file.
  digitalPrintings?: string[];
  control: string;
  controlSearch?: string;
}): { also(extra: () => Promise<void>): void } {
  control = fixtures.control;
  controlSearch = fixtures.controlSearch ?? `!"${control}"`;
  let writes: WatchedDatabase;

  const load = async () => {
    await resetShops(database);
    await resetScryfall(database);
    await importSnapshot(database, {
      sets: fixtures.sets,
      printings: fixtures.printings,
      digitalPrintings: fixtures.digitalPrintings,
    });
    if (fixtures.tags) {
      await resetTags(database);
      await importTags(database, fixtures.tags, fixtures.printings);
    }
  };

  beforeAll(async () => {
    database = await openTestDatabase();
    writes = await watchDatabaseWrites(database, {
      leftEmpty: [
        "shop",
        "shop_weekly_event",
        "shop_click",
        "stock_line",
        "dropped_stock_line",
        "stock_arrival",
      ],
    });
  });

  const layers = layeredLoad(load);
  beforeEach(() => writes.loadUnlessHeld(layers.current()));

  afterAll(async () => {
    await database.close();
  });
  return { also: layers.also };
}

// These tests load no stock, so they search every card (decision 60).
export async function find(text: string, options: Omit<SearchRequest, "text"> = {}) {
  const searched = `${text} include:unstocked`;
  const result = await search(database.db, { text: searched, ...options });
  expectPlaced(searched, result.warnings);
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result;
}

// Each warning sits where its text is in the search text (#179).
export function expectPlaced(text: string, warnings: SearchWarning[]): void {
  for (const warning of warnings) {
    expect(text.slice(warning.span.start, warning.span.end), text).toBe(warning.text);
  }
}

export const cardNames = (result: { cards: SearchCard[] }) => result.cards.map((card) => card.name);

export const names = async (text: string) => cardNames(await find(text));

// Each search finds these cards, by name.
export async function expectNames(texts: readonly string[], expected: readonly string[]) {
  for (const text of texts) expect(await names(text), text).toEqual(expected);
}

// The search finds these cards, by name, with no warning.
export async function expectFinds(text: string, expected: readonly string[]) {
  const result = await find(text);
  expect(cardNames(result), text).toEqual(expected);
  expect(result.warnings, text).toEqual([]);
}

// The search finds what `same` finds, with no warning.
export async function expectSame(text: string, same: string) {
  await expectFinds(text, await names(same));
}

export async function expectNameSearch(text: string, name: string) {
  const expected = await find(`name:${name}`);
  const result = await find(text);
  expect(result.cards, text).toEqual(expected.cards);
  expect(result.warnings, text).toEqual([]);
}

const printingLine = (card: SearchCard) =>
  `${card.name} ${card.printing.setCode} ${card.printing.collectorNumber}`;

export const printings = async (text: string) => (await find(text)).cards.map(printingLine);

// Every fixture printing `text` finds, as "name set number", sorted: unique:prints shows
// each printing rather than one a card, and include:extras shows the extras (#98) too.
export async function everyPrinting(
  text: string,
  { includeUnstocked = true, expectNoWarnings = false } = {},
): Promise<string[]> {
  const searched = includeUnstocked
    ? `(${text}) unique:prints include:extras include:unstocked`
    : `(${text}) unique:prints include:extras`;
  const result = await search(database.db, { text: searched });
  expectPlaced(searched, result.warnings);
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  if (expectNoWarnings) expect(result.warnings, text).toEqual([]);
  // search returns one page.
  expect(result.cards).toHaveLength(result.total);
  return result.cards.map(printingLine).sort();
}

// Every fixture card, by name, as `search` finds them (names, or namesWithExtras): the
// test file's fixtures have `count` cards, none with a content warning.
export async function everyCard(
  count: number,
  search: (text: string) => Promise<string[]> = names,
): Promise<string[]> {
  const all = await search("-is:contentwarning");
  expect(all).toHaveLength(count);
  return all;
}

export const others = (every: string[], ...left: string[]) =>
  every.filter((item) => !left.includes(item));

// The search with the extras shown that it would leave out (#98), for tests that search
// tokens, art-series cards and the like along with other cards, as Scryfall's numbers
// with --extras do.
export const withExtras = (text: string) => `${text} include:extras`;

export const namesWithExtras = async (text: string) => names(withExtras(text));

// Ignored with the warning, while the rest of the search (the control search) runs.
export async function expectIgnored(text: string, reason: string, kind = "unknown") {
  const before = `${controlSearch} `;
  const result = await find(`${before}${text}`);
  expect(cardNames(result), text).toEqual([control]);
  const span = placeAfter(before, text);
  expect(result.warnings, text).toEqual([{ text, kind, reason, span }]);
}

// Where `text` sits in a search text that starts with `before` and goes on with it: a
// warning's place (#179).
export function placeAfter(before: string, text: string) {
  return { start: before.length, end: before.length + text.length };
}
