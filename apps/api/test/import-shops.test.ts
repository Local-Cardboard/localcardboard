import { asc, eq, sql } from "drizzle-orm";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { importRun, shop, shopWeeklyEvent } from "@/db/schema";
import { countedShopDetailsJson, listCountedShops, loadShops, readShopDetails } from "@/db/shops";
import type { ShopEntry } from "@/lib/shop-file";
import { describeShopLosses, importShopFile, SHOP_FILE_SOURCE } from "@/lib/shop-import";
import { resetShops } from "./db";
import { testShop } from "./fixtures";
import { expectPublication, withTestDatabase } from "./import-helpers";

const database = withTestDatabase(async (opened) => {
  await resetShops(opened);
  await opened.rows(sql`DELETE FROM import_run WHERE source = ${SHOP_FILE_SOURCE}`);
});

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "shop-import-"));
});
afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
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

const withoutSchedule: ShopEntry = { ...withEvents, hours: undefined, weeklyEvents: undefined };

const noLosses = { hours: [], weeklyEvents: [], listing: [] };

const shops = () => database.db.select().from(shop).orderBy(asc(shop.slug));
const events = () => database.db.select().from(shopWeeklyEvent).orderBy(asc(shopWeeklyEvent.id));
const stored = async () => ({ shops: await shops(), events: await events() });

