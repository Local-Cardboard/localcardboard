import { describe, expect, it } from "vitest";
import { parseShopFile, type ShopEntry } from "@/lib/shop-file";
import { readShopFile, testShop } from "./fixtures";
import { changeOf, thisChange } from "./pr-change";

// The rules data/shops.json must follow: it parses, slugs are unique,
// and every shop lies in Oklahoma. Not how many shops there are, or their listing,
// inventory routes or time zones, which change as shops join.
function checkShopFile(file: unknown): void {
  for (const { slug, state, location } of parseShopFile(file)) {
    expect(state, slug).toBe("OK");
    expect(location.lat, slug).toBeGreaterThan(33.6);
    expect(location.lat, slug).toBeLessThan(37);
    expect(location.lng, slug).toBeGreaterThan(-103);
    expect(location.lng, slug).toBeLessThan(-94.4);
  }
}

// A shop leaves the site with "listed": false and is never deleted (GLOSSARY.md, Listed):
// each slug the base lists that the head doesn't.
function deletedShopSlugs(
  baseShops: readonly { slug: string }[],
  headShops: readonly { slug: string }[],
): string[] {
  const kept = new Set(headShops.map(({ slug }) => slug));
  return baseShops.map(({ slug }) => slug).filter((slug) => !kept.has(slug));
}

describe("data/shops.json", () => {
  const file = readShopFile() as ShopEntry[];

  it("follows the shop file's rules", () => {
    expect(() => checkShopFile(file)).not.toThrow();
  });

  it("still follows them with a 17th shop", () => {
    expect(() => checkShopFile([...file, testShop("a-17th-shop")])).not.toThrow();
  });

  it("still follows them once a shop has an inventory route", () => {
    const [first, ...rest] = file;
    const routed = [{ ...first!, inventoryRoute: "scheduled_export" as const }, ...rest];
    expect(() => checkShopFile(routed)).not.toThrow();
  });

  it("breaks them with a duplicate slug", () => {
    expect(() => checkShopFile([...file, file[0]])).toThrow(/slug is used by another shop/);
  });

  it("finds a shop taken out, and none in a shop no longer listed", () => {
    const [first, ...rest] = file;
    expect(deletedShopSlugs(file, rest)).toEqual([first!.slug]);
    expect(deletedShopSlugs(file, [{ ...first!, listed: false }, ...rest])).toEqual([]);
    expect(deletedShopSlugs(file, [...file, testShop("a-17th-shop")])).toEqual([]);
  });

  it("deletes no shop in this change", ({ skip }) => {
    const comparison = thisChange();
    if (!comparison) return skip("no main to compare with");
    const { changedFiles, git } = changeOf(comparison);
    if (!changedFiles.includes("data/shops.json")) return;
    const shopsAt = (commit: string) =>
      JSON.parse(git("show", `${commit}:data/shops.json`)) as ShopEntry[];
    const head = comparison.head ? shopsAt(comparison.head) : file;
    expect(
      deletedShopSlugs(shopsAt(comparison.base), head),
      'set "listed": false on a shop that leaves the site instead of deleting it',
    ).toEqual([]);
  });

  it("breaks them with a shop outside Oklahoma", () => {
    const dallas = testShop("a-dallas-shop", {
      city: "Dallas",
      postalCode: "75201",
      location: { lat: 32.7767, lng: -96.797, source: "manual" },
    });
    expect(() => checkShopFile([...file, dallas])).toThrow(/a-dallas-shop/);
  });
});

