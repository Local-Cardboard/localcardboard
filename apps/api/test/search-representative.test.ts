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
  loadSets,
  loadStock,
  printingId,
  representativeLines,
  searchLine,
  searchLines,
  setIdOf,
  setListLines,
  testShops,
  testArea,
} from "./search-fixtures";
import { syntheticId } from "./scryfall-fixtures";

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

// Not default: a borderless frame, Scryfall's commonest atypical printing.
const borderless = { border_color: "borderless" };
const japanese = { lang: "ja" };
// A made-up Scryfall ID, for a test of their order: n's is lower than n + 1's.
const scryfallId = (n: number) => ({ id: syntheticId(n) });
// A made-up promo set, as psos is for sos.
const promoSet = JSON.stringify({
  ...(JSON.parse(setListLines[0]!) as Record<string, unknown>),
  id: setIdOf("zzp"),
  code: "zzp",
  set_type: "promo",
});
// A made-up set of promos whose type isn't promo, as puma is for uma.
const masterpieceSet = JSON.stringify({
  ...(JSON.parse(setListLines[0]!) as Record<string, unknown>),
  id: setIdOf("zzc"),
  code: "zzc",
  set_type: "masterpiece",
});

// Lightning Bolt's printing as "set number". !"Lightning Bolt" also finds Emeritus of
// Conflict // Lightning Bolt, by its back face.
const shownBolt = async (text: string) =>
  (await printings(`!"Lightning Bolt" ${text}`))
    .filter((shown) => shown.startsWith("Lightning Bolt "))
    .map((shown) => shown.replace("Lightning Bolt ", ""));

describe("the representative printing", () => {
  it("is one of the card's printings that match the search", async () => {
    expect(await shownBolt("")).toEqual(["m11 149"]);
    expect(await shownBolt("s:lea")).toEqual(["lea 161"]);
    expect(await shownBolt("year<2000")).toEqual(["lea 161"]);
  });

  it("is the newest released is:default printing, else the newest released", async () => {
    await loadPrintings(database, [
      bolt(1, "zza", "2020-01-01", borderless),
      bolt(2, "zzb", "2021-01-01", borderless),
    ]);
    expect(await shownBolt("")).toEqual(["m11 149"]);
    expect(await shownBolt("year>2015")).toEqual(["zzb s2"]);
    expect(await shownBolt("-s:zzb year>2015")).toEqual(["zza s1"]);
  });

  it("is English when an English printing matches", async () => {
    await loadPrintings(database, [
      bolt(1, "zza", "2020-01-01", japanese),
      bolt(2, "zzb", "2021-01-01", borderless),
      bolt(3, "zzc", "2022-01-01", japanese),
    ]);
    expect(await shownBolt("")).toEqual(["m11 149"]);
    // English comes before default: a newer default Japanese printing loses to an
    // English one that isn't default.
    expect(await shownBolt("year>2015")).toEqual(["zzb s2"]);
    expect(await shownBolt("lang:ja")).toEqual(["zzc s3"]);
    expect(await shownBolt("-s:zzb year>2015")).toEqual(["zzc s3"]);
  });

  it("is an unreleased preview only when no released printing matches", async () => {
    await loadPrintings(database, [
      bolt(1, "zza", "2099-01-01"),
      bolt(2, "zzb", "2021-01-01", { ...borderless, ...japanese }),
    ]);
    // A released printing, even one neither English nor default, beats a preview.
    expect(await shownBolt("year>2015")).toEqual(["zzb s2"]);
    expect(await shownBolt("s:zza")).toEqual(["zza s1"]);
  });

  it("settles printings released the same day by set code, then collector number", async () => {
    await loadPrintings(database, [
      bolt(1, "zzb", "2021-01-01"),
      bolt(2, "zza", "2021-01-01"),
      bolt(3, "zza", "2021-01-01"),
    ]);
    expect(await shownBolt("")).toEqual(["zza s2"]);
    expect(await shownBolt("-cn:s2")).toEqual(["zza s3"]);
    expect(await shownBolt("s:zzb or s:m11")).toEqual(["zzb s1"]);
  });

  it("in one set, is the printing with the lowest collector number, read as a number", async () => {
    await loadPrintings(database, representativeLines);
    expect(await printings('!"Angelic Purge"')).toEqual(["Angelic Purge inr 9"]);
  });
});

