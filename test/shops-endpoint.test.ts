import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/query";
import { answerShops } from "@/db/shops-endpoint";
import { loadShops, type ShopDetails } from "@/db/shops";
import { writeShopStock, type NoStockYet } from "@/db/stock";
import { logged } from "@/lib/request-log";
import { parseShopFile, type ShopEntry } from "@/lib/shop-file";
import { openTestDatabase, resetShops, type TestDatabase } from "./db";
import { readShopFile, testShop } from "./fixtures";
import { downtownTulsa, testShops } from "./search-fixtures";

const fileShops = parseShopFile(readShopFile());

const popUp = testShop("test-pop-up", {
  name: "Test Pop-up Cards",
  phone: undefined,
  location: { lat: downtownTulsa.lat + 0.005, lng: downtownTulsa.lng, source: "manual" },
  inventoryRoute: "spreadsheet_export",
});

const routed = testShop("test-routed", {
  location: { lat: 35.4676, lng: -97.5164, source: "manual" },
  inventoryRoute: "store_access",
});

const allShops = [...fileShops, ...testShops, popUp, routed];

// The shops with a stock arrival, each with no stock lines. Every other shop has none.
const arrived = new Set(["board-wipe-owasso", "test-pop-up", "test-unlisted"]);

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await loadShops(database.db, allShops);
  for (const shop of arrived) {
    await writeShopStock(database.db, { shop, source: "test", arrivedAt: new Date(), lines: [] });
  }
});

