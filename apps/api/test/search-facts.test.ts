import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import {
  readSearchFactsFreshness,
  refreshCheapestUsd,
  refreshSearchFacts,
} from "@/db/search-facts";
import { openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import {
  digitalHistoryLines,
  digitalHistorySetLines,
  editedLine,
  historyDigitalLines,
  historyId,
  historyLines,
  importSnapshot,
  loadPrices,
  loadPrintings,
  markMissing,
  printingId,
  searchLine,
  searchLines,
} from "./search-fixtures";

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetScryfall(database);
});

afterAll(async () => {
  await database.close();
});

async function names(text: string): Promise<string[]> {
  const result = await search(database.db, { text: `${text} include:unstocked` });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result.cards.map((card) => card.name);
}

describe("precomputed search facts and staleness fallback", () => {
  it("populates card and printing search facts on Scryfall import and falls back immediately on direct SQL mutations", async () => {
    await importSnapshot(database, {
      sets: digitalHistorySetLines,
      printings: [...historyLines, ...digitalHistoryLines],
      digitalPrintings: historyDigitalLines,
    });

    expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: true, prices: true });
    expect(await names("prints=17")).toEqual(["Shivan Dragon"]);
    expect(await names("paperprints=13")).toEqual(["Shivan Dragon"]);
    expect(await names("sets=14")).toEqual(["Shivan Dragon"]);
    expect(await names("papersets=11")).toEqual(["Shivan Dragon"]);
    expect(await names("illustrations=6")).toEqual(["Shivan Dragon"]);
    expect(await names("is:unique")).toEqual(["Brine Hag", "Mardu Hateblade"]);
    expect(await names("new:art -new:artist")).toEqual(["Shivan Dragon"]);
    expect(await names("sets>tou")).toEqual(["Shivan Dragon"]);

    // Direct mutation to card_printing invalidates both cards and prices via trigger.
    await markMissing(database, [historyId("sld", "7180")]);
    expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: false, prices: false });

    // Live SQL fallback immediately reflects the missing printing with zero staleness.
    expect(await names("prints=16")).toEqual(["Shivan Dragon"]);
    expect(await names("illustrations=5")).toEqual(["Shivan Dragon"]);
    expect(await names("new:art -new:artist")).toEqual([]);

    // Refreshing brings facts back to fresh and keeps exact parity.
    await refreshSearchFacts(database.db);
    expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: true, prices: true });
    expect(await names("prints=16")).toEqual(["Shivan Dragon"]);
    expect(await names("illustrations=5")).toEqual(["Shivan Dragon"]);
    expect(await names("new:art -new:artist")).toEqual([]);
  });

  it("refreshes cheapest_usd on price import and falls back immediately on direct card_price mutations", async () => {
    await importSnapshot(database, { printings: searchLines });
    const lea = printingId("Lightning Bolt", "lea");
    const m11 = printingId("Lightning Bolt", "m11");

    await loadPrices(database, [
      { scryfallId: lea, finish: "nonfoil", price: "630.00" },
      { scryfallId: m11, finish: "nonfoil", price: "1.04" },
    ]);
    expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: true, prices: true });

    const cheapestSet = async () => {
      const result = await search(database.db, {
        text: '!"Lightning Bolt" cheapest:usd unique:prints include:unstocked',
      });
      if (!result.ok) throw new Error(result.message);
      return result.cards
        .filter((card) => card.name === "Lightning Bolt")
        .map((card) => card.printing.setCode);
    };
    expect(await cheapestSet()).toEqual(["m11"]);

    // Direct price update invalidates only prices, keeping cards fresh.
    await database.rows(
      sql`UPDATE card_price SET price = 0.50 WHERE scryfall_id = ${lea}::uuid AND finish = 'nonfoil'`,
    );
    expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: true, prices: false });
    expect(await cheapestSet()).toEqual(["lea"]);

    // Refreshing cheapest_usd restores prices freshness with the new cheapest printing.
    await refreshCheapestUsd(database.db);
    expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: true, prices: true });
    expect(await cheapestSet()).toEqual(["lea"]);
  });

  it("keeps prices stale when a price import runs after a direct printing mutation", async () => {
    await importSnapshot(database, { printings: searchLines });
    const lea = printingId("Lightning Bolt", "lea");
    const m11 = printingId("Lightning Bolt", "m11");

    await loadPrintings(database, [editedLine(searchLine("Shock"), 999, { set: "m21" })]);
    expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: false, prices: false });

    await loadPrices(database, [
      { scryfallId: lea, finish: "nonfoil", price: "0.25" },
      { scryfallId: m11, finish: "nonfoil", price: "1.04" },
    ]);
    expect(await readSearchFactsFreshness(database.db)).toEqual({ cards: false, prices: false });

    const result = await search(database.db, {
      text: '!"Lightning Bolt" cheapest:usd unique:prints include:unstocked',
    });
    if (!result.ok) throw new Error(result.message);
    expect(
      result.cards
        .filter((card) => card.name === "Lightning Bolt")
        .map((card) => card.printing.setCode),
    ).toEqual(["lea"]);
  });
});