// An in-stock card is shown by a printing a counted shop has a fitting copy of (#134).
// The rules above break ties and apply to cards without a fitting copy.
describe("the representative printing of an in-stock card", () => {
  const lea = printingId("Lightning Bolt", "lea");
  const m11Id = printingId("Lightning Bolt", "m11");
  // The ID of bolt(n, ...)'s printing.
  const syntheticBolt = (n: number) =>
    (JSON.parse(bolt(n, "zza", "2021-01-01")) as { id: string }).id;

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

  it("is a printing a shop has, though a newer one matches", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: lea }]);
    expect(await stockedBolt("")).toEqual([["lea 161", true]]);
  });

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

  it("among the printings shops have, follows the rules above", async () => {
    await loadPrintings(database, [
      bolt(1, "zza", "2021-01-01", borderless),
      // The newest default printing: no shop has it.
      bolt(2, "zzb", "2022-01-01"),
    ]);
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: lea },
      { shop: "test-midtown", scryfallId: m11Id },
      { shop: "test-midtown", scryfallId: syntheticBolt(1) },
    ]);
    // m11 is the newest default printing a shop has; zza is newer, but not default.
    expect(await stockedBolt("")).toEqual([["m11 149", true]]);
    expect(await stockedBolt("-s:m11")).toEqual([["lea 161", true]]);
    expect(await stockedBolt("-s:m11 -s:lea")).toEqual([["zza s1", true]]);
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

  it("with prefer:, is still a printing a shop has (#136)", async () => {
    await loadPrintings(database, [bolt(1, "zza", "2021-01-01")]);
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: lea },
      { shop: "test-midtown", scryfallId: m11Id },
    ]);
    expect(await stockedBolt("prefer:oldest")).toEqual([["lea 161", true]]);
    expect(await stockedBolt("prefer:newest")).toEqual([["m11 149", true]]);
    expect(await stockedBolt("-s:lea prefer:oldest")).toEqual([["m11 149", true]]);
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
  it("oldest shows each card by its oldest matching printing", async () => {
    expect(await shownBolt("prefer:oldest")).toEqual(["lea 161"]);
    expect(await shownBolt("year>2000 prefer:oldest")).toEqual(["m11 149"]);
  });

  it("oldest goes by the date alone, whatever the language or frame", async () => {
    await loadPrintings(database, [bolt(1, "zza", "1990-01-01", { ...borderless, ...japanese })]);
    expect(await shownBolt("prefer:oldest")).toEqual(["zza s1"]);
  });

  it("newest goes by the date alone, an unreleased preview too", async () => {
    await loadPrintings(database, [bolt(1, "zza", "2021-01-01", { ...borderless, ...japanese })]);
    expect(await shownBolt("prefer:newest")).toEqual(["zza s1"]);
    await loadPrintings(database, [bolt(2, "zzb", "2099-01-01", borderless)]);
    expect(await shownBolt("prefer:newest")).toEqual(["zzb s2"]);
    expect(await shownBolt("year<2050 prefer:newest")).toEqual(["zza s1"]);
  });

  it("in one set, settles printings released the same day by the lowest Scryfall ID, whatever the language, frame or number", async () => {
    await loadPrintings(database, [
      bolt(1, "zza", "1990-01-01", scryfallId(3)),
      bolt(2, "zza", "1990-01-01", { ...japanese, ...borderless, ...scryfallId(1) }),
      bolt(3, "zza", "1990-01-01", scryfallId(2)),
      bolt(4, "zza", "2099-01-01", scryfallId(5)),
      bolt(5, "zza", "2099-01-01", { ...borderless, ...scryfallId(4) }),
    ]);
    expect(await shownBolt("prefer:oldest")).toEqual(["zza s2"]);
    expect(await shownBolt("-cn:s2 prefer:oldest")).toEqual(["zza s3"]);
    expect(await shownBolt("prefer:newest")).toEqual(["zza s5"]);
  });

  it("between sets, settles printings released the same day with a promo set's last for oldest and first for newest, then by the lowest Scryfall ID", async () => {
    await loadSets(database, [promoSet]);
    await loadPrintings(database, [
      bolt(1, "zzp", "1990-01-01", scryfallId(1)),
      bolt(2, "zza", "1990-01-01", scryfallId(3)),
      bolt(3, "zzb", "1990-01-01", scryfallId(2)),
      bolt(4, "zzp", "2099-01-01", scryfallId(6)),
      bolt(5, "zza", "2099-01-01", { promo: true, ...scryfallId(5) }),
      bolt(6, "zzb", "2099-01-01", scryfallId(4)),
    ]);
    expect(await shownBolt("prefer:oldest")).toEqual(["zzb s3"]);
    expect(await shownBolt("prefer:newest")).toEqual(["zzp s4"]);
    expect(await shownBolt("-s:zzp prefer:newest")).toEqual(["zzb s6"]);
  });

  it("counts a set whose printings are all promos as a promo set, whatever its type", async () => {
    await loadSets(database, [masterpieceSet]);
    await loadPrintings(database, [
      bolt(1, "zzc", "1990-01-01", { promo: true, ...scryfallId(1) }),
      bolt(2, "zza", "1990-01-01", scryfallId(2)),
      bolt(3, "zzc", "2099-01-01", { promo: true, ...scryfallId(4) }),
      bolt(4, "zza", "2099-01-01", scryfallId(3)),
    ]);
    expect(await shownBolt("prefer:oldest")).toEqual(["zza s2"]);
    expect(await shownBolt("prefer:newest")).toEqual(["zzc s3"]);
  });

  it("best is as if prefer: were left out", async () => {
    await loadPrintings(database, [
      bolt(1, "zza", "2020-01-01", borderless),
      bolt(2, "zzb", "2099-01-01"),
    ]);
    expect(await shownBolt("prefer:best")).toEqual(["m11 149"]);
    expect(await shownBolt("year>2015 prefer:best")).toEqual(["zza s1"]);
  });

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
  const promo = { promo: true };
  const ub = { promo_types: ["universesbeyond"] };

  it("promo shows each card by its newest matching promo, whatever the language or frame", async () => {
    await loadPrintings(database, [
      bolt(1, "zza", "2015-01-01", promo),
      bolt(2, "zzb", "2016-01-01", { ...promo, ...borderless, ...japanese }),
    ]);
    expect(await shownBolt("prefer:promo")).toEqual(["zzb s2"]);
    expect(await shownBolt("-s:zzb prefer:promo")).toEqual(["zza s1"]);
    // An unreleased preview too, as Scryfall shows Solemn Simulacrum by pw26 19.
    await loadPrintings(database, [bolt(3, "zzc", "2099-01-01", promo)]);
    expect(await shownBolt("prefer:promo")).toEqual(["zzc s3"]);
  });

  it("promo shows a card with no matching promo by the default pick", async () => {
    await loadPrintings(database, [bolt(1, "zza", "2015-01-01", promo)]);
    expect(await shownBolt("-is:promo prefer:promo")).toEqual(["m11 149"]);
    expect(await shownBolt("s:lea prefer:promo")).toEqual(["lea 161"]);
  });

  it("atypical (nondefault) shows each card by its newest matching atypical printing, whatever the language", async () => {
    await loadPrintings(database, [
      bolt(1, "zza", "2015-01-01", borderless),
      bolt(2, "zzb", "2016-01-01", { ...borderless, ...japanese }),
    ]);
    expect(await shownBolt("prefer:atypical")).toEqual(["zzb s2"]);
    expect(await shownBolt("prefer:nondefault")).toEqual(["zzb s2"]);
    expect(await shownBolt("-s:zzb prefer:atypical")).toEqual(["zza s1"]);
    await loadPrintings(database, [bolt(3, "zzc", "2099-01-01", borderless)]);
    expect(await shownBolt("prefer:atypical")).toEqual(["zzc s3"]);
    // None atypical: the default pick.
    expect(await shownBolt("is:default prefer:atypical")).toEqual(["m11 149"]);
  });

  it("promo and atypical settle printings released the same day in one set by collector number, whatever the language or the Scryfall ID", async () => {
    await loadPrintings(database, [
      bolt(1, "zza", "2020-01-01", { ...promo, ...borderless, ...japanese, ...scryfallId(3) }),
      bolt(2, "zza", "2020-01-01", { ...promo, ...borderless, ...scryfallId(2) }),
      bolt(3, "zza", "2020-01-01", { ...promo, ...borderless, ...scryfallId(1) }),
    ]);
    expect(await shownBolt("prefer:promo")).toEqual(["zza s1"]);
    expect(await shownBolt("prefer:atypical")).toEqual(["zza s1"]);
    expect(await shownBolt("-cn:s1 prefer:atypical")).toEqual(["zza s2"]);
  });

  it("promo and atypical settle printings released the same day between sets with a promo set's first, then by set code, whatever the language or is:default", async () => {
    await loadSets(database, [promoSet]);
    await loadPrintings(database, [
      bolt(1, "zza", "2020-01-01", { ...promo, ...borderless, ...japanese, ...scryfallId(1) }),
      bolt(2, "zzp", "2020-01-01", { ...promo, ...borderless, ...japanese, ...scryfallId(3) }),
      bolt(3, "zzb", "2020-01-01", { ...promo, ...scryfallId(2) }),
    ]);
    expect(await shownBolt("prefer:promo")).toEqual(["zzp s2"]);
    expect(await shownBolt("prefer:atypical")).toEqual(["zzp s2"]);
    expect(await shownBolt("-s:zzp prefer:promo")).toEqual(["zza s1"]);
  });

  it("default shows each card by a matching default printing, picked as the default pick", async () => {
    await loadPrintings(database, [
      bolt(1, "zza", "2021-01-01", borderless),
      bolt(2, "zzb", "2020-01-01", japanese),
      bolt(3, "zzc", "2099-01-01"),
    ]);
    // Without prefer:, English comes before default.
    expect(await shownBolt("year>2015")).toEqual(["zza s1"]);
    // With it, default comes first, then the default pick: released, then English.
    expect(await shownBolt("year>2015 prefer:default")).toEqual(["zzb s2"]);
    expect(await shownBolt("prefer:default")).toEqual(["m11 149"]);
    // None default: the default pick.
    expect(await shownBolt("s:zza prefer:default")).toEqual(["zza s1"]);
  });

  it("ub (universesbeyond) shows each card by a matching Universes Beyond printing, picked as the default pick", async () => {
    // As Scryfall shows Lightning Bolt by msc 806, not its newer borderless slc 83 (Nov
    // 2, 2026).
    await loadPrintings(database, [
      bolt(1, "zza", "2020-01-01", ub),
      bolt(2, "zzb", "2021-01-01", { ...ub, ...borderless }),
    ]);
    expect(await shownBolt("prefer:ub")).toEqual(["zza s1"]);
    expect(await shownBolt("prefer:universesbeyond")).toEqual(["zza s1"]);
    expect(await shownBolt("-s:zza prefer:ub")).toEqual(["zzb s2"]);
    // None Universes Beyond: the default pick.
    expect(await shownBolt("-is:ub prefer:ub")).toEqual(["m11 149"]);
  });

  it("notub (notuniversesbeyond) shows each card by a matching printing that isn't Universes Beyond", async () => {
    await loadPrintings(database, [bolt(1, "zza", "2020-01-01", ub)]);
    expect(await shownBolt("")).toEqual(["zza s1"]);
    expect(await shownBolt("prefer:notub")).toEqual(["m11 149"]);
    expect(await shownBolt("prefer:notuniversesbeyond")).toEqual(["m11 149"]);
    // None that isn't: the default pick, as Scryfall shows Aang, Air Nomad by tle 210.
    expect(await shownBolt("s:zza prefer:notub")).toEqual(["zza s1"]);
  });

  it("with a shop's copy, is still a printing a shop has", async () => {
    await loadShops(database.db, testShops);
    await loadPrintings(database, [bolt(1, "zza", "2020-01-01", { ...promo, ...ub })]);
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: printingId("Lightning Bolt", "lea") },
    ]);
    for (const value of ["promo", "default", "atypical", "ub", "notub"]) {
      expect(await shownBolt(`prefer:${value}`), value).toEqual(["lea 161"]);
    }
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
      bolt(1, "zza", "2021-01-01", borderless),
      bolt(2, "zzb", "2021-01-01"),
    ]);
    for (const prefer of ["newest", "oldest", "promo"]) {
      expect(await shownBolt(`year>2015 unique:prints prefer:${prefer}`), prefer).toEqual([
        "zzb s2",
        "zza s1",
      ]);
    }
  });
});
