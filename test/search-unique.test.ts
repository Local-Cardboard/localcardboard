import { describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import { database, expectIgnored, find, searchData } from "./search-data";
import {
  editedLine,
  loadPrintings,
  loadStock,
  printingId,
  searchLine,
  searchLines,
  testShops,
} from "./search-fixtures";

// unique:prints (#138; research note §2, "unique:prints"): every matching printing is a
// result of its own, with its own shops and in-stock flag, and the counts are in
// printings. unique:cards is the default. Lightning Bolt's two fixture printings are lea
// 161 (1993) and m11 149 (2010); the made-up ones below are other Lightning Bolt
// printings.

searchData({ printings: searchLines, control: "Shock" });

const m11 = searchLine("Lightning Bolt", "m11");
const lea = printingId("Lightning Bolt", "lea");
const m11Id = printingId("Lightning Bolt", "m11");

// A made-up Lightning Bolt printing in set `set`, collector number s<n>, released on
// `released`, with `changes` on top: default, English, as m11's is, unless they say not.
const bolt = (n: number, set: string, released: string, changes: Record<string, unknown> = {}) =>
  editedLine(m11, n, { set, released_at: released, ...changes });

const idOf = (line: string) => (JSON.parse(line) as { id: string }).id;

// Each Lightning Bolt result as "set number". !"Lightning Bolt" also finds Emeritus of
// Conflict // Lightning Bolt, by its back face.
async function boltResults(text: string) {
  const result = await search(database.db, { text: `!"Lightning Bolt" ${text}` });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  const bolts = result.cards.filter((card) => card.name === "Lightning Bolt");
  return bolts.map((card) => ({
    printing: `${card.printing.setCode} ${card.printing.collectorNumber}`,
    inStock: card.inStock,
    shops: card.shops.map((shop) => shop.slug),
  }));
}

const shownBolts = async (text: string) =>
  (await boltResults(`${text} include:unstocked`)).map((result) => result.printing);

describe("unique:prints", () => {
  it("shows every matching printing as a result of its own", async () => {
    expect(await shownBolts("")).toEqual(["m11 149"]);
    expect(await shownBolts("unique:prints")).toEqual(["m11 149", "lea 161"]);
    // ++ is Scryfall's old spelling, and printings another (Nov 2, 2026).
    expect(await shownBolts("++")).toEqual(["m11 149", "lea 161"]);
    expect(await shownBolts("unique:printings")).toEqual(["m11 149", "lea 161"]);
    expect(await shownBolts("unique:PRINTS")).toEqual(["m11 149", "lea 161"]);
    // Only the matching ones.
    expect(await shownBolts("unique:prints year<2000")).toEqual(["lea 161"]);
  });

  it("gives each printing its own shops and in-stock flag", async () => {
    await loadShops(database.db, testShops);
    await loadPrintings(database, [bolt(1, "zza", "2021-01-01")]);
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: lea },
      { shop: "test-midtown", scryfallId: m11Id },
      { shop: "test-oklahoma-city", scryfallId: m11Id },
    ]);
    expect(await boltResults("unique:prints include:unstocked")).toEqual([
      { printing: "m11 149", inStock: true, shops: ["test-midtown", "test-oklahoma-city"] },
      { printing: "lea 161", inStock: true, shops: ["test-downtown"] },
      { printing: "zza s1", inStock: false, shops: [] },
    ]);
    // Without include:unstocked, only the printings a shop has.
    expect((await boltResults("unique:prints")).map((result) => result.printing)).toEqual([
      "m11 149",
      "lea 161",
    ]);
  });

  it("with a copy word, lists for each printing the shops with a fitting copy of it", async () => {
    await loadShops(database.db, testShops);
    // A foil printing no shop has a foil copy of.
    await loadPrintings(database, [
      bolt(1, "zza", "2021-01-01", { finishes: ["nonfoil", "foil"] }),
    ]);
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: m11Id, finish: "foil" },
      { shop: "test-midtown", scryfallId: m11Id, finish: "nonfoil" },
      { shop: "test-midtown", scryfallId: idOf(bolt(1, "zza", "2021-01-01")), finish: "nonfoil" },
    ]);
    expect(await boltResults("is:foil unique:prints include:unstocked")).toEqual([
      { printing: "m11 149", inStock: true, shops: ["test-downtown"] },
      { printing: "zza s1", inStock: false, shops: [] },
    ]);
  });

  it("counts the results and those left out in printings", async () => {
    await loadShops(database.db, testShops);
    await loadPrintings(database, [bolt(1, "zza", "2021-01-01"), bolt(2, "zzb", "2022-01-01")]);
    await loadStock(database, [{ shop: "test-downtown", scryfallId: lea }]);
    const counts = async (text: string) => {
      const result = await search(database.db, { text: `!"Lightning Bolt" t:instant ${text}` });
      if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
      return { total: result.total, leftOut: result.leftOut, shown: result.cards.length };
    };
    // Lightning Bolt's 4 printings and Emeritus of Conflict's 1.
    expect(await counts("unique:prints")).toEqual({ total: 1, leftOut: 4, shown: 1 });
    expect(await counts("unique:prints include:unstocked")).toEqual({
      total: 5,
      leftOut: 0,
      shown: 5,
    });
    expect(await counts("")).toEqual({ total: 1, leftOut: 1, shown: 1 });
  });

  it("pages through printings", async () => {
    const page = async (n: number) => {
      const result = await search(database.db, {
        text: '!"Lightning Bolt" unique:prints include:unstocked',
        page: n,
        pageSize: 1,
      });
      if (!result.ok) throw new Error(`refused (${result.message})`);
      return result.cards.map((card) => `${card.name} ${card.printing.setCode}`);
    };
    expect([await page(1), await page(2), await page(3), await page(4)]).toEqual([
      ["Emeritus of Conflict // Lightning Bolt sos"],
      ["Lightning Bolt m11"],
      ["Lightning Bolt lea"],
      [],
    ]);
  });
});

