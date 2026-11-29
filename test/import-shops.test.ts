import { asc, eq, sql } from "drizzle-orm";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { importRun, shop, shopWeeklyEvent } from "@/db/schema";
import { listCountedShops, loadShops, shopSchedule } from "@/db/shops";
import { parseShopFile, type ShopEntry } from "@/lib/shop-file";
import { describeShopLosses, importShopFile, SHOP_FILE_SOURCE } from "@/lib/shop-import";
import { runCommand, steadyOutput } from "./command";
import { hasRealPostgres, openTestDatabase, resetShops, type TestDatabase } from "./db";
import { readShopFile, testShop } from "./fixtures";

let database: TestDatabase;
let folder: string;

beforeAll(async () => {
  database = await openTestDatabase();
  folder = await mkdtemp(join(tmpdir(), "shop-import-"));
});

beforeEach(async () => {
  await resetShops(database);
  await database.rows(sql`DELETE FROM import_run WHERE source = ${SHOP_FILE_SOURCE}`);
});

afterAll(async () => {
  await database.close();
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
    expect((await shopSchedule(database.db, "game-night"))?.hours).toBeUndefined();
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

  it("reports no loss for a new shop without hours, weekly events or a listing", async () => {
    const summary = await loadShops(database.db, [testShop("plain", { listed: false })]);
    expect(summary).toMatchObject({ added: ["plain"], lost: noLosses });
  });

  it("reports no loss for a shop that already had no hours, weekly events or listing", async () => {
    await loadShops(database.db, [testShop("plain", { listed: false })]);
    const summary = await loadShops(database.db, [
      testShop("plain", { listed: false, phone: "(918) 555-0199" }),
    ]);
    expect(summary).toMatchObject({ updated: ["plain"], lost: noLosses });
  });

  it("reports no loss when a shop's hours change or its weekly events shrink but some remain", async () => {
    await loadShops(database.db, [withEvents]);
    const summary = await loadShops(database.db, [
      {
        ...withEvents,
        hours: { ...withEvents.hours!, mon: [["12:00", "20:00"]] },
        weeklyEvents: withEvents.weeklyEvents!.slice(0, 1),
      },
    ]);
    expect(summary).toMatchObject({ updated: ["game-night"], eventsWritten: 1, lost: noLosses });
  });

  it("reports no loss for a shop listed again", async () => {
    await loadShops(database.db, [testShop("plain", { listed: false })]);
    const summary = await loadShops(database.db, [testShop("plain")]);
    expect(summary).toMatchObject({ updated: ["plain"], lost: noLosses });
  });

  it("reports no loss for a shop left out of the file", async () => {
    await loadShops(database.db, [testShop("plain"), withEvents]);
    const summary = await loadShops(database.db, [testShop("plain")]);
    expect(summary).toMatchObject({ notInFile: ["game-night"], lost: noLosses });
  });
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

    expect(await importShopFile(database.db, path)).toMatchObject({
      status: "succeeded",
      counts: { added: [], unchanged: 1 },
    });
    expect(await runs()).toMatchObject([{ status: "succeeded" }, { status: "succeeded" }]);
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
    const before = { shops: await shops(), events: await events() };

    // The first shop's change is valid, but the second shop fails the check.
    const bad = await shopFile("bad.json", [
      testShop("plain", { phone: "(918) 555-0199" }),
      { ...testShop("bad"), state: "Oklahoma" },
    ]);
    const outcome = await importShopFile(database.db, bad);

    const error = expect.stringMatching(/^the shop file is invalid:\nshop 2 \(bad\): state/);
    expect(outcome).toEqual({ status: "failed", fileUri: bad, error, counts: { peakMemoryMb } });
    expect({ shops: await shops(), events: await events() }).toEqual(before);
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

  it.each(["bad\0slug", "bad\ud800slug"])("logs the invalid slug %j", async (slug) => {
    const bad = await shopFile("bad.json", [{ ...withEvents, slug }]);
    const error = expect.stringContaining(`shop 1 (${JSON.stringify(slug).slice(1, -1)}): slug`);
    expect(await importShopFile(database.db, bad)).toMatchObject({ status: "failed", error });
    expect(await runs()).toMatchObject([{ status: "failed", error }]);
    expect(await shops()).toEqual([]);
  });

  // Each reached PostgreSQL before, which refused the first three mid-save and stored
  // U+FFFD for the last two.
  it.each([
    ["weeklyEvents.1.feeCents must be at most", { feeCents: 2147483648 }],
    ["scheduleCheckedOn must be in year 1 or later", {}, "0000-01-01"],
    ["weeklyEvents.1.name has a NUL character", { name: "Friday\u0000Night" }],
    ["weeklyEvents.1.name has half of a surrogate pair", { name: "Friday \ud83d" }],
    ["weeklyEvents.1.note has half of a surrogate pair", { note: "\ude00 dice" }],
  ] as const)(
    "logs a failed row naming %s and leaves the stored shops",
    async (field, event, date?: string) => {
      await importShopFile(database.db, await shopFile("shops.json", [withEvents]));
      const before = { shops: await shops(), events: await events() };
      const scheduleCheckedOn = date ?? withEvents.scheduleCheckedOn;
      const [thursday, friday] = withEvents.weeklyEvents!;
      const bad = await shopFile("bad.json", [
        { ...withEvents, scheduleCheckedOn, weeklyEvents: [thursday, { ...friday, ...event }] },
      ]);

      const error = `the shop file is invalid:\nshop 1 (game-night): ${field}`;
      expect(await importShopFile(database.db, bad)).toMatchObject({
        status: "failed",
        error: expect.stringContaining(error),
      });
      expect({ shops: await shops(), events: await events() }).toEqual(before);
      expect(await runs()).toMatchObject([{ status: "succeeded" }, { status: "failed" }]);
    },
  );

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

// The command itself, on the worker's database: what it prints and its exit code.
// Each command takes 1 to 3 seconds to start and run, more on a loaded machine.
describe.runIf(hasRealPostgres)("npm run import:shops", { timeout: 30_000 }, () => {
  const importShops = async (...args: string[]) => {
    const ran = await runCommand("src/imports/shops.ts", args);
    return { ...ran, stdout: steadyOutput(ran.stdout) };
  };

  it("prints what it added, then on the next file what changed and each shop that lost something", async () => {
    const first = join(folder, "first.json");
    await writeFile(first, JSON.stringify([testShop("plain"), withEvents]));
    expect(await importShops(first)).toEqual({
      status: 0,
      stdout: [
        "import:shops: 2 added, 0 updated, 0 unchanged, 2 weekly events written",
        "  added plain",
        "  added game-night",
        "  peak memory N MB",
        "",
      ].join("\n"),
      stderr: "",
    });

    const next = join(folder, "next.json");
    await writeFile(next, JSON.stringify([withoutSchedule]));
    expect(await importShops(next)).toEqual({
      status: 0,
      stdout: [
        "import:shops: 0 added, 1 updated, 0 unchanged, 0 weekly events written",
        "  updated game-night",
        "  peak memory N MB",
        "",
      ].join("\n"),
      stderr: [
        "  warning: 1 shop lost hours: game-night",
        "  warning: 1 shop lost weekly events: game-night",
        `  warning: plain is in the database but not in ${next}; left as it is`,
        "",
      ].join("\n"),
    });
  });

  it("exits with 1, saying why, on a file that fails its check or on two files", async () => {
    const bad = join(folder, "bad.json");
    await writeFile(bad, JSON.stringify([testShop("plain", { slug: "Not A Slug" })]));
    expect(await importShops(bad)).toEqual({
      status: 1,
      stdout: "",
      stderr:
        "import:shops: the shop file is invalid:\nshop 1 (Not A Slug): slug must be lowercase words joined by hyphens\n",
    });
    expect(await shops()).toEqual([]);
    expect(await importShops(bad, bad)).toEqual({
      status: 1,
      stdout: "",
      stderr: "import:shops: takes one file, not 2\n",
    });
  });
});
