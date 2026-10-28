import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadShops, shopsNear } from "@/db/shops";
import { parseShopFile } from "@/lib/shop-file";
import { openTestDatabase, resetShops, type TestDatabase } from "./db";
import { readShopFile, testShop } from "./fixtures";

// Near the BOK Center.
const downtownTulsa = { lat: 36.154, lng: -95.9928 };

const realShops = parseShopFile(readShopFile());
const testOnlyShops = [
  testShop("test-oklahoma-city", {
    city: "Oklahoma City",
    location: { lat: 35.4676, lng: -97.5164, source: "manual" },
  }),
  testShop("test-dallas", {
    city: "Dallas",
    state: "TX",
    location: { lat: 32.7767, lng: -96.797, source: "manual" },
  }),
  testShop("test-hidden-downtown", {
    listed: false,
    location: { ...downtownTulsa, source: "manual" },
  }),
];

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await loadShops(database.db, [...realShops, ...testOnlyShops]);
});

afterAll(async () => {
  await database.close();
});

describe("shopsNear", () => {
  it("finds all 15 pilot shops within 25 miles of downtown Tulsa, nearest first", async () => {
    const found = await shopsNear(database.db, downtownTulsa, 25);
    expect(found.map((shop) => shop.slug).sort()).toEqual(
      realShops.map((shop) => shop.slug).sort(),
    );

    const distances = found.map((shop) => shop.distanceMiles);
    expect(distances).toEqual([...distances].sort((a, b) => a - b));
    // Dice Addiction is closest (about 3.8 miles); Brick & Board, in Glenpool, is farthest (about 13.3).
    expect(found[0]?.slug).toBe("dice-addiction-tulsa");
    expect(found.at(-1)?.slug).toBe("brick-and-board-glenpool");
    expect(found.at(-1)?.distanceMiles).toBeCloseTo(13.3, 0);
  });

  it("stops at the distance asked for", async () => {
    // Dragonslayer Games and Trade Routes are just outside, about 5.5 miles away.
    const found = await shopsNear(database.db, downtownTulsa, 5);
    expect(found.map((shop) => shop.slug)).toEqual(["dice-addiction-tulsa"]);
  });

  it("never returns far-away shops for a Tulsa search", async () => {
    // Oklahoma City is about 99 miles away and Dallas about 230.
    const found = await shopsNear(database.db, downtownTulsa, 50);
    expect(found).toHaveLength(15);
    const slugs = found.map((shop) => shop.slug);
    expect(slugs).not.toContain("test-oklahoma-city");
    expect(slugs).not.toContain("test-dallas");
  });

  it("finds a far-away shop from its own city", async () => {
    const found = await shopsNear(database.db, { lat: 35.4676, lng: -97.5164 }, 5);
    expect(found.map((shop) => shop.slug)).toEqual(["test-oklahoma-city"]);
  });

  it("never returns a hidden shop, even next door", async () => {
    const found = await shopsNear(database.db, downtownTulsa, 1);
    expect(found).toEqual([]);
  });
});
