import { readFileSync } from "node:fs";
import type { ShopEntry } from "@/lib/shop-file";

// Four decimal places keep the latitude distinct from seconds in a request log.
export const privateLatitude = "36.1542";
export const privatePlace = `${privateLatitude},-95.9928`;

// The real shop file, as written by hand (before validation).
export function readShopFile(): unknown {
  return JSON.parse(readFileSync("data/shops.json", "utf8"));
}

export function testShop(slug: string, overrides: Partial<ShopEntry> = {}): ShopEntry {
  return {
    slug,
    name: `Test shop ${slug}`,
    street: "1 Test St",
    city: "Tulsa",
    state: "OK",
    postalCode: "74103",
    phone: "(918) 555-0100",
    website: "https://example.com",
    location: { lat: 36.154, lng: -95.9928, source: "manual" },
    timeZone: "America/Chicago",
    inventoryRoute: "none",
    listed: true,
    ...overrides,
  };
}
