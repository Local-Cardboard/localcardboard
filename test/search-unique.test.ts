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

// unique:art (#139; research note §2, "unique:art"): one result per artwork, keyed by the
// printing's illustration IDs, every face's (illustration_ids, #116), shown by the
// default pick (decision 69) among that artwork's matching printings, and counted in
// artworks. Lightning Bolt's lea 161 and m11 149 have different art.
describe("unique:art", () => {
  const m11Art = (JSON.parse(m11) as { illustration_id: string }).illustration_id;
  const newArt = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  // zza shares m11's art; zzb has art of its own.
  const zza = bolt(1, "zza", "2021-01-01");
  const zzb = bolt(2, "zzb", "2022-01-01", { illustration_id: newArt(1) });
  // Each result as "name set number".
  const artResults = async (text: string) =>
    (await find(text)).cards.map(
      (card) => `${card.name} ${card.printing.setCode} ${card.printing.collectorNumber}`,
    );

  it("shows each artwork once, by the default pick among its matching printings", async () => {
    await loadPrintings(database, [zza, zzb]);
    expect(await shownBolts("unique:prints")).toEqual(["zzb s2", "zza s1", "m11 149", "lea 161"]);
    expect(await shownBolts("unique:art")).toEqual(["zzb s2", "zza s1", "lea 161"]);
    // @@ is Scryfall's old spelling, and arts another (Nov 2, 2026).
    for (const text of ["@@", "unique:arts", "unique:ART", "-unique:art"]) {
      expect(await shownBolts(text), text).toEqual(["zzb s2", "zza s1", "lea 161"]);
    }
    // Among the matching printings only: m11 stands for its art when zza doesn't match.
    expect(await shownBolts("unique:art year<2015")).toEqual(["m11 149", "lea 161"]);
  });

  it("ignores unique:artwork, as Scryfall does", async () => {
    await expectIgnored("unique:artwork", 'unknown value "artwork" for unique:');
  });

  it("lists for an artwork the shops with a fitting copy of any of its printings", async () => {
    await loadShops(database.db, testShops);
    await loadPrintings(database, [zza, zzb]);
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: m11Id },
      { shop: "test-midtown", scryfallId: idOf(zza) },
      { shop: "test-oklahoma-city", scryfallId: lea },
    ]);
    expect(await boltResults("unique:art include:unstocked")).toEqual([
      { printing: "zza s1", inStock: true, shops: ["test-downtown", "test-midtown"] },
      { printing: "lea 161", inStock: true, shops: ["test-oklahoma-city"] },
      { printing: "zzb s2", inStock: false, shops: [] },
    ]);
    // A shop's printing stands for its art before a newer one no shop has.
    await loadPrintings(database, [bolt(3, "zzc", "2023-01-01")]);
    expect((await boltResults("unique:art")).map((result) => result.printing)).toEqual([
      "zza s1",
      "lea 161",
    ]);
  });

  it("counts the results and those left out in artworks", async () => {
    await loadShops(database.db, testShops);
    await loadPrintings(database, [zza, zzb]);
    await loadStock(database, [{ shop: "test-downtown", scryfallId: lea }]);
    const counts = async (text: string) => {
      const result = await search(database.db, { text: `!"Lightning Bolt" t:instant ${text}` });
      if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
      return { total: result.total, leftOut: result.leftOut };
    };
    // Lightning Bolt's 3 artworks and Emeritus of Conflict's 1.
    expect(await counts("unique:art")).toEqual({ total: 1, leftOut: 3 });
    expect(await counts("unique:art include:unstocked")).toEqual({ total: 4, leftOut: 0 });
  });

  // As Scryfall: !"Legion's Landing" gives 2 artworks of 4 printings, its pxtc printing
  // having a back of its own; !"Huatli, Poet of Unity" 4, its art-series card apart from
  // lci 189, whose front it shares (Nov 2, 2026).
  it("tells a two-faced printing's artworks apart by every face", async () => {
    const invasion = searchLine("Invasion of Zendikar // Awakened Skyclave");
    type Face = Record<string, unknown>;
    const faces = (JSON.parse(invasion) as { card_faces: Face[] }).card_faces;
    const withBack = (n: number, set: string, back: string) =>
      editedLine(invasion, n, {
        set,
        released_at: "2024-01-01",
        card_faces: [faces[0], { ...faces[1], illustration_id: back }],
      });
    await loadPrintings(database, [
      withBack(1, "zza", faces[1]!.illustration_id as string),
      withBack(2, "zzb", newArt(1)),
    ]);
    const result = await find('!"Invasion of Zendikar" unique:art');
    expect(result.cards.map((card) => card.printing.setCode)).toEqual(["zza", "zzb"]);
  });

  // As Scryfall: Unstable's double-faced Spirit token (tust 3), its one picture on both
  // faces, is apart from the Spirit token with that picture (tsoi 3; Nov 2, 2026).
  it("tells a two-faced printing with one picture on both faces from a one-faced one", async () => {
    const invasion = searchLine("Invasion of Zendikar // Awakened Skyclave");
    type Face = Record<string, unknown>;
    const faces = (JSON.parse(invasion) as { card_faces: Face[] }).card_faces;
    await loadPrintings(database, [
      editedLine(invasion, 3, {
        set: "zzc",
        card_faces: faces.map((face) => ({ ...face, illustration_id: m11Art })),
      }),
    ]);
    expect(await artResults('(!"Lightning Bolt" or !"Invasion of Zendikar") unique:art')).toEqual([
      "Emeritus of Conflict // Lightning Bolt sos 113",
      "Invasion of Zendikar // Awakened Skyclave mom 194",
      "Invasion of Zendikar // Awakened Skyclave zzc s3",
      "Lightning Bolt m11 149",
      "Lightning Bolt lea 161",
    ]);
  });

  // As Scryfall: Woodland Liege and the Beasts front card share one artwork (Nov 2, 2026).
  it("is one result for an artwork two cards share", async () => {
    const shock = searchLine("Shock");
    // An older Shock printing with m11's art: m11, the newer, stands for that art.
    await loadPrintings(database, [
      editedLine(shock, 3, { released_at: "2009-01-01", illustration_id: m11Art }),
    ]);
    expect(await artResults('(!"Lightning Bolt" or !Shock) unique:art')).toEqual([
      "Emeritus of Conflict // Lightning Bolt sos 113",
      "Lightning Bolt m11 149",
      "Lightning Bolt lea 161",
      "Shock m21 159",
    ]);
  });

  // As Scryfall: not:illustration unique:art gives 1 of 764 printings, and
  // (!Whiteout or !Punchcard) unique:art 4, Whiteout's mb2 77 among Punchcard's (Nov 2,
  // 2026).
  it("is one result for every printing with no art, whatever its card", async () => {
    const shock = searchLine("Shock");
    await loadPrintings(database, [
      bolt(1, "zza", "2021-01-01", { illustration_id: undefined }),
      editedLine(shock, 3, { released_at: "2020-01-01", illustration_id: undefined }),
    ]);
    expect(await artResults('(!"Lightning Bolt" or !Shock) unique:art')).toEqual([
      "Emeritus of Conflict // Lightning Bolt sos 113",
      "Lightning Bolt zza s1",
      "Lightning Bolt m11 149",
      "Lightning Bolt lea 161",
      "Shock m21 159",
    ]);
  });

  // Scryfall's unique:art shows extras, as include:extras does: t:pest unique:art gives
  // 15 artworks, the Pest tokens and Bin Chicken among them, and t:pest unique:art
  // unique:prints 23 printings, where t:pest unique:prints gives 14 (Nov 2, 2026).
  it("shows extras, as include:extras does", async () => {
    const artSeries = bolt(4, "zzd", "2021-01-01", {
      layout: "art_series",
      illustration_id: newArt(2),
    });
    await loadPrintings(database, [artSeries]);
    expect(await shownBolts("unique:prints")).toEqual(["m11 149", "lea 161"]);
    expect(await shownBolts("unique:art")).toEqual(["zzd s4", "m11 149", "lea 161"]);
    // A unique:art a later unique: replaces still shows extras, as on Scryfall.
    expect(await shownBolts("unique:art unique:prints")).toEqual(["zzd s4", "m11 149", "lea 161"]);
  });
});
