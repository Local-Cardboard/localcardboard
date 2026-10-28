import { describe, expect, it } from "vitest";
import { parseShopFile } from "@/lib/shop-file";
import { readShopFile, testShop } from "./fixtures";

describe("data/shops.json", () => {
  const shops = parseShopFile(readShopFile());

  it("holds the 16 pilot shops, each with its own slug", () => {
    expect(shops).toHaveLength(16);
    expect(new Set(shops.map((shop) => shop.slug)).size).toBe(16);
  });

  it("starts every shop listed, with no inventory route, on Tulsa time", () => {
    for (const shop of shops) {
      expect(shop.listed, shop.slug).toBe(true);
      expect(shop.inventoryRoute, shop.slug).toBe("none");
      expect(shop.timeZone, shop.slug).toBe("America/Chicago");
    }
  });

  it("puts every shop inside Oklahoma", () => {
    for (const { slug, state, location } of shops) {
      expect(state, slug).toBe("OK");
      expect(location.lat, slug).toBeGreaterThan(33.6);
      expect(location.lat, slug).toBeLessThan(37);
      expect(location.lng, slug).toBeGreaterThan(-103);
      expect(location.lng, slug).toBeLessThan(-94.4);
    }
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
});
