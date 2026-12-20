import { describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import {
  cardNames,
  database,
  expectIgnored,
  expectNameSearch,
  find,
  names,
  searchData,
} from "./search-data";
import {
  editedLine,
  historySetLines,
  loadPrices,
  loadPrintings,
  loadStock,
  printingId,
  searchLine,
  searchLines,
  testShops,
} from "./search-fixtures";

// Picking a card's printing by its market price (#144; research note §2, "prefer:usd-low,
// usd-high and cheapest:usd"). prefer:usd-low and prefer:usd-high show each card by its
// cheapest or dearest matching printing, by the printing's one market price as `usd`
// reads it (nonfoil, else foil, else etched); a printing with no market price comes
// after every one with one, and equal ones go by the default pick. cheapest:usd is a
// test of the printing, as on Scryfall: true of the card's cheapest printing of all its
// printings, by its nonfoil market price, else its foil one (not etched).

// historySetLines for its memorabilia sets, ced and cei.
searchData({ sets: historySetLines, printings: searchLines, control: "Shock" });

const m11 = searchLine("Lightning Bolt", "m11");

// A made-up Lightning Bolt printing in set `set`, collector number s<n>, released on
// `released`: default and English, as m11's is.
const bolt = (n: number, set: string, released: string, changes: Record<string, unknown> = {}) =>
  editedLine(m11, n, { set, released_at: released, ...changes });
const boltId = (line: string) => (JSON.parse(line) as { id: string }).id;

// A bolt() printing's finishes, when they aren't m11's nonfoil and foil.
const FOIL_ONLY = { finishes: ["foil"], nonfoil: false, foil: true };
const ETCHED_ONLY = { finishes: ["etched"], nonfoil: false, foil: false };

const lea = printingId("Lightning Bolt", "lea");
const m11Id = printingId("Lightning Bolt", "m11");

// Lightning Bolt's printings as "set number". !"Lightning Bolt" also finds Emeritus of
// Conflict // Lightning Bolt, by its back face.
const shownBolt = async (text: string) =>
  (await find(`!"Lightning Bolt" ${text}`)).cards
    .filter((card) => card.name === "Lightning Bolt")
    .map((card) => `${card.printing.setCode} ${card.printing.collectorNumber}`);

type Finish = "nonfoil" | "foil" | "etched";
const price = (scryfallId: string, finish: Finish, amount: string) => ({
  scryfallId,
  finish,
  price: amount,
});

describe("prefer:usd-low and prefer:usd-high", () => {
  it("show each card by its cheapest or dearest matching printing", async () => {
    const zza = bolt(1, "zza", "2020-01-01");
    await loadPrintings(database, [zza]);
    await loadPrices(database, [
      price(lea, "nonfoil", "630.00"),
      price(m11Id, "nonfoil", "1.04"),
      price(boltId(zza), "nonfoil", "3.00"),
    ]);
    expect(await shownBolt("prefer:usd-low")).toEqual(["m11 149"]);
    expect(await shownBolt("prefer:usdlow")).toEqual(["m11 149"]);
    expect(await shownBolt("prefer:usd-high")).toEqual(["lea 161"]);
    expect(await shownBolt("prefer:usdhigh")).toEqual(["lea 161"]);
    // Among the matching printings only, as Scryfall shows `!"Lightning Bolt" usd>100
    // prefer:usd-low` by leb 162.
    expect(await shownBolt("-s:m11 prefer:usd-low")).toEqual(["zza s1"]);
    expect(await shownBolt("-s:lea prefer:usd-high")).toEqual(["zza s1"]);
  });

  it("read the nonfoil market price, else the foil, else the etched", async () => {
    const foilOnly = bolt(1, "zza", "2020-01-01", FOIL_ONLY);
    const etchedOnly = bolt(2, "zzb", "2021-01-01", ETCHED_ONLY);
    await loadPrintings(database, [foilOnly, etchedOnly]);
    await loadPrices(database, [
      price(lea, "nonfoil", "5.00"),
      price(m11Id, "nonfoil", "1.04"),
      price(m11Id, "foil", "40.00"),
      price(boltId(foilOnly), "foil", "7.00"),
      price(boltId(etchedOnly), "etched", "0.50"),
    ]);
    expect(await shownBolt("prefer:usd-high")).toEqual(["zza s1"]);
    expect(await shownBolt("prefer:usd-low")).toEqual(["zzb s2"]);
  });

  it("never pick a printing with no market price over one with a market price", async () => {
    await loadPrintings(database, [bolt(1, "zza", "2020-01-01")]);
    await loadPrices(database, [price(lea, "nonfoil", "630.00")]);
    expect(await shownBolt("prefer:usd-low")).toEqual(["lea 161"]);
    expect(await shownBolt("prefer:usd-high")).toEqual(["lea 161"]);
    // None priced: the default pick.
    expect(await shownBolt("-s:lea prefer:usd-low")).toEqual(["zza s1"]);
  });

  it("settle equal market prices by the default pick", async () => {
    const zza = bolt(1, "zza", "2020-01-01");
    await loadPrintings(database, [zza]);
    await loadPrices(database, [
      price(lea, "nonfoil", "1.04"),
      price(m11Id, "nonfoil", "1.04"),
      price(boltId(zza), "nonfoil", "1.04"),
    ]);
    expect(await shownBolt("prefer:usd-low")).toEqual(["zza s1"]);
    expect(await shownBolt("prefer:usd-high")).toEqual(["zza s1"]);
  });

  it("count as the last prefer:, as Scryfall's do", async () => {
    await loadPrices(database, [price(lea, "nonfoil", "630.00"), price(m11Id, "nonfoil", "1.04")]);
    expect(await shownBolt("prefer:oldest prefer:usd-low")).toEqual(["m11 149"]);
    expect(await shownBolt("prefer:usd-low prefer:oldest")).toEqual(["lea 161"]);
    expect(await shownBolt("prefer:newest prefer:usd-high")).toEqual(["lea 161"]);
  });

  it("with a shop's copy, are still a printing a shop has", async () => {
    await loadShops(database.db, testShops);
    await loadPrices(database, [price(lea, "nonfoil", "630.00"), price(m11Id, "nonfoil", "1.04")]);
    await loadStock(database, [{ shop: "test-downtown", scryfallId: lea }]);
    expect(await shownBolt("prefer:usd-low")).toEqual(["lea 161"]);
  });

  it("change which printing is shown, never which cards are found or the counts", async () => {
    await loadShops(database.db, testShops);
    await loadStock(database, [{ shop: "test-downtown", scryfallId: printingId("Shock") }]);
    await loadPrices(database, [price(lea, "nonfoil", "630.00"), price(m11Id, "nonfoil", "1.04")]);
    const cards = async (text: string) => {
      const result = await search(database.db, { text });
      if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
      const { total, leftOut } = result;
      return { names: result.cards.map((card) => card.name), total, leftOut };
    };
    for (const text of ["t:instant", "t:instant include:unstocked"]) {
      const without = await cards(text);
      for (const value of ["usd-low", "usd-high"]) {
        expect(await cards(`${text} prefer:${value}`), `${text} prefer:${value}`).toEqual(without);
      }
    }
  });
});

// cheapest:usd tests the printing, as Scryfall does, inside brackets or out: true of
// each card's cheapest printing of all its printings, whatever the rest of the search
// matches. So a card whose cheapest printing doesn't match, or with no market price
// at all, isn't found, and the one printing shown is that one.
describe("cheapest:usd", () => {
  const uniquePrints = async (text: string) =>
    (await find(`!"Lightning Bolt" ${text} unique:prints`)).cards
      .filter((card) => card.name === "Lightning Bolt")
      .map((card) => `${card.printing.setCode} ${card.printing.collectorNumber}`)
      .sort();

  it("finds each card's cheapest printing, whatever prefer: says", async () => {
    await loadPrices(database, [price(lea, "nonfoil", "630.00"), price(m11Id, "nonfoil", "1.04")]);
    expect(await shownBolt("cheapest:usd")).toEqual(["m11 149"]);
    expect(await shownBolt("cheapest=usd")).toEqual(["m11 149"]);
    expect(await shownBolt("cheapest:usd prefer:oldest")).toEqual(["m11 149"]);
    expect(await shownBolt("prefer:usd-high cheapest:usd")).toEqual(["m11 149"]);
    expect(await uniquePrints("cheapest:usd")).toEqual(["m11 149"]);
  });

  it("reads the nonfoil market price, else the foil, never the etched", async () => {
    const foilOnly = bolt(1, "zza", "2020-01-01", FOIL_ONLY);
    const etchedOnly = bolt(2, "zzb", "2021-01-01", ETCHED_ONLY);
    await loadPrintings(database, [foilOnly, etchedOnly]);
    await loadPrices(database, [
      price(m11Id, "nonfoil", "11.38"),
      price(m11Id, "foil", "0.25"),
      price(boltId(foilOnly), "foil", "6.30"),
      price(boltId(etchedOnly), "etched", "2.41"),
    ]);
    expect(await shownBolt("cheapest:usd")).toEqual(["zza s1"]);
  });

  it("finds nothing of a card whose cheapest printing the search doesn't match", async () => {
    await loadPrices(database, [price(lea, "nonfoil", "630.00"), price(m11Id, "nonfoil", "1.04")]);
    expect(await shownBolt("s:lea cheapest:usd")).toEqual([]);
    expect(await shownBolt("usd>100 cheapest:usd")).toEqual([]);
  });

  it("finds nothing of a card with no market price", async () => {
    await loadPrices(database, [price(lea, "nonfoil", "630.00")]);
    expect(await shownBolt("cheapest:usd")).toEqual(["lea 161"]);
    expect(await names("t:instant cheapest:usd")).toEqual(["Lightning Bolt"]);
  });

  it("finds every printing at the card's lowest market price", async () => {
    await loadPrices(database, [price(lea, "nonfoil", "1.04"), price(m11Id, "nonfoil", "1.04")]);
    expect(await uniquePrints("cheapest:usd")).toEqual(["lea 161", "m11 149"]);
    expect(await shownBolt("cheapest:usd")).toEqual(["m11 149"]);
  });

  it("never reads a printing in a memorabilia set for the card's lowest market price", async () => {
    const ced = bolt(1, "ced", "1993-12-10");
    const cei = bolt(2, "cei", "1993-12-10");
    await loadPrintings(database, [ced, cei]);
    await loadPrices(database, [
      price(lea, "nonfoil", "630.00"),
      price(m11Id, "nonfoil", "1.04"),
      price(boltId(ced), "nonfoil", "0.50"),
      price(boltId(cei), "nonfoil", "1.04"),
    ]);
    expect(await shownBolt("cheapest:usd")).toEqual(["m11 149"]);
    expect(await uniquePrints("cheapest:usd include:extras")).toEqual(["cei s2", "m11 149"]);
  });

  it("finds nothing of a card with a market price only in memorabilia sets", async () => {
    const ced = bolt(1, "ced", "1993-12-10");
    const cei = bolt(2, "cei", "1993-12-10");
    await loadPrintings(database, [ced, cei]);
    await loadPrices(database, [
      price(boltId(ced), "nonfoil", "1800.00"),
      price(boltId(cei), "nonfoil", "599.00"),
    ]);
    expect(await uniquePrints("usd>0 include:extras")).toEqual(["ced s1", "cei s2"]);
    expect(await uniquePrints("cheapest:usd")).toEqual([]);
    expect(await uniquePrints("cheapest:usd include:extras")).toEqual([]);
  });

  it("is searched inside brackets, and a minus sign finds the other printings", async () => {
    await loadPrices(database, [price(lea, "nonfoil", "630.00"), price(m11Id, "nonfoil", "1.04")]);
    expect(await uniquePrints("(cheapest:usd)")).toEqual(["m11 149"]);
    expect(await uniquePrints("-(cheapest:usd)")).toEqual(["lea 161"]);
    expect(await uniquePrints("-cheapest:usd")).toEqual(["lea 161"]);
  });

  it("of an in-stock card, needs a shop to have its cheapest printing", async () => {
    await loadShops(database.db, testShops);
    await loadPrices(database, [price(lea, "nonfoil", "630.00"), price(m11Id, "nonfoil", "1.04")]);
    await loadStock(database, [{ shop: "test-downtown", scryfallId: lea }]);
    const stocked = async (text: string) => {
      const result = await search(database.db, { text: `!"Lightning Bolt" ${text}` });
      if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
      return result.cards.map((card) => [card.printing.setCode, card.inStock]);
    };
    expect(await stocked("")).toEqual([["lea", true]]);
    expect(await stocked("cheapest:usd")).toEqual([]);
    expect(await stocked("cheapest:usd include:unstocked")).toEqual([["m11", false]]);
  });

  it("searches a name for another comparison and warns on an unknown currency", async () => {
    await expectNameSearch("cheapest>usd", "cheapestusd");
    await expectIgnored("cheapest:foo", 'unknown value "foo" for cheapest:');
    const result = await find("shock cheapest:eur");
    expect(cardNames(result)).toEqual(["Shock"]);
    expect(result.warnings).toEqual([expect.objectContaining({ kind: "no-data" })]);
  });
});