afterAll(async () => {
  await database.close();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const request = (search: string) => new Request(`http://127.0.0.1/api/shops${search}`);

async function get(search: string, db: Db = database.db) {
  const { response, late } = await answerShops(db, request(search));
  return {
    late,
    status: response.status,
    caching: response.headers.get("Cache-Control"),
    body: (await response.json()) as { shops?: (ShopDetails & NoStockYet)[]; error?: string },
  };
}

const area = (miles: number) => `?place=${downtownTulsa.lat},${downtownTulsa.lng}&miles=${miles}`;

function asAnswered(entry: ShopEntry): ShopDetails & NoStockYet {
  return {
    slug: entry.slug,
    name: entry.name,
    street: entry.street,
    city: entry.city,
    state: entry.state,
    postalCode: entry.postalCode,
    phone: entry.phone ?? null,
    website: entry.website,
    location: { lat: entry.location.lat, lng: entry.location.lng },
    scheduleCheckedOn: entry.scheduleCheckedOn ?? null,
    timeZone: entry.timeZone,
    hours: entry.hours ?? null,
    weeklyEvents: entry.weeklyEvents ?? [],
    noStockYet: !arrived.has(entry.slug),
  };
}

describe("GET /api/shops", () => {
  it("lists every listed shop by slug, with each field as the shop file gave it, never kept", async () => {
    const listed = allShops.filter((entry) => entry.listed);
    const expected = listed.map(asAnswered).sort((a, b) => a.slug.localeCompare(b.slug));

    expect(await get("")).toEqual({
      late: false,
      status: 200,
      caching: "no-store",
      body: { shops: expected },
    });
  });

  it("marks a listed shop with no stock arrival on record, whatever its inventory route", async () => {
    const shops = (await get("")).body.shops!;
    const marks = (slugs: string[]) =>
      slugs.map((slug) => shops.find((shop) => shop.slug === slug)!.noStockYet);
    // The inventory route none.
    expect(marks(["board-wipe-owasso", "dice-addiction-tulsa"])).toEqual([false, true]);
    // An inventory route set.
    expect(marks(["test-pop-up", "test-routed"])).toEqual([false, true]);
  });

  it("gives each shop's hours from Monday to Sunday", async () => {
    for (const { hours } of (await get("")).body.shops!) {
      if (hours)
        expect(Object.keys(hours)).toEqual(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);
    }
  });

  it("never lists an unlisted shop, even inside the search area", async () => {
    const slugs = async (search: string) =>
      (await get(search)).body.shops!.map((shop) => shop.slug);
    expect(await slugs("")).not.toContain("test-unlisted");
    expect(await slugs(area(1))).not.toContain("test-unlisted");
  });

  it("lists only the shops inside a search area, nearest first, each with its distance", async () => {
    const { status, caching, body } = await get(area(1));
    expect({ status, caching }).toEqual({ status: 200, caching: "no-store" });
    expect(body.shops!.map(({ slug, distanceMiles }) => [slug, distanceMiles])).toEqual([
      ["test-pop-up", expect.closeTo(0.35, 1)],
      ["test-downtown", expect.closeTo(0.67, 1)],
    ]);
    expect(body.shops![0]).toEqual({ ...asAnswered(popUp), distanceMiles: expect.any(Number) });

    const wider = (await get(area(5))).body.shops!.map((shop) => shop.distanceMiles!);
    expect(wider.length).toBeGreaterThan(2);
    expect(wider).toEqual([...wider].sort((a, b) => a - b));
    expect(Math.max(...wider)).toBeLessThanOrEqual(5);
  });

  it("says a shop has no phone, no hours or no weekly events", async () => {
    const { body } = await get("");
    expect(body.shops!.find((shop) => shop.slug === "test-pop-up")).toMatchObject({
      phone: null,
      hours: null,
      weeklyEvents: [],
      scheduleCheckedOn: null,
    });
    const chronoforge = body.shops!.find((shop) => shop.slug === "chronoforge-broken-arrow");
    expect(chronoforge?.phone).toBeNull();
    expect(chronoforge?.hours).not.toBeNull();
  });

  it.each([
    ["a place that isn't a point", "?place=nope&miles=8"],
    ["a place with one number", "?place=36.154&miles=8"],
    ["a place with three numbers", "?place=36.154,-95.9928,1&miles=8"],
    ["a place off the earth", "?place=91,-95.9928&miles=8"],
    ["an empty place", "?place=&miles=8"],
    ["miles with no place", "?miles=8"],
  ])("refuses %s with 400, never kept, without the database", async (_, search) => {
    await expectRefused(search, /^place takes a latitude from -90 to 90/);
  });

  it.each([
    ["a place with no miles", `?place=${downtownTulsa.lat},${downtownTulsa.lng}`],
    ["0 miles", area(0)],
    ["fewer than 0 miles", area(-1)],
    ["miles that aren't a number", `${area(1)}mi`],
    ["miles too many to measure", `?place=${downtownTulsa.lat},${downtownTulsa.lng}&miles=1e400`],
  ])("refuses %s with 400, never kept, without the database", async (_, search) => {
    await expectRefused(search, /^miles takes a distance above 0/);
  });

  async function expectRefused(search: string, error: RegExp) {
    const client = postgres("postgresql:///nowhere?host=/nonexistent", { max: 1 });
    const nowhere = drizzle({ client });
    try {
      await expect(get(area(8), nowhere)).rejects.toThrow();
      expect(await get(search, nowhere)).toEqual({
        late: false,
        status: 400,
        caching: "no-store",
        body: { error: expect.stringMatching(error) },
      });
    } finally {
      await client.end();
    }
  }

  it("writes one log line per request through the log wrapper, with no place in it", async () => {
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    const handle = logged("/api/shops", (asked) => answerShops(database.db, asked));

    for (const search of ["", area(8), "?place=nope&miles=8"]) {
      expect((await handle(request(search))).headers.get("Cache-Control")).toBe("no-store");
    }

    const lines = written
      .join("")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { route: string; status: number; late: boolean });
    expect(lines.map(({ route, status, late }) => ({ route, status, late }))).toEqual([
      { route: "/api/shops", status: 200, late: false },
      { route: "/api/shops", status: 200, late: false },
      { route: "/api/shops", status: 400, late: false },
    ]);
    for (const part of ["place", "miles", "36.154", "nope", "?"])
      expect(written.join("")).not.toContain(part);
  });
});
