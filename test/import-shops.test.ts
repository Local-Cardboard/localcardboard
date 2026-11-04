import { asc, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { shop, shopWeeklyEvent } from "@/db/schema";
import { loadShops, shopSchedule } from "@/db/shops";
import { parseShopFile, type ShopEntry } from "@/lib/shop-file";
import { openTestDatabase, resetShops, type TestDatabase } from "./db";
import { readShopFile, testShop } from "./fixtures";

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetShops(database);
});

afterAll(async () => {
  await database.close();
});

const withEvents: ShopEntry = testShop("game-night", {
  hours: {
    mon: [],
    tue: [["12:00", "21:00"]],
    wed: [["12:00", "21:00"]],
    thu: [["12:00", "21:00"]],
    fri: [["12:00", "01:00"]],
    sat: [["10:00", "23:00"]],
    sun: [],
  },
  weeklyEvents: [
    { day: "thu", startsAt: "18:00", format: "commander" },
    {
      day: "fri",
      startsAt: "19:00",
      format: "standard",
      name: "Friday Night Magic",
      feeCents: 500,
    },
  ],
  scheduleCheckedOn: "2026-10-28",
});

async function shops() {
  return database.db.select().from(shop).orderBy(asc(shop.slug));
}

async function events() {
  return database.db.select().from(shopWeeklyEvent).orderBy(asc(shopWeeklyEvent.id));
}

describe("loadShops", () => {
  it("adds every shop with its details, hours and events", async () => {
    const summary = await loadShops(database.db, [testShop("plain"), withEvents]);
    expect(summary).toEqual({
      added: ["plain", "game-night"],
      updated: [],
      unchanged: 0,
      notInFile: [],
      eventsWritten: 2,
    });

    const [gameNight, plain] = await shops();
    expect(plain).toMatchObject({
      slug: "plain",
      postalCode: "74103",
      phone: "(918) 555-0100",
      location: { lat: 36.154, lng: -95.9928 },
      inventoryRoute: "none",
      listed: true,
      scheduleCheckedOn: null,
    });
    expect(gameNight?.scheduleCheckedOn).toBe("2026-10-28");
  });

  it("reads a listed shop's schedule back by slug as the file gave it", async () => {
    await loadShops(database.db, [testShop("plain"), withEvents]);
    expect(await shopSchedule(database.db, "game-night")).toEqual({
      timeZone: "America/Chicago",
      hours: withEvents.hours,
      weeklyEvents: [
        { day: "thu", startsAt: "18:00", format: "commander" },
        {
          day: "fri",
          startsAt: "19:00",
          format: "standard",
          name: "Friday Night Magic",
          feeCents: 500,
        },
      ],
    });
    // No hours and no weekly events: unknown hours, none listed.
    expect(await shopSchedule(database.db, "plain")).toEqual({ timeZone: "America/Chicago" });
  });

  it("reads each listed shop in data/shops.json back as the file gives it", async () => {
    const entries = parseShopFile(readShopFile());
    await loadShops(database.db, entries);
    for (const { slug, listed, timeZone, hours, weeklyEvents } of entries) {
      const expected = listed
        ? { timeZone, ...(hours && { hours }), ...(weeklyEvents?.length && { weeklyEvents }) }
        : undefined;
      expect(await shopSchedule(database.db, slug), slug).toEqual(expected);
    }
  });

  it("reads back no schedule for a hidden shop or a slug not loaded", async () => {
    await loadShops(database.db, [{ ...withEvents, listed: false }]);
    expect(await shopSchedule(database.db, "game-night")).toBeUndefined();
    expect(await shopSchedule(database.db, "nowhere")).toBeUndefined();
  });

  it("changes nothing when the same file is loaded twice", async () => {
    await loadShops(database.db, [testShop("plain"), withEvents]);
    const before = { shops: await shops(), events: await events() };

    const summary = await loadShops(database.db, [testShop("plain"), withEvents]);
    expect(summary).toMatchObject({ added: [], updated: [], unchanged: 2, eventsWritten: 0 });
    expect({ shops: await shops(), events: await events() }).toEqual(before);
  });

  it("updates changed details and replaces changed events", async () => {
    await loadShops(database.db, [testShop("plain"), withEvents]);
    const summary = await loadShops(database.db, [
      testShop("plain", { phone: "(918) 555-0199", listed: false }),
      { ...withEvents, weeklyEvents: [{ day: "wed", startsAt: "18:30", format: "pauper" }] },
    ]);
    expect(summary).toMatchObject({ updated: ["plain", "game-night"], eventsWritten: 1 });

    const [, plain] = await shops();
    expect(plain).toMatchObject({ phone: "(918) 555-0199", listed: false });
    expect(plain!.updatedAt.getTime()).toBeGreaterThanOrEqual(plain!.createdAt.getTime());
    expect((await shopSchedule(database.db, "game-night"))?.weeklyEvents).toEqual([
      { day: "wed", startsAt: "18:30", format: "pauper" },
    ]);
  });

  it("leaves a shop that is no longer in the file and reports it", async () => {
    await loadShops(database.db, [testShop("plain"), withEvents]);
    const summary = await loadShops(database.db, [testShop("plain")]);
    expect(summary.notInFile).toEqual(["game-night"]);
    expect((await shops()).map((row) => row.slug)).toEqual(["game-night", "plain"]);
    expect((await shopSchedule(database.db, "game-night"))?.weeklyEvents).toHaveLength(2);
  });

  it("writes nothing when one shop fails", async () => {
    // Validation catches duplicate slugs; passed straight to the loader, the unique
    // constraint fails partway through and the transaction rolls back.
    await expect(
      loadShops(database.db, [testShop("first"), testShop("dup"), testShop("dup")]),
    ).rejects.toThrow();
    expect(await shops()).toEqual([]);
  });

  it("writes nothing for an invalid file, because validation comes first", async () => {
    expect(() => parseShopFile([{ ...testShop("bad"), state: "Oklahoma" }])).toThrow(/state/);
    expect(await shops()).toEqual([]);
  });

  it("stores the location as a PostGIS geography point", async () => {
    await loadShops(database.db, [testShop("plain")]);
    const rows = await database.rows<{ type: string; srid: number; lat: number; lng: number }>(sql`
      SELECT GeometryType(location::geometry) AS type, ST_SRID(location::geometry) AS srid,
             ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng
      FROM shop WHERE slug = 'plain'
    `);
    expect(rows.map((row) => ({ ...row, srid: Number(row.srid) }))).toEqual([
      { type: "POINT", srid: 4326, lat: 36.154, lng: -95.9928 },
    ]);
  });
});
