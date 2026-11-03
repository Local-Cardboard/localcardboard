import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { search, WORD_GROUPS, type SearchRequest } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import { searchWords } from "@/lib/search/words";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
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

// The fitting copy rule (decisions 65, 68 and 74; spec #35, "The fitting copy rule")
// and its first copy words, the finishes (#107). The whole search is tested against
// each pair of a printing and one of its copies at a counted shop; a card is in stock
// when one pair passes. A card with no fitting copy is tested on the printing alone.

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, [...searchLines, ...copyLines]);
});

afterAll(async () => {
  await database.close();
});

async function find(text: string, options: Omit<SearchRequest, "text"> = {}) {
  const result = await search(database.db, { text, ...options });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result;
}

const names = async (text: string, options: Omit<SearchRequest, "text"> = {}) =>
  (await find(text, options)).cards.map((card) => card.name);

// Each card's name, whether it's in stock, and its shops' slugs.
const shown = async (text: string, options: Omit<SearchRequest, "text"> = {}) =>
  (await find(text, options)).cards.map((card) => [
    card.name,
    card.inStock,
    card.shops.map((shop) => shop.slug),
  ]);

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
    expect(await shown("shock is:foil")).toEqual([["Shock", true, ["test-midtown"]]]);
    expect(await shown("shock is:nonfoil")).toEqual([["Shock", true, ["test-downtown"]]]);
  });

  it("count a copy only at a counted shop, on an in-stock line", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, finish: "nonfoil" },
      { shop: "test-midtown", scryfallId: shock, finish: "foil", quantity: 0 },
      { shop: "test-unlisted", scryfallId: shock, finish: "foil" },
      { shop: "test-oklahoma-city", scryfallId: shock, finish: "foil" },
    ]);
    expect(await shown("shock is:foil")).toEqual([["Shock", true, ["test-oklahoma-city"]]]);
    expect(await find("shock is:foil", { area: tulsa })).toMatchObject({
      total: 0,
      leftOut: 1,
    });
  });

  it("is:etched, or is:etch, finds the etched copy of a printing in all three finishes", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: swords, finish: "nonfoil" },
      { shop: "test-downtown", scryfallId: swords, finish: "foil" },
      { shop: "test-midtown", scryfallId: swords, finish: "etched" },
    ]);
    for (const text of ["swords is:etched", "swords is:etch"]) {
      expect(await shown(text)).toEqual([["Swords to Plowshares", true, ["test-midtown"]]]);
    }
  });

  it("has: and not: follow is:", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: shock, finish: "nonfoil" }]);
    expect(await find("shock has:foil")).toMatchObject({ total: 0, leftOut: 1 });
    expect(await shown("shock not:foil")).toEqual([["Shock", true, ["test-downtown"]]]);
  });
});

describe("negation and or", () => {
  it("work pair by pair: -is:foil finds a nonfoil copy of a printing that comes in foil", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: shock, finish: "nonfoil" }]);
    expect(await shown("shock -is:foil")).toEqual([["Shock", true, ["test-downtown"]]]);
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
    expect(await shown("shock is:foil is:nonfoil include:unstocked")).toEqual([
      ["Shock", false, []],
    ]);
  });
});

describe("a card with no fitting copy", () => {
  it("is tested on the printing: a finish word asks whether it comes in that finish", async () => {
    expect(await find("is:foil (wasteland or shock)")).toMatchObject({ total: 0, leftOut: 1 });
    expect(await shown("is:foil (wasteland or shock) include:unstocked")).toEqual([
      ["Shock", false, []],
    ]);
    expect(await names("-is:foil (wasteland or shock) include:unstocked")).toEqual(["Wasteland"]);
    expect(await names("is:nonfoil (mox or swords) include:unstocked")).toEqual([
      "Swords to Plowshares",
    ]);
    expect(await names("is:etched (mox or swords or shock) include:unstocked")).toEqual([
      "Mox Opal",
      "Swords to Plowshares",
    ]);
  });

  it("includes a card whose copies all fail, though the printing matches", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: moxOpal, finish: "etched" }]);
    // Mox Opal's only printing is etched, so -is:etched can't match it either way.
    expect(await find("mox -is:etched include:unstocked")).toMatchObject({ total: 0 });
    await loadStock(database, [{ shop: "test-downtown", scryfallId: shock, finish: "nonfoil" }]);
    expect(await shown("shock is:foil include:unstocked")).toEqual([["Shock", false, []]]);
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

describe("copy words", () => {
  // docs/agents/search-words.md, "Copy words": a word the words module marks as a copy
  // word is answered by a group's copy conditions, and no other word is.
  it("are answered by copy conditions, and only they are", () => {
    const copyWords = Object.entries(searchWords).flatMap(([word, spec]) =>
      spec.kind === "copy" && spec.built ? [word] : [],
    );
    const copyIsWords = Object.entries(searchWords.is?.values ?? {}).flatMap(([value, spec]) =>
      spec.kind === "copy" && spec.built ? [value] : [],
    );
    const answered = (kind: "copyConditions" | "copyIsWords") =>
      WORD_GROUPS.flatMap((group) => Object.keys(group[kind] ?? {})).toSorted();
    expect(answered("copyConditions")).toEqual(copyWords.toSorted());
    expect(answered("copyIsWords")).toEqual(copyIsWords.toSorted());
  });
});
