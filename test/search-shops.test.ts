import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { search, type SearchRequest } from "@/db/search/engine";
import { lookUpShops, loadShops } from "@/db/shops";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { placeAfter } from "./search-data";
import {
  loadPrintings,
  loadStock,
  printingId,
  searchLines,
  testShops,
  tulsaArea,
} from "./search-fixtures";

// Our own shop: word (#110; decisions 68 and 74), a copy word under the fitting copy
// rule (search-copies.test.ts), and the shop lookup behind it, which M5's as-you-type
// list will use too. The test shops: Test Downtown Games and Test Midtown Cards inside
// the Tulsa area, Test OKC Collectibles outside it, Test Unlisted Hobby not listed.

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, searchLines);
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

const shock = printingId("Shock");
const wasteland = printingId("Wasteland");

describe("the shop lookup", () => {
  const slugs = async (text: string, area?: typeof tulsaArea) =>
    (await lookUpShops(database.db, text, area)).map((shop) => shop.slug);

  it("finds a listed shop by its slug or part of its name, ignoring case", async () => {
    expect(await slugs("test-downtown")).toEqual(["test-downtown"]);
    expect(await slugs("TEST-Midtown")).toEqual(["test-midtown"]);
    expect(await slugs("downtown GAMES")).toEqual(["test-downtown"]);
    expect(await slugs("okc")).toEqual(["test-oklahoma-city"]);
    // Part of a slug isn't enough: no shop's name holds "oklahoma".
    expect(await slugs("oklahoma")).toEqual([]);
  });

  it("finds every shop the text names, and never an unlisted one", async () => {
    expect(await slugs("test")).toEqual(["test-downtown", "test-midtown", "test-oklahoma-city"]);
    expect(await slugs("unlisted")).toEqual([]);
    expect(await slugs("nowhere")).toEqual([]);
    // The text is plain text, not a LIKE pattern.
    expect(await slugs("%")).toEqual([]);
    expect(await slugs("test_downtown")).toEqual([]);
  });

  it("finds only shops inside the search area, nearest first, with their distance", async () => {
    const found = await lookUpShops(database.db, "test", tulsaArea);
    expect(found.map(({ slug, name }) => [slug, name])).toEqual([
      ["test-downtown", "Test Downtown Games"],
      ["test-midtown", "Test Midtown Cards"],
    ]);
    expect(found[0]!.distanceMiles).toBeCloseTo(0.67, 1);
    expect(found[1]!.distanceMiles).toBeCloseTo(5.5, 0);
    expect(await slugs("okc", tulsaArea)).toEqual([]);
  });

  it("gives no distance without an area", async () => {
    expect(await lookUpShops(database.db, "test-downtown")).toEqual([
      { slug: "test-downtown", name: "Test Downtown Games" },
    ]);
  });
});