describe("parseShopFile", () => {
  it("accepts hours, weekly events and a checked-on date", () => {
    const [shop] = parseShopFile([
      testShop("open-late", {
        hours: {
          mon: [],
          tue: [["12:00", "21:00"]],
          wed: [["12:00", "21:00"]],
          thu: [["12:00", "21:00"]],
          fri: [["12:00", "01:00"]],
          sat: [
            ["10:00", "14:00"],
            ["15:00", "23:00"],
          ],
          sun: [],
        },
        weeklyEvents: [{ day: "fri", startsAt: "19:00", format: "commander", feeCents: 500 }],
        scheduleCheckedOn: "2026-10-28",
      }),
    ]);
    expect(shop?.hours?.fri).toEqual([["12:00", "01:00"]]);
  });

  it("names the shop and field for every problem", () => {
    const file = [
      testShop("first"),
      { ...testShop("second"), phone: "918-555-0100" },
      { ...testShop("third"), hours: { mon: [] } },
    ];
    expect(() => parseShopFile(file)).toThrow(
      /shop 2 \(second\): phone must look like[\s\S]*shop 3 \(third\): hours\.tue is missing/,
    );
  });

  it("rejects two shops with the same slug", () => {
    expect(() => parseShopFile([testShop("same"), testShop("same")])).toThrow(
      /shop 2 \(same\): slug is used by another shop/,
    );
  });

  it("requires a checked-on date when hours or events are listed", () => {
    const file = [
      testShop("unchecked", {
        weeklyEvents: [{ day: "thu", startsAt: "18:00", format: "modern" }],
      }),
    ];
    expect(() => parseShopFile(file)).toThrow(/scheduleCheckedOn is required/);
  });

  it("rejects unknown fields, bad times and bad time zones", () => {
    expect(() => parseShopFile([{ ...testShop("extra"), email: "a@b.com" }])).toThrow(/email/);
    expect(() =>
      parseShopFile([
        testShop("late", {
          weeklyEvents: [{ day: "thu", startsAt: "6pm", format: "modern" }],
          scheduleCheckedOn: "2026-10-28",
        }),
      ]),
    ).toThrow(/startsAt must be a 24-hour time/);
    expect(() => parseShopFile([testShop("zone", { timeZone: "Central" })])).toThrow(/timeZone/);
  });

  it("rejects time zone names that aren't a place's, such as EST or +05:00", () => {
    for (const timeZone of ["EST", "CST6CDT", "+05:00", "Etc/GMT+6", "America/Atlantis"]) {
      expect(() => parseShopFile([testShop("zone", { timeZone })]), timeZone).toThrow(
        /shop 1 \(zone\): timeZone must be a time zone name like America\/Chicago/,
      );
    }
  });

  describe("refuses what PostgreSQL can't store as given, naming the field", () => {
    const scheduled = (event: Record<string, unknown>, scheduleCheckedOn = "2026-10-28") =>
      testShop("game-night", {
        weeklyEvents: [{ day: "fri", startsAt: "19:00", format: "commander", ...event }],
        scheduleCheckedOn,
      });

    it.each([
      ["weeklyEvents.0.feeCents must be at most 2147483647", scheduled({ feeCents: 2147483648 })],
      ["scheduleCheckedOn must be in year 1 or later", scheduled({}, "0000-01-01")],
      ["scheduleCheckedOn must be in year 1 or later", scheduled({}, "0000-02-29")],
      ["name has a NUL character", testShop("game-night", { name: "Game\u0000Night" })],
      [
        "weeklyEvents.0.note has half of a surrogate pair",
        scheduled({ note: "Bring \ud83d dice" }),
      ],
      ["weeklyEvents.0.name has half of a surrogate pair", scheduled({ name: "Friday \ude00" })],
      ["street has half of a surrogate", testShop("game-night", { street: "\udc00\ud800 Main" })],
      ["website has a NUL", testShop("game-night", { website: "https://a.example/x\u0000y" })],
    ])("%s", (message, entry) => {
      expect(() => parseShopFile([entry])).toThrow(`shop 1 (game-night): ${message}`);
    });

    it("keeps the largest fee, a leap day, year 1 and a supplementary character", () => {
      for (const scheduleCheckedOn of ["2024-02-29", "0001-01-01"]) {
        const [shop] = parseShopFile([
          scheduled({ name: "Dragon Night \u{1F409}", feeCents: 2147483647 }, scheduleCheckedOn),
        ]);
        expect(shop?.scheduleCheckedOn).toBe(scheduleCheckedOn);
        expect(shop?.weeklyEvents?.[0]).toMatchObject({
          name: "Dragon Night \u{1F409}",
          feeCents: 2147483647,
        });
      }
    });
  });

  it("accepts a place's time zone, with or without daylight saving", () => {
    for (const timeZone of [
      "America/Phoenix",
      "America/Indiana/Indianapolis",
      "Pacific/Honolulu",
    ]) {
      expect(parseShopFile([testShop("zone", { timeZone })])[0]?.timeZone).toBe(timeZone);
    }
  });
});
