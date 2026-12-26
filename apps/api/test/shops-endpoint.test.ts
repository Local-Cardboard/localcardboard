import { setTimeout as delay } from "node:timers/promises";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { milesBetween } from "@/db/geography";
import type { Db } from "@/db/query";
import { shop } from "@/db/schema";
import { answerShops } from "@/db/shops-endpoint";
import { loadShops } from "@/db/shops";
import { writeShopStock } from "@/db/stock";
import type { ListedShop } from "@/lib/contract";
import { answerPlaces } from "@/lib/places-endpoint";
import { logged } from "@/lib/request-log";
import { eventsThisWeek, openAt } from "@/lib/schedule";
import { parseShopFile, type ShopEntry } from "@/lib/shop-file";
import { inContract } from "./contract-check";
import { hasRealPostgres, openTestDatabase, resetShops, type TestDatabase } from "./db";
import { privateLatitude, privatePlace, readShopFile, testShop } from "./fixtures";
import { OKLAHOMA_CITY, startPhoton, TULSA_ZIP } from "./photon-server";
import { testPoint, testShops } from "./search-fixtures";

const fileShops = parseShopFile(readShopFile());

const popUp = testShop("test-pop-up", {
  name: "Test Pop-up Cards",
  phone: undefined,
  location: { lat: testPoint.lat + 0.005, lng: testPoint.lng, source: "manual" },
  inventoryRoute: "spreadsheet_export",
});

const routed = testShop("test-routed", {
  location: { lat: 35.4676, lng: -97.5164, source: "manual" },
  inventoryRoute: "store_access",
});

// Open Friday noon to 1 am, and Saturday 11 am to 11 pm, Central time. Its weekly
// events are out of order on purpose. In Oklahoma City, outside every test search area.
const lateNight = testShop("test-late-night", {
  location: { lat: 35.4676, lng: -97.5164, source: "manual" },
  scheduleCheckedOn: "2026-10-28",
  hours: {
    mon: [],
    tue: [],
    wed: [],
    thu: [],
    fri: [["12:00", "01:00"]],
    sat: [["11:00", "23:00"]],
    sun: [],
  },
  weeklyEvents: [
    { day: "fri", startsAt: "19:00", format: "modern" },
    { day: "sun", startsAt: "13:00", format: "commander", name: "Sunday Commander" },
    { day: "mon", startsAt: "18:30", format: "pauper" },
    { day: "sat", startsAt: "14:00", format: "draft", feeCents: 1500 },
    { day: "fri", startsAt: "18:00", format: "pauper" },
  ],
});

// Open Wednesday noon to 6 pm in Phoenix time, with a Wednesday 7 pm event. In November
// Phoenix is an hour behind Central Standard Time. Far outside every test search area.
const phoenix = testShop("test-phoenix", {
  location: { lat: 33.4484, lng: -112.074, source: "manual" },
  timeZone: "America/Phoenix",
  hours: { mon: [], tue: [], wed: [["12:00", "18:00"]], thu: [], fri: [], sat: [], sun: [] },
  weeklyEvents: [{ day: "wed", startsAt: "19:00", format: "commander" }],
});

const allShops = [...fileShops, ...testShops, popUp, routed, lateNight, phoenix];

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

// Wednesday Nov 4, 2026, 15:00 Central time: the moment each request is asked at, unless a
// test gives another.
const wednesdayAfternoon = new Date("2026-11-04T21:00:00Z");

type AnsweredShop = ListedShop;

async function get(search: string, db: Db = database.db, now = wednesdayAfternoon) {
  const { response, late } = await answerShops(db, request(search), now);
  return {
    late,
    status: response.status,
    caching: response.headers.get("Cache-Control"),
    body: inContract("GET /api/shops", response.status, await response.json()) as {
      ok: boolean;
      shops?: AnsweredShop[];
    },
  };
}

// One shop from the answer to a request asked at a moment, given in UTC.
async function shopAt(slug: string, moment: string): Promise<AnsweredShop> {
  const { status, caching, body } = await get("", database.db, new Date(moment));
  expect({ status, caching }).toEqual({ status: 200, caching: "no-store" });
  return body.shops!.find((shop) => shop.slug === slug)!;
}

const area = (miles: number) => `?place=${testPoint.lat},${testPoint.lng}&miles=${miles}`;