describe("shop:", () => {
  beforeEach(async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock },
      { shop: "test-midtown", scryfallId: shock },
      { shop: "test-oklahoma-city", scryfallId: shock },
      { shop: "test-midtown", scryfallId: wasteland },
    ]);
  });

  it("finds a card only through copies at the shop it names", async () => {
    expect(await shown("shop:test-downtown")).toEqual([["Shock", true, ["test-downtown"]]]);
    expect(await shown('shop:"midtown CARDS"')).toEqual([
      ["Shock", true, ["test-midtown"]],
      ["Wasteland", true, ["test-midtown"]],
    ]);
    expect(await shown("shock shop=OKC")).toEqual([["Shock", true, ["test-oklahoma-city"]]]);
  });

  it("matches copies at any shop a text names", async () => {
    expect(await shown("shock shop:test")).toEqual([
      ["Shock", true, ["test-downtown", "test-midtown", "test-oklahoma-city"]],
    ]);
  });

  it("works pair by pair with negation and or", async () => {
    expect(await shown("-shop:test-downtown")).toEqual([
      ["Shock", true, ["test-midtown", "test-oklahoma-city"]],
      ["Wasteland", true, ["test-midtown"]],
    ]);
    expect(await shown("shock (shop:test-downtown or shop:okc)")).toEqual([
      ["Shock", true, ["test-downtown", "test-oklahoma-city"]],
    ]);
  });

  it("is never met by a card with no fitting copy, with a minus sign or without", async () => {
    expect(await names('"lightning bolt" shop:test include:unstocked')).toEqual([]);
    expect(await names('"lightning bolt" -shop:test include:unstocked')).toEqual([]);
    // Nor left out for want of a shop.
    expect(await find('"lightning bolt" -shop:test')).toMatchObject({ total: 0, leftOut: 0 });
    // Wasteland's only copy is at midtown, so it has no fitting copy either.
    expect(await shown("-shop:test-midtown include:unstocked")).toEqual([
      ["Shock", true, ["test-downtown", "test-oklahoma-city"]],
    ]);
    // Another part of an or still finds it.
    expect(await shown("(-shop:test or t:instant) bolt include:unstocked")).toEqual([
      ["Emeritus of Conflict // Lightning Bolt", false, []],
      ["Lightning Bolt", false, []],
    ]);
  });

  it("never splits a search across two copies", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: shock, finish: "foil" }]);
    // Midtown's nonfoil and downtown's foil don't make a foil at midtown. Nor is Shock
    // left out for want of a shop: without a copy, shop: can't be met.
    expect(await find("shock shop:test-midtown is:foil")).toMatchObject({ total: 0, leftOut: 0 });
    expect(await shown("shock shop:test-downtown is:foil")).toEqual([
      ["Shock", true, ["test-downtown"]],
    ]);
  });

  it("takes only : and =, and no pattern", async () => {
    for (const [text, reason] of [
      ["shop!=okc", 'shop: takes only ":", "="'],
      ["shop:/okc/", "shop: takes no pattern"],
    ] as const) {
      const result = await find(`shock ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Shock"]);
      const span = placeAfter("shock ", text);
      expect(result.warnings, text).toEqual([{ text, kind: "unknown", reason, span }]);
    }
  });
});

describe("a shop: that matches nothing", () => {
  beforeEach(async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock },
      { shop: "test-oklahoma-city", scryfallId: wasteland },
    ]);
  });

  it("names no listed shop: finds nothing, with a warning, and keeps its term", async () => {
    const warning = {
      text: "shop:nowhere",
      kind: "no-such-shop",
      reason: 'no shop matches "nowhere"',
    };
    expect(await find("shop:nowhere")).toMatchObject({ total: 0, warnings: [warning] });
    // Unlike an unknown word, the term stays in the search.
    expect(await find("shop:nowhere shock")).toMatchObject({ total: 0, warnings: [warning] });
    expect(await find("shop:nowhere or shock")).toMatchObject({
      cards: [expect.objectContaining({ name: "Shock" })],
      warnings: [warning],
    });
    expect(await find("shop:unlisted")).toMatchObject({
      total: 0,
      warnings: [
        { text: "shop:unlisted", kind: "no-such-shop", reason: 'no shop matches "unlisted"' },
      ],
    });
  });

  it("names a shop outside the search area: finds nothing, with its distance", async () => {
    const result = await find("wasteland shop:okc", { area: tulsaArea });
    expect(result).toMatchObject({ total: 0, leftOut: 0 });
    expect(result.warnings).toEqual([
      {
        text: "shop:okc",
        kind: "outside-area",
        reason: "Test OKC Collectibles is 97.8 miles away, outside the 10-mile search area",
        span: { start: 10, end: 18 },
      },
    ]);
    // Without an area, every listed shop counts.
    expect(await find("wasteland shop:okc")).toMatchObject({ total: 1, warnings: [] });
  });

  it("warns only when no shop it names is inside the area", async () => {
    expect(await find("shop:test", { area: tulsaArea })).toMatchObject({
      cards: [expect.objectContaining({ name: "Shock" })],
      warnings: [],
    });
  });

  it("warns with a minus sign too", async () => {
    expect(await find("-shop:nowhere")).toMatchObject({
      total: 2,
      warnings: [{ text: "-shop:nowhere", kind: "no-such-shop" }],
    });
  });
});
