import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import { search, type SearchWarning } from "@/db/search/engine";
import { openTestDatabase, resetScryfall, resetShops, resetTags, type TestDatabase } from "./db";
import type { DigitalPrinting } from "@/lib/scryfall/printings";
import { importSnapshot, importTags, loadDigitalPrintings, type TestTag } from "./search-fixtures";

// What the search word test files share: their fixture sets and printings, loaded
// through the Scryfall import before each test (#426), and the ways to search them. A
// test file calls searchData() once, at its top.

// The test file's database, from its beforeAll on.
export let database: TestDatabase;

// The fixture card expectIgnored finds alongside the word it ignores.
let control: string;

// The fixture printings, for everyPrinting.
let fixturePrintings: { set: string; collector_number: string }[];

export function searchData(fixtures: {
  // Scryfall's set lines, when the test file needs its sets.
  sets?: string[];
  printings: string[];
  // Tags tagging those printings, loaded through the tag import, when the test file
  // needs them.
  tags?: TestTag[];
  // Digital-only printings, as the Scryfall import keeps them for the print counts.
  digitalPrintings?: DigitalPrinting[];
  control: string;
}): void {
  control = fixtures.control;
  fixturePrintings = fixtures.printings.map(
    (line) => JSON.parse(line) as { set: string; collector_number: string },
  );

  beforeAll(async () => {
    database = await openTestDatabase();
  });

  beforeEach(async () => {
    await resetShops(database);
    await resetScryfall(database);
    await importSnapshot(database, { sets: fixtures.sets, printings: fixtures.printings });
    if (fixtures.digitalPrintings) await loadDigitalPrintings(database, fixtures.digitalPrintings);
    if (fixtures.tags) {
      await resetTags(database);
      await importTags(database, fixtures.tags, fixtures.printings);
    }
  });

  afterAll(async () => {
    await database.close();
  });
}

// These tests load no stock, so they search every card (decision 60).
export async function find(text: string) {
  const searched = `${text} include:unstocked`;
  const result = await search(database.db, { text: searched });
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

export const names = async (text: string) => (await find(text)).cards.map((card) => card.name);

// The card and the printing that represents it, as "name set number": the newest of its
// matching printings.
export const printings = async (text: string) =>
  (await find(text)).cards.map(
    (card) => `${card.name} ${card.printing.setCode} ${card.printing.collectorNumber}`,
  );

// Every fixture printing `text` finds, as "name set number", sorted: a search shows one
// printing a card, so this searches for each fixture printing in turn.
export async function everyPrinting(text: string): Promise<string[]> {
  const found = await Promise.all(
    fixturePrintings.map((printing) =>
      printings(`(${text}) s:${printing.set} cn:"${printing.collector_number}"`),
    ),
  );
  return found.flat().sort();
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

// The cards or printings in `every` but those `left` out.
export const others = (every: string[], ...left: string[]) =>
  every.filter((item) => !left.includes(item));

// The search with the extras shown that it would leave out (#98), for tests that search
// tokens, art-series cards and the like along with other cards, as Scryfall's numbers
// with --extras do.
export const withExtras = (text: string) => `${text} include:extras`;

export const namesWithExtras = async (text: string) => names(withExtras(text));

// Ignored with the warning, while the rest of the search (`!"<control card>"`) runs.
export async function expectIgnored(text: string, reason: string) {
  const before = `!"${control}" `;
  const result = await find(`${before}${text}`);
  expect(
    result.cards.map((card) => card.name),
    text,
  ).toEqual([control]);
  const span = placeAfter(before, text);
  expect(result.warnings, text).toEqual([{ text, kind: "unknown", reason, span }]);
}

// Where `text` sits in a search text that starts with `before` and goes on with it: a
// warning's place (#179).
export function placeAfter(before: string, text: string) {
  return { start: before.length, end: before.length + text.length };
}