// A listed shop's time zone, hours and weekly events as GET /api/shops reads them, or
// undefined for a hidden shop.
async function listedSchedule(slug: string) {
  const [found] = await database.rows<{ shops: string }>(
    sql`SELECT ${countedShopDetailsJson()} AS shops`,
  );
  const details = readShopDetails(found!.shops).find((listed) => listed.slug === slug);
  return (
    details && {
      timeZone: details.timeZone,
      hours: details.hours,
      weeklyEvents: details.weeklyEvents,
    }
  );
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
      lost: noLosses,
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

  it("reads a listed shop's schedule back as the file gave it", async () => {
    await loadShops(database.db, [testShop("plain"), withEvents]);
    expect(await listedSchedule("game-night")).toEqual({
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
    expect(await listedSchedule("plain")).toEqual({
      timeZone: "America/Chicago",
      hours: null,
      weeklyEvents: [],
    });
  });

  it("changes nothing when the same file is loaded twice", async () => {
    await loadShops(database.db, [testShop("plain"), withEvents]);
    const before = await stored();

    const summary = await loadShops(database.db, [testShop("plain"), withEvents]);
    expect(summary).toMatchObject({ added: [], updated: [], unchanged: 2, eventsWritten: 0 });
    expect(await stored()).toEqual(before);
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
    expect((await listedSchedule("game-night"))?.weeklyEvents).toEqual([
      { day: "wed", startsAt: "18:30", format: "pauper" },
    ]);
  });

  it("leaves a shop that is no longer in the file and reports it", async () => {
    await loadShops(database.db, [testShop("plain"), withEvents]);
    const summary = await loadShops(database.db, [testShop("plain")]);
    expect(summary.notInFile).toEqual(["game-night"]);
    expect((await shops()).map((row) => row.slug)).toEqual(["game-night", "plain"]);
    expect((await listedSchedule("game-night"))?.weeklyEvents).toHaveLength(2);
  });

  it("writes nothing when one shop fails", async () => {
    // Validation catches duplicate slugs; passed straight to the loader, the unique
    // constraint fails partway through and the transaction rolls back.
    await expect(
      loadShops(database.db, [testShop("first"), testShop("dup"), testShop("dup")]),
    ).rejects.toThrow();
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

describe("loadShops on shops that lose hours, weekly events or their listing", () => {
  it("reports a shop that lost its hours and still clears them", async () => {
    await loadShops(database.db, [withEvents]);
    const summary = await loadShops(database.db, [{ ...withEvents, hours: undefined }]);
    expect(summary).toMatchObject({
      updated: ["game-night"],
      lost: { hours: ["game-night"], weeklyEvents: [], listing: [] },
    });

    const [gameNight] = await shops();
    expect(gameNight?.hours).toBeNull();
    expect((await listedSchedule("game-night"))?.hours).toBeNull();
  });

  it.each([
    ["leaves them out", undefined],
    ["lists none", []],
  ])("reports a shop that lost its weekly events when its entry %s", async (_, weeklyEvents) => {
    await loadShops(database.db, [withEvents]);
    const summary = await loadShops(database.db, [{ ...withEvents, weeklyEvents }]);
    expect(summary).toMatchObject({
      updated: ["game-night"],
      eventsWritten: 0,
      lost: { hours: [], weeklyEvents: ["game-night"], listing: [] },
    });
    expect(await events()).toEqual([]);
  });

  it("reports a shop that lost its listing and still hides it", async () => {
    await loadShops(database.db, [testShop("plain")]);
    const summary = await loadShops(database.db, [testShop("plain", { listed: false })]);
    expect(summary).toMatchObject({
      updated: ["plain"],
      lost: { hours: [], weeklyEvents: [], listing: ["plain"] },
    });
    expect(await listCountedShops(database.db)).toEqual([]);
  });

  it("reports one shop under every kind of loss it had", async () => {
    await loadShops(database.db, [withEvents]);
    const summary = await loadShops(database.db, [{ ...withoutSchedule, listed: false }]);
    expect(summary.lost).toEqual({
      hours: ["game-night"],
      weeklyEvents: ["game-night"],
      listing: ["game-night"],
    });

    const [gameNight] = await shops();
    expect(gameNight).toMatchObject({ hours: null, listed: false });
    expect(await events()).toEqual([]);
  });

  it("names every shop that lost the same thing, in the file's order", async () => {
    const second = { ...withEvents, slug: "board-night" };
    await loadShops(database.db, [withEvents, second]);
    const summary = await loadShops(database.db, [
      { ...withEvents, hours: undefined },
      { ...second, hours: undefined },
    ]);
    expect(summary.lost).toEqual({
      hours: ["game-night", "board-night"],
      weeklyEvents: [],
      listing: [],
    });
    expect((await shops()).map((row) => row.hours)).toEqual([null, null]);
  });

  const unlisted = testShop("plain", { listed: false });
  it.each([
    [
      "for a new shop without hours, weekly events or a listing",
      [],
      [unlisted],
      { added: ["plain"] },
    ],
    [
      "for a shop that already had no hours, weekly events or listing",
      [unlisted],
      [testShop("plain", { listed: false, phone: "(918) 555-0199" })],
      { updated: ["plain"] },
    ],
    [
      "when a shop's hours change or its weekly events shrink but some remain",
      [withEvents],
      [
        {
          ...withEvents,
          hours: { ...withEvents.hours!, mon: [["12:00", "20:00"]] },
          weeklyEvents: withEvents.weeklyEvents!.slice(0, 1),
        },
      ],
      { updated: ["game-night"], eventsWritten: 1 },
    ],
    ["for a shop listed again", [unlisted], [testShop("plain")], { updated: ["plain"] }],
    [
      "for a shop left out of the file",
      [testShop("plain"), withEvents],
      [testShop("plain")],
      { notInFile: ["game-night"] },
    ],
  ] as [string, ShopEntry[], ShopEntry[], object][])(
    "reports no loss %s",
    async (_, first, next, summary) => {
      await loadShops(database.db, first);
      expect(await loadShops(database.db, next)).toMatchObject({ ...summary, lost: noLosses });
    },
  );
});

describe("importShopFile", () => {
  async function shopFile(name: string, entries: unknown): Promise<string> {
    const path = join(folder, name);
    await writeFile(path, JSON.stringify(entries));
    return path;
  }

  const runs = () =>
    database.db
      .select()
      .from(importRun)
      .where(eq(importRun.source, SHOP_FILE_SOURCE))
      .orderBy(asc(importRun.id));
  const peakMemoryMb = expect.any(Number);

  it("loads the shop file through the import run and logs one succeeded row with its counts", async () => {
    const path = await shopFile("shops.json", [testShop("plain"), withEvents]);

    const counts = {
      shops: 2,
      added: ["plain", "game-night"],
      updated: [],
      unchanged: 0,
      notInFile: [],
      eventsWritten: 2,
      lost: noLosses,
      peakMemoryMb,
    };
    expect(await importShopFile(database.db, path)).toEqual({
      status: "succeeded",
      fileUri: path,
      counts,
    });
    expect((await shops()).map((row) => row.slug)).toEqual(["game-night", "plain"]);
    expect(await runs()).toMatchObject([
      { status: "succeeded", fileUri: path, fileUpdatedAt: null, counts, error: null },
    ]);
  });

  it("always loads the file, having no file date, and logs each run", async () => {
    const path = await shopFile("shops.json", [testShop("plain")]);
    await importShopFile(database.db, path);
    await expectPublication(database, 1n, 0n);

    expect(await importShopFile(database.db, path)).toMatchObject({
      status: "succeeded",
      counts: { added: [], unchanged: 1 },
    });
    expect(await runs()).toMatchObject([{ status: "succeeded" }, { status: "succeeded" }]);
    await expectPublication(database, 1n, 0n);
  });

  it("logs the shops that lost something with the run's counts and still loads the file", async () => {
    await importShopFile(
      database.db,
      await shopFile("shops.json", [testShop("plain"), withEvents]),
    );
    const emptied = await shopFile("emptied.json", [
      testShop("plain", { listed: false }),
      withoutSchedule,
    ]);

    const lost = { hours: ["game-night"], weeklyEvents: ["game-night"], listing: ["plain"] };
    expect(await importShopFile(database.db, emptied)).toMatchObject({
      status: "succeeded",
      counts: { updated: ["plain", "game-night"], lost },
    });
    await expectPublication(database, 2n, 0n);
    expect(await runs()).toMatchObject([
      { status: "succeeded" },
      { status: "succeeded", fileUri: emptied, counts: { lost }, error: null },
    ]);
    const [gameNight, plain] = await shops();
    expect(gameNight).toMatchObject({ hours: null, listed: true });
    expect(plain).toMatchObject({ listed: false });
    expect(await events()).toEqual([]);
  });

  it("logs a failed row and changes nothing when the file fails its check", async () => {
    await importShopFile(database.db, await shopFile("shops.json", [testShop("plain")]));
    const before = await stored();

    // The first shop's change is valid, but the second shop fails the check.
    const bad = await shopFile("bad.json", [
      testShop("plain", { phone: "(918) 555-0199" }),
      { ...testShop("bad"), state: "Oklahoma" },
    ]);
    const outcome = await importShopFile(database.db, bad);

    const error = expect.stringMatching(/^the shop file is invalid:\nshop 2 \(bad\): state/);
    expect(outcome).toEqual({ status: "failed", fileUri: bad, error, counts: { peakMemoryMb } });
    expect(await stored()).toEqual(before);
    expect(await runs()).toMatchObject([
      { status: "succeeded" },
      { status: "failed", fileUri: bad, counts: { peakMemoryMb }, error },
    ]);
  });

  it("logs malformed JSON even when the parser quotes a raw NUL", async () => {
    const bad = await shopFile("bad.json", []);
    await writeFile(bad, '[{"slug": \0}]');
    const error = expect.stringContaining("\\u0000");
    expect(await importShopFile(database.db, bad)).toMatchObject({ status: "failed", error });
    expect(await runs()).toMatchObject([{ status: "failed", error }]);
    expect(await shops()).toEqual([]);
  });

  it("stores the largest fee, a leap day and a supplementary character as given, then changes nothing", async () => {
    const [thursday, friday] = withEvents.weeklyEvents!;
    const boundary = {
      ...withEvents,
      scheduleCheckedOn: "2028-02-29",
      weeklyEvents: [
        thursday!,
        { ...friday!, name: "Dragon Night \u{1F409}", feeCents: 2147483647 },
      ],
    };
    const path = await shopFile("boundary.json", [boundary]);

    await importShopFile(database.db, path);
    const [stored] = await shops();
    expect(stored?.scheduleCheckedOn).toBe("2028-02-29");
    expect((await events())[1]).toMatchObject({
      name: "Dragon Night \u{1F409}",
      feeCents: 2147483647,
    });
    expect(await importShopFile(database.db, path)).toMatchObject({
      status: "succeeded",
      counts: { added: [], updated: [], unchanged: 1, eventsWritten: 0 },
    });
  });

  it("changes nothing when loaded again with a fee of -0", async () => {
    const [thursday] = withEvents.weeklyEvents!;
    const free = { ...withEvents, weeklyEvents: [{ ...thursday!, feeCents: 0 }] };
    const path = await shopFile("free.json", []);
    await writeFile(path, JSON.stringify([free]).replace('"feeCents":0', '"feeCents":-0'));

    await importShopFile(database.db, path);
    expect(await events()).toMatchObject([{ feeCents: 0 }]);
    expect(await importShopFile(database.db, path)).toMatchObject({
      status: "succeeded",
      counts: { updated: [], unchanged: 1, eventsWritten: 0 },
    });
  });
});

describe("describeShopLosses", () => {
  it("says nothing when no shop lost anything", () => {
    expect(describeShopLosses(noLosses)).toEqual([]);
  });

  it.each([
    [{ hours: ["board-wipe-owasso"] }, "1 shop lost hours: board-wipe-owasso"],
    [
      { hours: ["board-wipe-owasso", "dice-addiction-tulsa"] },
      "2 shops lost hours: board-wipe-owasso, dice-addiction-tulsa",
    ],
    [{ weeklyEvents: ["board-wipe-owasso"] }, "1 shop lost weekly events: board-wipe-owasso"],
    [
      { weeklyEvents: ["board-wipe-owasso", "dice-addiction-tulsa"] },
      "2 shops lost weekly events: board-wipe-owasso, dice-addiction-tulsa",
    ],
    [{ listing: ["board-wipe-owasso"] }, "1 shop lost its listing: board-wipe-owasso"],
    [
      { listing: ["board-wipe-owasso", "dice-addiction-tulsa"] },
      "2 shops lost their listing: board-wipe-owasso, dice-addiction-tulsa",
    ],
  ])("words %o as %j", (lost, line) => {
    expect(describeShopLosses({ ...noLosses, ...lost })).toEqual([line]);
  });

  it("gives one line per kind of loss: hours, then weekly events, then listing", () => {
    expect(
      describeShopLosses({
        listing: ["dice-addiction-tulsa"],
        weeklyEvents: ["board-wipe-owasso", "card-vault-owasso"],
        hours: ["board-wipe-owasso"],
      }),
    ).toEqual([
      "1 shop lost hours: board-wipe-owasso",
      "2 shops lost weekly events: board-wipe-owasso, card-vault-owasso",
      "1 shop lost its listing: dice-addiction-tulsa",
    ]);
  });
});