// Printings of one card come in the default pick's order (decision 69), whatever prefer:
// says, as Scryfall lists them in its own pick's order with prefer: or without (Nov 2,
// 2026): an in-stock printing first, then released before previews, English first, then
// is:default, newest first, then by set code and collector number.
describe("the order of one card's printings", () => {
  const borderless = { border_color: "borderless" };
  const japanese = { lang: "ja" };

  it("is the default pick's order, with prefer: too", async () => {
    await loadPrintings(database, [
      bolt(1, "zza", "2021-01-01", borderless),
      bolt(2, "zzb", "2022-01-01", japanese),
      bolt(3, "zzc", "2099-01-01"),
      bolt(4, "zzd", "2010-07-16"),
    ]);
    const order = ["m11 149", "zzd s4", "lea 161", "zza s1", "zzb s2", "zzc s3"];
    expect(await shownBolts("unique:prints")).toEqual(order);
    expect(await shownBolts("unique:prints prefer:oldest")).toEqual(order);
    expect(await shownBolts("unique:prints prefer:newest")).toEqual(order);
  });

  it("puts the printings a shop has first", async () => {
    await loadShops(database.db, testShops);
    await loadStock(database, [{ shop: "test-downtown", scryfallId: lea }]);
    expect(await shownBolts("unique:prints")).toEqual(["lea 161", "m11 149"]);
  });
});

describe("unique:", () => {
  it("cards gives the same results as no unique: at all", async () => {
    await loadShops(database.db, testShops);
    await loadStock(database, [{ shop: "test-downtown", scryfallId: printingId("Shock") }]);
    const results = async (text: string) => {
      const result = await search(database.db, { text });
      if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
      const { cards, total, leftOut, warnings } = result;
      return { cards, total, leftOut, warnings };
    };
    for (const text of ["t:instant", "t:instant include:unstocked", "mv<3"]) {
      const without = await results(text);
      expect(without.total, text).toBeGreaterThan(0);
      expect(await results(`${text} unique:cards`), text).toEqual(without);
    }
  });

  it("counts the last unique:, and ignores the ones before it with a warning", async () => {
    // Scryfall counts the last one, with no warning (Nov 2, 2026), as with prefer:.
    const result = await find('!"Lightning Bolt" unique:cards unique:prints');
    expect(result.cards.filter((card) => card.name === "Lightning Bolt")).toHaveLength(2);
    expect(result.warnings).toEqual([
      { text: "unique:cards", kind: "replaced", reason: "a later unique: replaces it" },
    ]);
    expect(await shownBolts("unique:prints unique:cards")).toEqual(["m11 149"]);
    // An ignored one counts for nothing: the one before it stays.
    expect(await shownBolts("unique:prints unique:foo")).toEqual(["m11 149", "lea 161"]);
  });

  it("counts wherever it sits, with a minus sign too, as on Scryfall", async () => {
    expect(await shownBolts("-unique:prints")).toEqual(["m11 149", "lea 161"]);
    expect(await shownBolts("unique:prints or t:goblin")).toEqual(["m11 149", "lea 161"]);
  });

  it("ignores a value it doesn't know, and takes only a colon", async () => {
    // Scryfall: "Unknown unique mode “foo” was ignored", "Unknown keyword “unique”" for
    // unique=prints, and nothing, with no warning, for unique>prints (Nov 2, 2026).
    await expectIgnored("unique:foo", 'unknown value "foo" for unique:');
    await expectIgnored("unique=prints", 'unique: takes only ":"');
    await expectIgnored("unique>prints", 'unique: takes only ":"');
  });

  it("alone is refused, as include: alone is", async () => {
    // Scryfall: "All of your terms were ignored." (Nov 2, 2026).
    for (const text of ["unique:prints include:unstocked", "++", "unique:cards"]) {
      const result = await search(database.db, { text });
      expect(result, text).toMatchObject({ ok: false, refusal: "empty" });
    }
  });
});
