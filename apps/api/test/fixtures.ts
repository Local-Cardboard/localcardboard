import { readFileSync } from "node:fs";
import type { DeckEntry, DeckList } from "@/lib/deck/deck-list";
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

// An entry of a deck list, one copy in the main deck unless `written` says otherwise.
export const entry = (written: Partial<DeckEntry> & { name: string }): DeckEntry => ({
  section: "main",
  quantity: 1,
  ...written,
});

export const deckOf = (entries: DeckEntry[]): DeckList => ({
  source: { kind: "paste" },
  entries,
  leftOut: [],
});