// A shop as the answer gives it at wednesdayAfternoon. Open now and events this week
// follow the schedule module's rules, which test/schedule.test.ts checks.
const priced = <Event extends { feeCents?: number }>({ feeCents, ...event }: Event) =>
  feeCents === undefined ? event : { ...event, fee: (feeCents / 100).toFixed(2) };

function asAnswered(entry: ShopEntry): AnsweredShop {
  return {
    slug: entry.slug,
    goPath: `/api/go?shop=${entry.slug}&from=shop`,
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
    weeklyEvents: (entry.weeklyEvents ?? []).map(priced),
    noStockYet: !arrived.has(entry.slug),
    openNow: openAt(entry, wednesdayAfternoon),
    eventsThisWeek: eventsThisWeek(entry, wednesdayAfternoon).map(priced),
  };
}

describe("GET /api/shops", () => {
  it("lists every listed shop by slug, with each field as the shop file gave it, never kept", async () => {
    // Every shop is judged at the one moment the request gives.
    const listed = allShops.filter((entry) => entry.listed);
    const expected = listed.map(asAnswered).sort((a, b) => a.slug.localeCompare(b.slug));

    expect(await get("")).toEqual({
      late: false,
      status: 200,
      caching: "no-store",
      body: { ok: true, shops: expected },
    });
  });

  it("marks a listed shop with no stock arrival on record, whatever its inventory route", async () => {
    const shops = (await get("")).body.shops!;
    const marks = (slugs: string[]) =>
      slugs.map((slug) => shops.find((shop) => shop.slug === slug)!.noStockYet);
    const routeNone = marks(["board-wipe-owasso", "dice-addiction-tulsa"]);
    const routeSet = marks(["test-pop-up", "test-routed"]);
    expect({ routeNone, routeSet }).toEqual({ routeNone: [false, true], routeSet: [false, true] });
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

    // JS WGS-84 geodesic distances match PostGIS ST_Distance to sub-millimetre accuracy.
    const postgisRows = await database.rows<{ slug: string; miles: number }>(
      sql`SELECT ${shop.slug} AS slug, ${milesBetween(shop.location, testPoint)} AS miles
        FROM ${shop} WHERE ${shop.listed}`,
    );
    const bySlug = new Map(postgisRows.map((row) => [row.slug, row.miles]));
    const everywhere = (await get(area(20_000))).body.shops!;
    for (const found of everywhere) {
      expect(found.distanceMiles).toBeCloseTo(bySlug.get(found.slug)!, 6);
    }
  });

  it("sees a direct SQL update to a shop immediately on the next request", async () => {
    const marker = "555-0199-fresh";
    const original = (await get("")).body.shops!.find((s) => s.slug === "test-downtown")!.phone;
    try {
      await database.rows(sql`UPDATE shop SET phone = ${marker} WHERE slug = 'test-downtown'`);
      const next = (await get("")).body.shops!.find((s) => s.slug === "test-downtown")!;
      expect(next.phone).toBe(marker);
    } finally {
      await database.rows(sql`UPDATE shop SET phone = ${original} WHERE slug = 'test-downtown'`);
    }
  });

  it("uses the first place and miles when either is repeated", async () => {
    expect(await get(`${area(1)}&place=nope&miles=0`)).toEqual(await get(area(1)));
  });

  it.each(["-90,180", "90,-180"])("accepts the boundary at %s", async (place) => {
    expect(await get(`?place=${place}&miles=0.5`)).toMatchObject({
      status: 200,
      body: { ok: true, shops: [] },
    });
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

  it("says a shop is open or closed at the moment asked, by its hours in its time zone", async () => {
    // Saturday Nov 7, 2026 Central time: open 11:00 to 23:00.
    expect((await shopAt("test-late-night", "2026-11-07T21:00:00Z")).openNow).toBe("open"); // 15:00
    expect((await shopAt("test-late-night", "2026-11-07T15:00:00Z")).openNow).toBe("closed"); // 09:00
    // Sunday Nov 8 in UTC, but still Saturday 22:30 Central time.
    expect((await shopAt("test-late-night", "2026-11-08T04:30:00Z")).openNow).toBe("open");
    // Sunday Nov 8, 15:00 Central time: closed all day.
    expect((await shopAt("test-late-night", "2026-11-08T21:00:00Z")).openNow).toBe("closed");
  });

  it("runs hours that close after midnight on into the next morning", async () => {
    // Friday Nov 6, 12:00 to Saturday Nov 7, 01:00 Central time.
    expect((await shopAt("test-late-night", "2026-11-07T05:00:00Z")).openNow).toBe("open"); // Fri 23:00
    expect((await shopAt("test-late-night", "2026-11-07T06:30:00Z")).openNow).toBe("open"); // Sat 00:30
    expect((await shopAt("test-late-night", "2026-11-07T07:00:00Z")).openNow).toBe("closed"); // Sat 01:00
  });

  it("uses each shop's own time zone", async () => {
    // Wednesday Nov 4, 17:30 in Phoenix, but 18:30 Central time, after the shop closes.
    expect((await shopAt("test-phoenix", "2026-11-05T00:30:00Z")).openNow).toBe("open");
    // Still Wednesday Nov 4, 23:30 in Phoenix, but Thursday in the Central time zone.
    expect((await shopAt("test-phoenix", "2026-11-05T06:30:00Z")).eventsThisWeek).toEqual([
      { date: "2026-11-04", day: "wed", startsAt: "19:00", format: "commander" },
    ]);
  });

  it("reuses the clock format but checks the local time again after a daylight saving change", async () => {
    const slug = lateNight.slug;
    expect((await shopAt(slug, "2026-03-07T16:30:00Z")).openNow).toBe("closed");
    const formats = vi.spyOn(Intl, "DateTimeFormat");
    expect((await shopAt(slug, "2026-03-14T16:30:00Z")).openNow).toBe("open");
    expect((await shopAt(slug, "2026-10-31T16:30:00Z")).openNow).toBe("open");
    expect((await shopAt(slug, "2026-11-07T16:30:00Z")).openNow).toBe("closed");
    expect(formats).not.toHaveBeenCalled();
  });

  it("shows a shop's new time zone, hours and events on the next request", async () => {
    const moment = "2026-11-05T00:30:00Z";
    const original = await shopAt(lateNight.slug, moment);
    expect(original.openNow).toBe("closed");
    const { timeZone, hours, weeklyEvents } = phoenix;
    try {
      await loadShops(database.db, [{ ...lateNight, timeZone, hours, weeklyEvents }]);
      expect(await shopAt(lateNight.slug, moment)).toMatchObject({
        timeZone: "America/Phoenix",
        openNow: "open",
        eventsThisWeek: [
          { date: "2026-11-04", day: "wed", startsAt: "19:00", format: "commander" },
        ],
      });
    } finally {
      await loadShops(database.db, [lateNight]);
    }
    expect(await shopAt(lateNight.slug, moment)).toEqual(original);
  });

  it("says open now is unknown for a shop with no hours", async () => {
    expect(await shopAt("test-pop-up", "2026-11-07T21:00:00Z")).toMatchObject({
      hours: null,
      openNow: "unknown",
    });
  });

  it("dates events this week from today in the shop's time zone, soonest first", async () => {
    // Sunday Nov 1 in UTC, but still Saturday Oct 31, 20:00 Central time. The seven days run
    // to Friday Nov 6, over a new week and a new month. Saturday's event has started and
    // still counts.
    const shop = await shopAt("test-late-night", "2026-11-01T01:00:00Z");
    expect(shop.eventsThisWeek).toEqual([
      { date: "2026-10-31", day: "sat", startsAt: "14:00", format: "draft", fee: "15.00" },
      {
        date: "2026-11-01",
        day: "sun",
        startsAt: "13:00",
        format: "commander",
        name: "Sunday Commander",
      },
      { date: "2026-11-02", day: "mon", startsAt: "18:30", format: "pauper" },
      { date: "2026-11-06", day: "fri", startsAt: "18:00", format: "pauper" },
      { date: "2026-11-06", day: "fri", startsAt: "19:00", format: "modern" },
    ]);
    // The weekly events stay in the shop file's order, each fee as dollars.
    expect(shop.weeklyEvents).toEqual(lateNight.weeklyEvents!.map(priced));
  });

  it("gives no events this week for a shop with no weekly events", async () => {
    expect(await shopAt("test-pop-up", "2026-11-07T21:00:00Z")).toMatchObject({
      weeklyEvents: [],
      eventsThisWeek: [],
    });
  });

  it.each([
    ["a place that isn't a point", "?place=nope&miles=8"],
    ["a place with one number", "?place=36.154&miles=8"],
    ["a place with three numbers", "?place=36.154,-95.9928,1&miles=8"],
    ["a place off the earth", "?place=91,-95.9928&miles=8"],
    ["a longitude off the earth", "?place=0,-181&miles=8"],
    ["a blank coordinate", "?place=0,%20&miles=8"],
    ["a nonfinite coordinate", "?place=0,Infinity&miles=8"],
    ["a bad place without miles", "?place=nope"],
    ["an empty first place", "?place=&place=36.154,-95.9928&miles=8"],
    ["an empty place", "?place=&miles=8"],
    ["miles with no place", "?miles=8"],
  ])("refuses %s with 400, never kept, without the database", async (_, search) => {
    await expectRefused(
      search,
      "place takes a latitude from -90 to 90 and a longitude from -180 to 180, such as 36.154,-95.9928",
    );
  });

  it.each([
    ["a place with no miles", `?place=${testPoint.lat},${testPoint.lng}`],
    ["empty miles", "?place=0,0&miles="],
    ["zero miles followed by a valid distance", `${area(0)}&miles=8`],
    ["miles that overflow in metres", "?place=0,0&miles=1e308"],
    ["0 miles", area(0)],
    ["fewer than 0 miles", area(-1)],
    ["miles that aren't a number", `${area(1)}mi`],
    ["miles too many to measure", `?place=${testPoint.lat},${testPoint.lng}&miles=1e400`],
  ])("refuses %s with 400, never kept, without the database", async (_, search) => {
    await expectRefused(search, "miles takes a distance above 0, such as 8");
  });

  async function expectRefused(search: string, error: string) {
    const client = postgres("postgresql:///nowhere?host=/nonexistent", { max: 1 });
    const nowhere = drizzle({ client });
    try {
      await expect(get(area(8), nowhere)).rejects.toThrow();
      expect(await get(search, nowhere)).toEqual({
        late: false,
        status: 400,
        caching: "no-store",
        body: { ok: false, refusal: "bad-request", message: error },
      });
    } finally {
      await client.end();
    }
  }

  it.runIf(hasRealPostgres).each(["shop", "stock_line", "stock_arrival"])(
    "answers 503 within its time limit while another session holds %s",
    async (table) => {
      const other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      try {
        await other.begin(async (session) => {
          await session`LOCK TABLE ${session(table)} IN ACCESS EXCLUSIVE MODE`;
          const start = performance.now();
          const asked = answerShops(database.db, request(""), wednesdayAfternoon, {
            timeLimitMs: 200,
          });
          // Without a limit the read would wait for this lock, and the lock for the read.
          const { response, late } = await Promise.race([
            asked,
            delay(2_000).then(() => Promise.reject(new Error("still waiting for the lock"))),
          ]);
          expect(performance.now() - start).toBeLessThan(1_000);
          expect({
            late,
            status: response.status,
            caching: response.headers.get("Cache-Control"),
            retryAfter: response.headers.get("Retry-After"),
            body: inContract("GET /api/shops", response.status, await response.json()) as unknown,
          }).toEqual({
            late: true,
            status: 503,
            caching: "no-store",
            retryAfter: "1",
            body: {
              ok: false,
              refusal: "timed-out",
              message: "The shop list took too long to load. Try again in a second.",
              retryAfterSeconds: 1,
            },
          });
        });
      } finally {
        await other.end();
      }
      expect((await get("")).status).toBe(200);
    },
  );

  it("writes one log line per request through the log wrapper, with no place in it", async () => {
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    const handle = logged("/api/shops", (asked) =>
      answerShops(database.db, asked, wednesdayAfternoon),
    );

    for (const search of ["", `?place=${privatePlace}&miles=8`, "?place=nope&miles=8"]) {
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
    for (const part of ["place", "miles", privateLatitude, "nope", "?"])
      expect(written.join("")).not.toContain(part);
  });
});

it("counts shops near the ZIP the player chose and drops them when the place changes", async () => {
  const photon = await startPhoton({ "74104": [TULSA_ZIP], "Oklahoma City, OK": [OKLAHOMA_CITY] });
  onTestFinished(() => photon.stop());
  async function nearby(q: string) {
    const { response } = await answerPlaces(
      new Request("http://localhost/api/places", { method: "POST", body: JSON.stringify({ q }) }),
    );
    const answer = inContract("POST /api/places", response.status, await response.json()) as {
      places: { lat: number; lng: number }[];
    };
    const { lat, lng } = answer.places[0]!;
    const { body } = await get(`?place=${lat},${lng}&miles=10`);
    return body.shops!.map((shop) => shop.slug);
  }
  expect(await nearby("74104")).toContain(popUp.slug);
  expect(await nearby("Oklahoma City, OK")).not.toContain(popUp.slug);
});
