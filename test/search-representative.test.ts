import { beforeEach, describe, expect, it } from "vitest";
import type { Area } from "@/db/geography";
import { search } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import { database, printings, searchData } from "./search-data";
import {
  editedLine,
  loadPrintings,
  loadStock,
  printingId,
  searchLine,
  searchLines,
  testShops,
  tulsaArea,
} from "./search-fixtures";

// Which printing stands for a card without stock or prefer: (#133; decision 69): from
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
});

// An in-stock card is shown by a printing a counted shop has a fitting copy of (#134;
// decision 69, step 2), then by the rules above; a card with none, by the rules above.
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
    expect(await stockedBolt("", tulsaArea)).toEqual([["lea 161", true]]);
    // In the area, the only foil copy is outside it: picked from the matching printings.
    expect(await stockedBolt("is:foil", tulsaArea)).toEqual([["m11 149", false]]);
  });
});
