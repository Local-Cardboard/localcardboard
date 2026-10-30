import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import { search } from "@/db/search/engine";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { loadPrintings, loadSets, setListLines, setsLines } from "./search-fixtures";

// What the test files for the set, block, rarity, format and date words share: the
// fixture sets and their printings, and the ways to search them. A test file calls
// searchSetData() once, at its top.

// The test file's database, from its beforeAll on.
export let database: TestDatabase;

export function searchSetData(): void {
  beforeAll(async () => {
    database = await openTestDatabase();
  });

  beforeEach(async () => {
    await resetShops(database);
    await resetScryfall(database);
    await loadSets(database, setListLines);
    await loadPrintings(database, setsLines);
  });

  afterAll(async () => {
    await database.close();
  });
}

// These tests load no stock, so they search every card (decision 60).
export async function find(text: string) {
  const result = await search(database.db, { text: `${text} include:unstocked` });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result;
}

export const names = async (text: string) => (await find(text)).cards.map((card) => card.name);

// The card and the printing that represents it: the newest of its matching printings.
export const printings = async (text: string) =>
  (await find(text)).cards.map(
    (card) => `${card.name} ${card.printing.setCode} ${card.printing.collectorNumber}`,
  );

// Ignored with the warning, while the rest of the search (`!"Sol Ring"`) runs.
export async function expectIgnored(text: string, reason: string) {
  const result = await find(`!"Sol Ring" ${text}`);
  expect(
    result.cards.map((card) => card.name),
    text,
  ).toEqual(["Sol Ring"]);
  expect(result.warnings, text).toEqual([{ text, kind: "unknown", reason }]);
}

// Every fixture printing `text` finds: a search shows one printing a card, so this
// searches each fixture set in turn.
export async function everyPrinting(text: string) {
  const sets = [...new Set(setsLines.map((line) => (JSON.parse(line) as { set: string }).set))];
  const found = await Promise.all(sets.map((set) => printings(`(${text}) s:${set}`)));
  return found.flat();
}

export const EMERITUS = "Emeritus of Conflict // Lightning Bolt";
