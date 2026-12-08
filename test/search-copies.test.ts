import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { search, type SearchRequest } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import {
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
  watchDatabaseWrites,
  type WatchedDatabase,
} from "./db";
import { cardNames } from "./search-data";
import {
  copyLines,
  downtownTulsa,
  idIn,
  loadPrintings,
  loadStock,
  printingId,
  searchLines,
  testShops,
} from "./search-fixtures";

// The fitting copy rule (decisions 65, 68 and 73; spec #35, "The fitting copy rule")
// and its first copy words, the finishes (#107). The whole search is tested against
// each pair of a printing and one of its copies at a counted shop; a card is in stock
// when one pair passes. A card with no fitting copy is tested on the printing alone.

let database: TestDatabase;
let writes: WatchedDatabase;

const load = async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, [...searchLines, ...copyLines]);
};

beforeAll(async () => {
  database = await openTestDatabase();
  writes = await watchDatabaseWrites(database, {
    leftEmpty: ["stock_line", "dropped_stock_line", "stock_arrival"],
  });
});

beforeEach(() => writes.loadUnlessHeld(load));
afterAll(() => database.close());

async function find(text: string, options: Omit<SearchRequest, "text"> = {}) {
  const result = await search(database.db, { text, ...options });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result;
}

const names = async (text: string) => cardNames(await find(text));

// Each card's name, whether it's in stock, and its shops' slugs.
const shown = async (text: string) =>
  (await find(text)).cards.map((card) => [
    card.name,
    card.inStock,
    card.shops.map((shop) => shop.slug),
  ]);

// The card, in stock at that shop alone; or Shock, with no fitting copy.
const at = (shop: string, name = "Shock") => [[name, true, [shop]]];
const SHOCK_UNSTOCKED = [["Shock", false, []]];

// Ten miles around downtown Tulsa: the downtown and midtown test shops, not Oklahoma City's.
const tulsa = { place: downtownTulsa, miles: 10 };

// Shock (m21 159) comes in nonfoil and foil; Wasteland (tmp 330) in nonfoil alone.
const shock = printingId("Shock");
const swords = idIn(copyLines, "Swords to Plowshares");
const moxOpal = idIn(copyLines, "Mox Opal");

describe("the finish words", () => {
  it("test the copy's finish, not the printing's", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, finish: "nonfoil" },
      { shop: "test-midtown", scryfallId: shock, finish: "foil" },
    ]);
    expect(await shown("shock is:foil")).toEqual(at("test-midtown"));
    expect(await shown("shock is:nonfoil")).toEqual(at("test-downtown"));
  });

  it("count a copy only at a counted shop, on an in-stock line", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, finish: "nonfoil" },
      { shop: "test-midtown", scryfallId: shock, finish: "foil", quantity: 0 },
      { shop: "test-unlisted", scryfallId: shock, finish: "foil" },
      { shop: "test-oklahoma-city", scryfallId: shock, finish: "foil" },
    ]);
    expect(await shown("shock is:foil")).toEqual(at("test-oklahoma-city"));
    expect(await find("shock is:foil", { area: tulsa })).toMatchObject({ total: 0, leftOut: 1 });
  });

  it("is:etched, or is:etch, finds the etched copy of a printing in all three finishes", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: swords, finish: "nonfoil" },
      { shop: "test-downtown", scryfallId: swords, finish: "foil" },
      { shop: "test-midtown", scryfallId: swords, finish: "etched" },
    ]);
    // As on Scryfall.
    for (const text of ["swords is:etched", "swords is:etch", "swords is:etchedfoil"]) {
      expect(await shown(text)).toEqual(at("test-midtown", "Swords to Plowshares"));
    }
  });

  it("has: and not: follow is:", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: shock, finish: "nonfoil" }]);
    expect(await find("shock has:foil")).toMatchObject({ total: 0, leftOut: 1 });
    expect(await shown("shock not:foil")).toEqual(at("test-downtown"));
  });
});

describe("negation and or", () => {
  it("work pair by pair: -is:foil finds a nonfoil copy of a printing that comes in foil", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: shock, finish: "nonfoil" }]);
    expect(await shown("shock -is:foil")).toEqual(at("test-downtown"));
  });

  it("is:foil or a printing word finds both kinds", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, finish: "foil" },
      // A Dragon, in nonfoil.
      { shop: "test-midtown", scryfallId: printingId("Boltwing Marauder") },
      // Neither.
      { shop: "test-midtown", scryfallId: printingId("Firebolt") },
    ]);
    expect(await shown("is:foil or t:dragon")).toEqual([
      ["Boltwing Marauder", true, ["test-midtown"]],
      ["Shock", true, ["test-downtown"]],
    ]);
  });

  it("never split one search across two copies", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, finish: "nonfoil" },
      { shop: "test-downtown", scryfallId: shock, finish: "foil" },
    ]);
    // No copy is both; the printing comes in both, so it shows with include:unstocked.
    expect(await find("shock is:foil is:nonfoil")).toMatchObject({ total: 0, leftOut: 1 });
    expect(await shown("shock is:foil is:nonfoil include:unstocked")).toEqual(SHOCK_UNSTOCKED);
  });
});

describe("a card with no fitting copy", () => {
  it("is tested on the printing: a finish word asks whether it comes in that finish", async () => {
    expect(await find("is:foil (wasteland or shock)")).toMatchObject({ total: 0, leftOut: 1 });
    expect(await shown("is:foil (wasteland or shock) include:unstocked")).toEqual(SHOCK_UNSTOCKED);
    expect(await names("-is:foil (wasteland or shock) include:unstocked")).toEqual(["Wasteland"]);
    const nonfoil = await names("is:nonfoil (mox or swords) include:unstocked");
    expect(nonfoil).toEqual(["Swords to Plowshares"]);
    const etched = await names("is:etched (mox or swords or shock) include:unstocked");
    expect(etched).toEqual(["Mox Opal", "Swords to Plowshares"]);
  });

  it("includes a card whose copies all fail, though the printing matches", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: moxOpal, finish: "etched" }]);
    // Mox Opal's only printing is etched, so -is:etched can't match it either way.
    expect(await find("mox -is:etched include:unstocked")).toMatchObject({ total: 0 });
    await loadStock(database, [{ shop: "test-downtown", scryfallId: shock, finish: "nonfoil" }]);
    expect(await shown("shock is:foil include:unstocked")).toEqual(SHOCK_UNSTOCKED);
  });
});

describe("a card's shops", () => {
  it("are those with a fitting copy, each with the lowest price among them", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, finish: "nonfoil", shopPrice: "0.25" },
      { shop: "test-downtown", scryfallId: shock, finish: "foil", shopPrice: "3.00" },
      { shop: "test-midtown", scryfallId: shock, finish: "nonfoil", shopPrice: "0.30" },
    ]);
    const [card] = (await find("shock is:foil")).cards;
    expect(card?.shops).toEqual([
      { slug: "test-downtown", name: "Test Downtown Games", lowestShopPrice: "3.00" },
    ]);
    const [all] = (await find("shock")).cards;
    expect(all?.shops.map((shop) => [shop.slug, shop.lowestShopPrice])).toEqual([
      ["test-downtown", "0.25"],
      ["test-midtown", "0.30"],
    ]);
  });
});
