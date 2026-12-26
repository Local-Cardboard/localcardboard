import { beforeEach, describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { Area } from "@/db/geography";
import { search } from "@/db/search/engine";
import { resultOrder } from "@/db/search/order";
import { picksByDefault, representativeColumnsFor } from "@/db/search/representative";
import { loadShops } from "@/db/shops";
import { database, expectIgnored, expectNameSearch, printings, searchData } from "./search-data";
import {
  editedLine,
  loadPrintings,
  loadStock,
  printingId,
  searchLine,
  searchLines,
  testShops,
  testArea,
} from "./search-fixtures";

// Which printing stands for a card without stock or prefer: (#133): from
// the card's printings that match the search, the newest released is:default printing,
// else the newest released; English first; unreleased previews only when nothing else
// matches. Lightning Bolt's two fixture printings, lea 161 (1993) and m11 149 (2010),
// are both default; the made-up ones below are other Lightning Bolt printings.

searchData({ printings: searchLines, control: "Shock" });

const m11 = searchLine("Lightning Bolt", "m11");

// A made-up Lightning Bolt printing in set `set`, collector number s<n>, released on
// `released`, with `changes` on top: default, English, as m11's is, unless they say not.
const bolt = (n: number, set: string, released: string, changes: Record<string, unknown> = {}) =>
  editedLine(m11, n, { set, released_at: released, ...changes });

// An in-stock card is shown by a printing a counted shop has a fitting copy of (#134).
// The rules above break ties and apply to cards without a fitting copy.
describe("the representative printing of an in-stock card", () => {
  const lea = printingId("Lightning Bolt", "lea");
  const m11Id = printingId("Lightning Bolt", "m11");

  beforeEach(async () => {
    await loadShops(database.db, testShops);
  });

  // Lightning Bolt's printing as "set number", and whether it's in stock.
  const stockedBolt = async (text: string, area?: Area) => {
    const result = await search(database.db, {
      text: `!"Lightning Bolt" ${text} include:unstocked`,
      area,
    });
    if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
    return result.cards
      .filter((card) => card.name === "Lightning Bolt")
      .map((card) => [`${card.printing.setCode} ${card.printing.collectorNumber}`, card.inStock]);
  };

  it("with a copy word, is the printing of the fitting copy, not one that passes on its own", async () => {
    // A newer printing in foil, which passes is:foil on its own: no shop has it.
    await loadPrintings(database, [bolt(1, "zza", "2021-01-01")]);
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: m11Id, finish: "foil" },
      { shop: "test-midtown", scryfallId: lea, finish: "nonfoil" },
    ]);
    expect(await stockedBolt("is:foil")).toEqual([["m11 149", true]]);
    expect(await stockedBolt("is:nonfoil")).toEqual([["lea 161", true]]);
  });

  it("of a card with no fitting copy, is picked from its matching printings", async () => {
    // lea comes only in nonfoil: no shop has a foil Lightning Bolt.
    await loadStock(database, [{ shop: "test-downtown", scryfallId: lea }]);
    expect(await stockedBolt("is:foil")).toEqual([["m11 149", false]]);
  });

  it("inside the search area, counts only copies at shops in the area", async () => {
    await loadStock(database, [
      { shop: "test-oklahoma-city", scryfallId: m11Id },
      { shop: "test-midtown", scryfallId: lea },
    ]);
    expect(await stockedBolt("")).toEqual([["m11 149", true]]);
    expect(await stockedBolt("", testArea)).toEqual([["lea 161", true]]);
    // In the area, the only foil copy is outside it: picked from the matching printings.
    expect(await stockedBolt("is:foil", testArea)).toEqual([["m11 149", false]]);
  });
});

