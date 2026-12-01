import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { search, type SearchRequest } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import {
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
  watchDatabaseWrites,
  type WatchedDatabase,
} from "./db";
import { placeAfter } from "./search-data";
import {
  criteriaLines,
  idIn,
  loadPrintings,
  loadStock,
  printingId,
  searchLines,
  testShops,
} from "./search-fixtures";

// lang: (language:), a copy word (#108; decision 65): it tests the language of a shop's
// copy, by the fitting copy rule (search-copies.test.ts). Without lang:, copies in any
// language count. A card with no fitting copy is tested on its printing's own language:
// our card file holds English, or the only printed language. Research note §2,
// "Languages".

let database: TestDatabase;
let writes: WatchedDatabase;

// Crystalline Giant's Japanese printing (iko 387), the one card file printing of it
// we load here.
const crystallineLines = criteriaLines.filter((line) => line.includes('"Crystalline Giant"'));

const load = async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, [...searchLines, ...crystallineLines]);
};

beforeAll(async () => {
  database = await openTestDatabase();
  writes = await watchDatabaseWrites(database, {
    leftEmpty: ["stock_line", "dropped_stock_line", "stock_arrival"],
  });
});

beforeEach(() => writes.loadUnlessHeld(load));

afterAll(async () => {
  await database.close();
});

async function find(text: string, options: Omit<SearchRequest, "text"> = {}) {
  const result = await search(database.db, { text, ...options });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result;
}

const names = async (text: string) => (await find(text)).cards.map((card) => card.name);

// Each card's name, whether it's in stock, and its shops' slugs.
const shown = async (text: string) =>
  (await find(text)).cards.map((card) => [
    card.name,
    card.inStock,
    card.shops.map((shop) => shop.slug),
  ]);

// Shock (m21 159), an English printing in nonfoil and foil.
const shock = printingId("Shock");
const crystalline = idIn(crystallineLines, "Crystalline Giant");

describe("lang:", () => {
  it("tests the copy's language, by code, printed code or name", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, lang: "en" },
      { shop: "test-midtown", scryfallId: shock, lang: "ja" },
    ]);
    for (const text of ["shock lang:ja", "shock lang:jp", "shock lang:japanese"]) {
      expect(await shown(text), text).toEqual([["Shock", true, ["test-midtown"]]]);
    }
    expect(await shown("shock language:en")).toEqual([["Shock", true, ["test-downtown"]]]);
  });

  it("reads Scryfall's other spellings, ignoring capitals, spaces, underscores and hyphens", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, lang: "zhs" },
      { shop: "test-midtown", scryfallId: shock, lang: "ja" },
    ]);
    for (const text of ['shock lang:"Simplified Chinese"', "shock lang:zh_cn", "shock LANG:CS"]) {
      expect(await shown(text), text).toEqual([["Shock", true, ["test-downtown"]]]);
    }
    for (const text of ["shock lang:jpn", "shock lang:ja-jp", "shock lang=ja"]) {
      expect(await shown(text), text).toEqual([["Shock", true, ["test-midtown"]]]);
    }
  });

  it("counts copies in any language without it", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: shock, lang: "ja" }]);
    expect(await shown("shock")).toEqual([["Shock", true, ["test-downtown"]]]);
  });

  it("never splits one search across two copies", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, finish: "foil", lang: "en" },
      { shop: "test-downtown", scryfallId: shock, finish: "nonfoil", lang: "ja" },
      { shop: "test-midtown", scryfallId: shock, finish: "foil", lang: "ja" },
    ]);
    expect(await shown("shock is:foil lang:ja")).toEqual([["Shock", true, ["test-midtown"]]]);
  });
});

describe("negation and or", () => {
  it("work pair by pair", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, lang: "es" },
      { shop: "test-midtown", scryfallId: shock, lang: "en" },
    ]);
    expect(await shown("shock -lang:en")).toEqual([["Shock", true, ["test-downtown"]]]);
    expect(await shown("shock (lang:ja or lang:es)")).toEqual([["Shock", true, ["test-downtown"]]]);
    // Nor does the printing, which is English.
    expect(await find("shock (lang:ja or lang:fr)")).toMatchObject({ total: 0, leftOut: 0 });
  });
});

describe("a card with no fitting copy", () => {
  it("is tested on its printing's own language", async () => {
    expect(await names("(shock or crystalline) lang:ja include:unstocked")).toEqual([
      "Crystalline Giant",
    ]);
    expect(await names("(shock or crystalline) lang:en include:unstocked")).toEqual(["Shock"]);
    expect(await names("(shock or crystalline) -lang:en include:unstocked")).toEqual([
      "Crystalline Giant",
    ]);
    expect(await find("(shock or crystalline) lang:fr include:unstocked")).toMatchObject({
      total: 0,
    });
  });

  it("includes a card whose copies are all in another language", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: crystalline, lang: "en" }]);
    expect(await shown("crystalline lang:ja include:unstocked")).toEqual([
      ["Crystalline Giant", false, []],
    ]);
  });
});

describe("Scryfall's other values", () => {
  it("lang:any, or lang:all, matches every copy and printing; -lang:any none", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: shock, lang: "ja" }]);
    for (const text of ["shock lang:any", "shock lang:all"]) {
      expect(await shown(text), text).toEqual([["Shock", true, ["test-downtown"]]]);
    }
    expect(await names("crystalline lang:any include:unstocked")).toEqual(["Crystalline Giant"]);
    expect(await find("shock -lang:any include:unstocked")).toMatchObject({ total: 0 });
  });

  it("ignores an unknown language or a pattern, with a warning", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: shock, lang: "ja" }]);
    for (const [text, reason] of [
      ["lang:xx", 'lang: unknown language "xx"'],
      ["lang:japan", 'lang: unknown language "japan"'],
      ["lang:/ja/", "lang: takes no pattern"],
    ] as const) {
      const result = await find(`shock ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Shock"]);
      const span = placeAfter("shock ", text);
      expect(result.warnings, text).toEqual([{ text, kind: "unknown", reason, span }]);
    }
  });

  it("searches for a name when lang doesn't take the comparison", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: shock, lang: "ja" }]);
    for (const text of ["lang!=ja", "lang>ja"]) {
      expect(await find(`shock ${text}`), text).toMatchObject({ total: 0, warnings: [] });
    }
  });

  it("leaves in: with a language and new:language ignored for lack of data (decision 65)", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: shock, lang: "ja" }]);
    for (const text of ["in:ja", "new:language"]) {
      const result = await find(`shock ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Shock"]);
      expect(result.warnings, text).toMatchObject([{ text, kind: "no-data" }]);
    }
  });
});
