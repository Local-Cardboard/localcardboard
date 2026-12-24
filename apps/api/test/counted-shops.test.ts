import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { countedShops, listCountedShops, loadShops } from "@/db/shops";
import { openTestDatabase, resetShops, type TestDatabase } from "./db";
import { testShop } from "./fixtures";
import { testShops, testArea } from "./search-fixtures";

// Which shops count (glossary, "counted shop"): listed shops,
// inside the search area when there is one, nearest first with an area or else by
// slug, with a distance only with an area. Made-up shops: search's four (Test Downtown
// Games and Test Midtown Cards inside the test area, Test OKC Collectibles outside it,
// Test Unlisted Hobby downtown but not listed), and one in Dallas whose slug sorts
// first, so slug order and distance order differ.

const dallas = testShop("a-dallas-shop", {
  name: "Test Dallas Cards",
  city: "Dallas",
  state: "TX",
  location: { lat: 32.7767, lng: -96.797, source: "manual" },
});

const oklahomaCity = { lat: 35.4676, lng: -97.5164 };

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await loadShops(database.db, [...testShops, dallas]);
});

afterAll(async () => {
  await database.close();
});

const slugs = async (filter: Parameters<typeof listCountedShops>[1]) =>
  (await listCountedShops(database.db, filter)).map((shop) => shop.slug);

describe("counted shops", () => {
  it("are every listed shop without an area, by slug, with no distance", async () => {
    expect(await listCountedShops(database.db)).toEqual([
      { slug: "a-dallas-shop", name: "Test Dallas Cards" },
      { slug: "test-downtown", name: "Test Downtown Games" },
      { slug: "test-midtown", name: "Test Midtown Cards" },
      { slug: "test-oklahoma-city", name: "Test OKC Collectibles" },
    ]);
  });

  it("are only the shops inside an area, nearest first, each with its distance", async () => {
    const found = await listCountedShops(database.db, { area: testArea });
    expect(found.map(({ slug, name }) => [slug, name])).toEqual([
      ["test-downtown", "Test Downtown Games"],
      ["test-midtown", "Test Midtown Cards"],
    ]);
    expect(found[0]!.distanceMiles).toBeCloseTo(0.67, 1);
    expect(found[1]!.distanceMiles).toBeCloseTo(5.5, 0);

    // Oklahoma City is about 98 miles from the test point and Dallas about 237.
    const wide = await listCountedShops(database.db, { area: { ...testArea, miles: 300 } });
    expect(wide.map((shop) => shop.slug)).toEqual([
      "test-downtown",
      "test-midtown",
      "test-oklahoma-city",
      "a-dallas-shop",
    ]);
    expect(wide[2]!.distanceMiles).toBeCloseTo(98, -1);
    expect(wide[3]!.distanceMiles).toBeCloseTo(237, 0);
  });

  it("stop at the distance asked for, wherever the area is", async () => {
    expect(await slugs({ area: { ...testArea, miles: 5 } })).toEqual(["test-downtown"]);
    expect(await slugs({ area: { place: oklahomaCity, miles: 5 } })).toEqual([
      "test-oklahoma-city",
    ]);
    expect(await slugs({ area: { place: { lat: 0, lng: 0 }, miles: 1 } })).toEqual([]);
  });

  it("never include a hidden shop, even next door", async () => {
    // Test Unlisted Hobby is in the middle of the test area.
    expect(await slugs({})).not.toContain("test-unlisted");
    expect(await slugs({ area: { ...testArea, miles: 1 } })).toEqual(["test-downtown"]);
    expect(await slugs({ name: "unlisted" })).toEqual([]);
    expect(await slugs({ name: "test-unlisted", area: testArea })).toEqual([]);
  });

  it("come as a subquery for search: the same shops, with their IDs", async () => {
    const counted = await database.rows<{ id: number; slug: string; distance_miles: number }>(
      sql`SELECT id, slug, distance_miles FROM ${countedShops({ area: testArea, name: "test" })} AS counted
        ORDER BY distance_miles`,
    );
    expect(counted.map(({ slug }) => slug)).toEqual(["test-downtown", "test-midtown"]);
    expect(counted.every(({ id }) => Number.isInteger(id))).toBe(true);

    const everywhere = await database.rows<{ slug: string; distance_miles: number | null }>(
      sql`SELECT slug, distance_miles FROM ${countedShops()} AS counted ORDER BY slug`,
    );
    expect(everywhere).toEqual(
      (await listCountedShops(database.db)).map(({ slug }) => ({ slug, distance_miles: null })),
    );
  });
});

// The shop lookup (#110), behind search's shop: and M5's
// as-you-type list: a name narrows the counted shops.
describe("counted shops with a name", () => {
  it("are the listed shops whose slug is the name or whose name holds it, ignoring case", async () => {
    expect(await slugs({ name: "test-downtown" })).toEqual(["test-downtown"]);
    expect(await slugs({ name: "TEST-Midtown" })).toEqual(["test-midtown"]);
    expect(await slugs({ name: "downtown GAMES" })).toEqual(["test-downtown"]);
    expect(await slugs({ name: "okc" })).toEqual(["test-oklahoma-city"]);
    // Part of a slug isn't enough: no shop's name holds "oklahoma".
    expect(await slugs({ name: "oklahoma" })).toEqual([]);
  });

  // JavaScript lowers İ to two characters, and a word's last Σ to another letter.
  it.each(["İstanbul Games", "ΟΔΟΣ Games"])(
    "are found by any part of the name %s",
    async (name) => {
      onTestFinished(async () => {
        await database.rows(sql`DELETE FROM shop WHERE slug = 'test-letters'`);
      });
      await loadShops(database.db, [testShop("test-letters", { name })]);
      const small = name.replace("İ", "i").toLowerCase();
      for (const typed of [name, name.toUpperCase(), small, name.slice(0, 4), small.slice(0, 4)])
        expect(await slugs({ name: typed }), typed).toEqual(["test-letters"]);
    },
  );

  it("are every shop the name names, by slug, and never an unlisted one", async () => {
    expect(await slugs({ name: "test" })).toEqual([
      "a-dallas-shop",
      "test-downtown",
      "test-midtown",
      "test-oklahoma-city",
    ]);
    expect(await slugs({ name: "nowhere" })).toEqual([]);
    // The name is plain text, not a LIKE pattern.
    expect(await slugs({ name: "%" })).toEqual([]);
    expect(await slugs({ name: "test_downtown" })).toEqual([]);
  });

  it("are only those inside an area, nearest first, with their distance", async () => {
    const found = await listCountedShops(database.db, { name: "test", area: testArea });
    expect(found.map(({ slug, name }) => [slug, name])).toEqual([
      ["test-downtown", "Test Downtown Games"],
      ["test-midtown", "Test Midtown Cards"],
    ]);
    expect(found[0]!.distanceMiles).toBeCloseTo(0.67, 1);
    expect(await slugs({ name: "okc", area: testArea })).toEqual([]);
  });

  it("give no distance without an area", async () => {
    expect(await listCountedShops(database.db, { name: "test-downtown" })).toEqual([
      { slug: "test-downtown", name: "Test Downtown Games" },
    ]);
  });
});