// prefer:oldest and prefer:newest pick by release date alone, after the fitting copy
// step, as Scryfall does (#136; research note §2, "prefer:oldest, newest and best"): a
// printing in another language or an atypical one, and with newest an unreleased
// preview, can stand for the card. Printings released the same day go by their set, a
// promo set's last for oldest and first for newest, then by the lowest Scryfall ID, as
// Scryfall's do (LOC-33; research note §2, "Printings released the same day, for
// prefer:"). prefer:best is as if prefer: were left out.
describe("prefer:", () => {
  it("warns on equals and searches a name for a greater-than comparison", async () => {
    await expectIgnored("prefer=oldest", 'prefer: takes only ":"');
    await expectNameSearch("prefer>oldest", "preferoldest");
  });

  it("changes which printing is shown, never which cards are found or the counts", async () => {
    await loadShops(database.db, testShops);
    await loadStock(database, [{ shop: "test-downtown", scryfallId: printingId("Shock") }]);
    const cards = async (text: string) => {
      const result = await search(database.db, { text });
      if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
      const { total, leftOut } = result;
      return { names: result.cards.map((card) => card.name), total, leftOut };
    };
    for (const text of ["t:instant", "t:instant include:unstocked", "mv<3"]) {
      const without = await cards(text);
      expect(without.total, text).toBeGreaterThan(0);
      expect(await cards(`${text} prefer:oldest`), text).toEqual(without);
      expect(await cards(`${text} prefer:newest`), text).toEqual(without);
    }
  });
});

describe("prefer: by kind of printing", () => {
  it("changes which printing is shown, never which cards are found or the counts", async () => {
    await loadShops(database.db, testShops);
    await loadStock(database, [{ shop: "test-downtown", scryfallId: printingId("Shock") }]);
    const cards = async (text: string) => {
      const result = await search(database.db, { text });
      if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
      const { total, leftOut } = result;
      return { names: result.cards.map((card) => card.name), total, leftOut };
    };
    for (const text of ["t:instant", "t:instant include:unstocked"]) {
      const without = await cards(text);
      for (const value of ["promo", "default", "atypical", "ub", "notub"]) {
        expect(await cards(`${text} prefer:${value}`), `${text} prefer:${value}`).toEqual(without);
      }
    }
  });

  it("omits is_default only when unique:cards and prefer: do not need it, keeping unique:prints tie-breaks exact", async () => {
    const dialect = new PgDialect();
    expect(picksByDefault("newest")).toBe(false);
    expect(picksByDefault("oldest")).toBe(false);
    expect(picksByDefault("promo")).toBe(false);
    for (const pref of [
      undefined,
      "best",
      "default",
      "atypical",
      "universesbeyond",
      "notuniversesbeyond",
      "usd-low",
      "usd-high",
    ]) {
      expect(picksByDefault(pref), String(pref)).toBe(true);
    }
    expect(dialect.sqlToQuery(representativeColumnsFor({ isDefault: false })).sql).not.toContain(
      "is_default",
    );
    expect(dialect.sqlToQuery(resultOrder("name", "asc", "cards").by).sql).not.toContain(
      "is_default",
    );
    expect(dialect.sqlToQuery(resultOrder("name", "asc", "prints").by).sql).toContain("is_default");

    // With unique:prints, same-day printings still break ties with is_default (default before
    // borderless) even under prefer:newest / prefer:oldest / prefer:promo.
    await loadPrintings(database, [
      bolt(1, "zza", "2021-01-01", { border_color: "borderless" }),
      bolt(2, "zzb", "2021-01-01"),
    ]);
    const shownBolt = async (text: string) =>
      (await printings(`!"Lightning Bolt" ${text}`))
        .filter((shown) => shown.startsWith("Lightning Bolt "))
        .map((shown) => shown.replace("Lightning Bolt ", ""));
    for (const prefer of ["newest", "oldest", "promo"]) {
      expect(await shownBolt(`year>2015 unique:prints prefer:${prefer}`), prefer).toEqual([
        "zzb s2",
        "zza s1",
      ]);
    }
  });
});
