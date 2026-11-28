import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { search, type SearchRequest } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import {
  layeredLoad,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
  watchDatabaseWrites,
  type WatchedDatabase,
} from "./db";
import { syntheticId } from "./scryfall-fixtures";
import {
  copyLines,
  editedLine,
  idIn,
  loadPrices,
  loadPrintings,
  loadStock,
  printingId,
  searchLine,
  searchLines,
  testShops,
} from "./search-fixtures";

// The price words (#109): `usd`, TCGplayer's market price as on Scryfall (decision
// 65), and our own `shopprice`, the shop's price for its copy (decision 68). Both are
// copy words, under the fitting copy rule (search-copies.test.ts): on a copy, `usd`
// tests the printing's market price in the copy's finish; for a card with no fitting
// copy, Scryfall's one price for the printing: nonfoil, else foil, else etched
// (measured Nov 1, 2026; Ronny, Nov 1: match Scryfall; research note §2, "Prices").

let database: TestDatabase;
let writes: WatchedDatabase;

const fixtures = layeredLoad(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, [...searchLines, ...copyLines]);
});

beforeAll(async () => {
  database = await openTestDatabase();
  writes = await watchDatabaseWrites(database);
});

beforeEach(() => writes.loadUnlessHeld(fixtures.current()));

afterAll(async () => {
  await writes.stop();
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

async function expectIgnored(text: string, reason: string) {
  const result = await find(`shock ${text} include:unstocked`);
  expect(result.cards.map((card) => card.name)).toEqual(["Shock"]);
  expect(result.warnings).toEqual([expect.objectContaining({ text, reason })]);
}

// Shock (m21 159) comes in nonfoil and foil, Wasteland (tmp 330) in nonfoil alone,
// Swords to Plowshares (sta 10) in all three finishes, Mox Opal (sld 1072) etched
// alone and Sylvan Tutor (j20 8) foil alone.
const shock = printingId("Shock");
const swords = idIn(copyLines, "Swords to Plowshares");
const moxOpal = idIn(copyLines, "Mox Opal");
const sylvanTutor = idIn(copyLines, "Sylvan Tutor");

describe("fixture market prices", () => {
  // They go in through the price import (#428), so a price it wouldn't store fails the
  // fixture instead of passing a search on a price production never has.
  it("are refused in a finish the printing doesn't come in", async () => {
    const wasteland = printingId("Wasteland");
    await expect(
      loadPrices(database, [
        { scryfallId: shock, finish: "nonfoil", price: "0.25" },
        { scryfallId: wasteland, finish: "foil", price: "9.00" },
      ]),
    ).rejects.toThrow(
      `price import refused (a printing not loaded, or a finish it doesn't come in): foil ${wasteland}`,
    );
    expect(await names("wasteland usd>0 include:unstocked")).toEqual([]);
  });
});

// usdfoil (#559): the printing's foil market price, as Scryfall's usdfoil reads it.
// Scryfall: !"Lightning Bolt" e:m10 cn:146 (foil $13.00, nonfoil $1.83) is usdfoil>5,
// not usdfoil<5; !"Paleoloth" e:con cn:88 (foil $3.48) usdfoil<8; the foil-only
// !"Sylvan Tutor" e:j20 cn:8 usdfoil>40; the etched-only !"Emrakul, the Aeons Torn"
// e:2x2 cn:413 not usdfoil>0; foilusd>100 902 cards, as usdfoil>100; usdfoil:abc,
// usdfoil=+1 and usdfoil:/1/ ignored, usdfoil>abc and usdfoil>=+0 nothing (Nov 23, 2026).
describe("usdfoil", () => {
  it("compares the printing's foil market price", async () => {
    await loadPrices(database, [
      { scryfallId: shock, finish: "nonfoil", price: "0.25" },
      { scryfallId: shock, finish: "foil", price: "3.00" },
      { scryfallId: sylvanTutor, finish: "foil", price: "49.76" },
      { scryfallId: moxOpal, finish: "etched", price: "20.00" },
    ]);
    expect(await names("shock usdfoil>1 include:unstocked")).toEqual(["Shock"]);
    expect(await names("shock usdfoil<1 include:unstocked")).toEqual([]);
    expect(await names("sylvan usdfoil>40 include:unstocked")).toEqual(["Sylvan Tutor"]);
    expect(await names("mox usdfoil>0 include:unstocked")).toEqual([]);
    expect(await names("shock foilusd=3 include:unstocked")).toEqual(["Shock"]);
    // A minus sign means "not", so a printing with no foil price meets -usdfoil<5.
    expect(await names("mox -usdfoil<5 include:unstocked")).toEqual(["Mox Opal"]);
  });

  it("tests the printing, so every copy of it fits, whatever its finish", async () => {
    await loadPrices(database, [
      { scryfallId: shock, finish: "nonfoil", price: "0.25" },
      { scryfallId: shock, finish: "foil", price: "3.00" },
    ]);
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, finish: "nonfoil" },
      { shop: "test-midtown", scryfallId: shock, finish: "foil" },
    ]);
    expect(await shown("shock usdfoil>1")).toEqual([
      ["Shock", true, ["test-downtown", "test-midtown"]],
    ]);
    expect(await shown("shock usdfoil>1 is:foil")).toEqual([["Shock", true, ["test-midtown"]]]);
  });

  it("ignores a value that isn't a number, a plus sign or a pattern, with a warning", async () => {
    await expectIgnored("usdfoil:abc", 'usdfoil: "abc" isn\'t a number or a stat');
    await expectIgnored("usdfoil=+1", 'usdfoil: "+1" has a plus sign');
    await expectIgnored("usdfoil:/1/", "usdfoil: takes no pattern");
  });
});

describe("usd on a copy", () => {
  it("uses the printing's market price in the copy's finish", async () => {
    await loadPrices(database, [
      { scryfallId: shock, finish: "nonfoil", price: "0.25" },
      { scryfallId: shock, finish: "foil", price: "3.00" },
    ]);
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, finish: "nonfoil" },
      { shop: "test-midtown", scryfallId: shock, finish: "foil" },
    ]);
    expect(await shown("shock usd>1")).toEqual([["Shock", true, ["test-midtown"]]]);
    expect(await shown("shock usd<1")).toEqual([["Shock", true, ["test-downtown"]]]);
  });

  it("isn't met by a copy whose finish has no market price", async () => {
    await loadPrices(database, [{ scryfallId: swords, finish: "nonfoil", price: "2.00" }]);
    await loadStock(database, [{ shop: "test-downtown", scryfallId: swords, finish: "etched" }]);
    expect(await find("swords usd>0")).toMatchObject({ total: 0, leftOut: 1 });
    // A minus sign means "not", so the etched copy meets -usd>0.
    expect(await shown("swords -usd>0")).toEqual([
      ["Swords to Plowshares", true, ["test-downtown"]],
    ]);
  });

  it("never splits a search across two copies: is:foil usd<5 needs a foil under $5", async () => {
    await loadPrices(database, [
      { scryfallId: shock, finish: "nonfoil", price: "0.25" },
      { scryfallId: shock, finish: "foil", price: "40.00" },
    ]);
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, finish: "nonfoil" },
      { shop: "test-downtown", scryfallId: shock, finish: "foil" },
    ]);
    expect(await find("shock is:foil usd<5")).toMatchObject({ total: 0, leftOut: 1 });
    expect(await shown("shock is:foil usd>5")).toEqual([["Shock", true, ["test-downtown"]]]);
  });
});

describe("shopprice", () => {
  it("compares the copy's shop price; a copy with no shop price never meets it", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, shopPrice: "0.50" },
      { shop: "test-midtown", scryfallId: shock, shopPrice: "2.00" },
      { shop: "test-oklahoma-city", scryfallId: shock, shopPrice: null },
    ]);
    expect(await shown("shock shopprice<1")).toEqual([["Shock", true, ["test-downtown"]]]);
    expect(await shown("shock shopprice>=1")).toEqual([["Shock", true, ["test-midtown"]]]);
    // Ronny, Nov 1, 2026: -shopprice<1 keeps the copy with no shop price.
    expect(await shown("shock -shopprice<1")).toEqual([
      ["Shock", true, ["test-midtown", "test-oklahoma-city"]],
    ]);
  });

  it("fits the same copy as the rest of the search", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, finish: "nonfoil", shopPrice: "0.50" },
      { shop: "test-downtown", scryfallId: shock, finish: "foil", shopPrice: "9.00" },
    ]);
    expect(await find("shock is:foil shopprice<1")).toMatchObject({ total: 0 });
    expect(await shown("shock is:foil shopprice>5")).toEqual([["Shock", true, ["test-downtown"]]]);
  });
});

describe("a card with no fitting copy", () => {
  it("is tested on the nonfoil market price, else the foil, else the etched", async () => {
    // Scryfall (Nov 1, 2026): Lightning Bolt m10 146, $1.93 nonfoil and $13.00 foil,
    // isn't found by usd>5.
    await loadPrices(database, [
      { scryfallId: shock, finish: "nonfoil", price: "1.93" },
      { scryfallId: shock, finish: "foil", price: "13.00" },
      { scryfallId: swords, finish: "foil", price: "6.00" },
      { scryfallId: swords, finish: "etched", price: "1.00" },
      { scryfallId: moxOpal, finish: "etched", price: "30.00" },
      { scryfallId: sylvanTutor, finish: "foil", price: "49.71" },
    ]);
    expect(await names("shock usd>5 include:unstocked")).toEqual([]);
    expect(await names("shock usd<5 include:unstocked")).toEqual(["Shock"]);
    // No nonfoil price, so the foil one (Scryfall: Claim the Firstborn sld 2837).
    expect(await names("swords usd>5 include:unstocked")).toEqual(["Swords to Plowshares"]);
    expect(await names("swords usd<5 include:unstocked")).toEqual([]);
    // Etched alone; foil alone (Scryfall: Sylvan Tutor j20 8 is found by usd>40).
    expect(await names("mox usd>20 include:unstocked")).toEqual(["Mox Opal"]);
    expect(await names("tutor usd>40 include:unstocked")).toEqual(["Sylvan Tutor"]);
    expect(await names("tutor usd>0 include:unstocked")).toEqual(["Sylvan Tutor"]);
  });

  it("with no market price at all, never meets usd, so a minus sign finds it", async () => {
    expect(await names("wasteland usd>=0 include:unstocked")).toEqual([]);
    expect(await names("wasteland -usd>=0 include:unstocked")).toEqual(["Wasteland"]);
  });

  it("never meets shopprice, with a minus sign or without", async () => {
    expect(await find("shock shopprice<100 include:unstocked")).toMatchObject({ total: 0 });
    expect(await find("shock -shopprice<100 include:unstocked")).toMatchObject({ total: 0 });
    // Nor left out for want of a shop.
    expect(await find("shock -shopprice<100")).toMatchObject({ total: 0, leftOut: 0 });
    // Another part of an or still finds it.
    expect(await names("shock (-shopprice<100 or t:instant) include:unstocked")).toEqual(["Shock"]);
  });

  it("includes a card whose copies all miss, when its printing's price fits", async () => {
    await loadPrices(database, [
      { scryfallId: shock, finish: "nonfoil", price: "0.25" },
      { scryfallId: shock, finish: "foil", price: "40.00" },
    ]);
    await loadStock(database, [{ shop: "test-downtown", scryfallId: shock, finish: "foil" }]);
    expect(await shown("shock usd<1 include:unstocked")).toEqual([["Shock", false, []]]);
  });
});

describe("as number words", () => {
  fixtures.also(async () => {
    await loadPrices(database, [{ scryfallId: shock, finish: "nonfoil", price: "1.93" }]);
    await loadStock(database, [{ shop: "test-downtown", scryfallId: shock, shopPrice: "1.93" }]);
  });

  it("take every comparison and a decimal", async () => {
    // Scryfall (Nov 1, 2026), Lightning Bolt m10 146 at $1.93: usd=1.93, usd:1.93,
    // usd>=1.93, usd<=1.93, usd>1.9 and usd<1.95 find it; usd!=1.93 doesn't.
    for (const word of ["usd", "shopprice"]) {
      for (const found of ["=1.93", ":1.93", ">=1.93", "<=1.93", ">1.9", "<1.95", ">.5", "<2."]) {
        expect(await names(`shock ${word}${found}`), `${word}${found}`).toEqual(["Shock"]);
      }
      for (const missed of ["!=1.93", ">1.93", "<1.93", "=2"]) {
        expect(await names(`shock ${word}${missed}`), `${word}${missed}`).toEqual([]);
      }
    }
  });

  it("split where the number ends", async () => {
    // usd<5z reads as usd<5 z: Shock has an s and no z.
    expect(await names("shock usd<5s")).toEqual(["Shock"]);
    expect(await names("shock usd<5z")).toEqual([]);
    expect(await names("shock shopprice<5s")).toEqual(["Shock"]);
    expect(await names("shock shopprice<5z")).toEqual([]);
  });

  it("ignore a value that isn't a number, with a warning", async () => {
    await expectIgnored("usd:abc", 'usd: "abc" isn\'t a number or a stat');
    await expectIgnored("shopprice=abc", 'shopprice: "abc" isn\'t a number or a stat');
  });

  it("read a value that isn't a number with another comparison as a name word", async () => {
    // Scryfall: t:creature date<2026-11-01 usd>abc and usd>to find nothing, as no name
    // holds usdabc or usdto (Nov 27, 2026; LOC-69); !"Callous Deceiver" usd>"." finds it
    // (Nov 26, 2026).
    for (const [text, expected] of [
      ["shock usd>abc", []],
      ["shock shopprice>abc", []],
      ["shock usdfoil<abc", []],
      ["shock -usd>abc", ["Shock"]],
    ] as const) {
      const result = await find(`${text} include:unstocked`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(expected);
      expect(result.warnings, text).toEqual([]);
    }
    // t:creature date<2026-11-01 usd>ec finds Callous Deceiver alone, and -usd>ec every
    // other card (Nov 27, 2026).
    const deceiver = editedLine(searchLine("Shock"), 1, {
      name: "Callous Deceiver",
      oracle_id: syntheticId(300),
    });
    await loadPrintings(database, [deceiver]);
    await loadStock(database, [{ shop: "test-downtown", scryfallId: syntheticId(1) }]);
    expect(await shown("usd>ec")).toEqual([["Callous Deceiver", true, ["test-downtown"]]]);
    expect(await shown("usd<ec include:unstocked")).toEqual([
      ["Callous Deceiver", true, ["test-downtown"]],
    ]);
    expect(await shown("usd>=ec include:unstocked")).toEqual([]);
    expect(await names("!shock -usd>ec include:unstocked")).toEqual(["Shock"]);
    expect(await names('!"Callous Deceiver" -usd>ec include:unstocked')).toEqual([]);
  });

  it("ignore a plus sign with : or =, and find nothing with it otherwise", async () => {
    // Scryfall (Nov 1, 2026): usd=+1 is ignored ("Unknown keyword “usd”"), and
    // usd>=+0 finds nothing, with no warning.
    await expectIgnored("usd=+1", 'usd: "+1" has a plus sign');
    await expectIgnored("shopprice:+1", 'shopprice: "+1" has a plus sign');
    for (const text of ["shock usd>=+0", "shock shopprice>=+0"]) {
      const result = await find(text);
      expect(result.cards, text).toEqual([]);
      expect(result.warnings, text).toEqual([]);
    }
  });

  it("ignore a value in quotes with : or =, and read the term as a name word otherwise", async () => {
    // Scryfall: t:pest usd="1" is ignored ("Unknown keyword “usd”"), and usd>"1",
    // usd>'1' and usd>“1” find nothing, with no warning, as do usd<"1" and usd!="1" (Nov
    // 24, 2026); t:creature date<2026-11-01 usd>"." and usd<"." give the 22 cards of the
    // name word usd, Callous Deceiver among them (Nov 26, 2026; research note §2,
    // "Numbers in quotes").
    await expectIgnored('usd="1.93"', 'usd: "1.93" is in quotes');
    await expectIgnored("shopprice:'1.93'", 'shopprice: "1.93" is in quotes');
    for (const text of ['shock usd>"1"', "shock usd>'1'", "shock shopprice>“1”"]) {
      const result = await find(text);
      expect(result.cards, text).toEqual([]);
      expect(result.warnings, text).toEqual([]);
    }
    const deceiver = editedLine(searchLine("Shock"), 1, {
      name: "Callous Deceiver",
      oracle_id: syntheticId(300),
    });
    await loadPrintings(database, [deceiver]);
    await loadStock(database, [{ shop: "test-downtown", scryfallId: syntheticId(1) }]);
    expect(await shown('usd>"."')).toEqual([["Callous Deceiver", true, ["test-downtown"]]]);
    expect(await shown("usd<'.' include:unstocked")).toEqual([
      ["Callous Deceiver", true, ["test-downtown"]],
    ]);
    expect(await shown('usd>="." include:unstocked')).toEqual([]);
  });
});

// Scryfall compares a price with a stat or the mana value, each face's (Nov 24, 2026):
// t:creature date<2026-11-01 usd>tou gives 4,354 cards, usd<tou 16,406, usd=tou 31,
// usd>mv 3,745 and usdfoil>tou 5,504; !"Westvale Abbey" (a land, back 9/7) is found by
// usd<pow, not by usd<pt.
describe("against a stat", () => {
  // Agent Venom is 2/3 with mana value 3, Boltwing Marauder 5/4 with 5, and Westvale
  // Abbey's back 9/7, with mana value 0. Agents of HYDRA (1/1) has no price.
  const venom = printingId("Agent Venom");
  const boltwing = printingId("Boltwing Marauder");
  const westvale = printingId("Westvale Abbey // Ormendahl, Profane Prince");
  const WESTVALE = "Westvale Abbey // Ormendahl, Profane Prince";

  fixtures.also(async () => {
    await loadPrices(database, [
      { scryfallId: venom, finish: "nonfoil", price: "2.50" },
      { scryfallId: venom, finish: "foil", price: "4.00" },
      { scryfallId: boltwing, finish: "nonfoil", price: "5.00" },
      { scryfallId: westvale, finish: "nonfoil", price: "1.00" },
    ]);
  });

  it("compares a printing's price with each face's stat", async () => {
    const creatures = "t:creature include:unstocked";
    expect(await names(`${creatures} usd>tou`)).toEqual(["Boltwing Marauder"]);
    expect(await names(`${creatures} usd<toughness`)).toEqual(["Agent Venom", WESTVALE]);
    expect(await names(`${creatures} usd>=MV`)).toEqual(["Boltwing Marauder", WESTVALE]);
    expect(await names(`${creatures} usd=pow`)).toEqual(["Boltwing Marauder"]);
    expect(await names(`${creatures} usd!=pow`)).toEqual(["Agent Venom", WESTVALE]);
    expect(await names('!"Westvale Abbey" usd<pow include:unstocked')).toEqual([WESTVALE]);
    expect(await names('!"Westvale Abbey" usd<pt include:unstocked')).toEqual([]);
    // A minus sign means "not", so a printing with no price meets -usd>tou.
    expect(await names(`agent ${creatures} -usd>tou`)).toEqual(["Agents of HYDRA", "Agent Venom"]);
  });

  it("compares the foil price with each face's stat", async () => {
    expect(await names("t:creature usdfoil>tou include:unstocked")).toEqual(["Agent Venom"]);
    expect(await names("t:creature usdfoil<tou include:unstocked")).toEqual([]);
  });

  it("compares a copy's price with its printing's stat", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: venom, finish: "nonfoil", shopPrice: "2.00" },
      { shop: "test-midtown", scryfallId: venom, finish: "foil", shopPrice: "6.00" },
    ]);
    expect(await shown("agent venom usd>tou")).toEqual([["Agent Venom", true, ["test-midtown"]]]);
    expect(await shown("agent venom usd<tou")).toEqual([["Agent Venom", true, ["test-downtown"]]]);
    expect(await shown("agent venom shopprice>tou")).toEqual([
      ["Agent Venom", true, ["test-midtown"]],
    ]);
    expect(await shown("agent venom shopprice<=pow")).toEqual([
      ["Agent Venom", true, ["test-downtown"]],
    ]);
  });
});

describe("negation and or", () => {
  it("work pair by pair", async () => {
    await loadPrices(database, [
      { scryfallId: shock, finish: "nonfoil", price: "0.25" },
      { scryfallId: shock, finish: "foil", price: "3.00" },
    ]);
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, finish: "nonfoil", shopPrice: "0.30" },
      { shop: "test-midtown", scryfallId: shock, finish: "foil", shopPrice: "4.00" },
      { shop: "test-oklahoma-city", scryfallId: shock, finish: "foil", shopPrice: "9.00" },
    ]);
    // -usd>1 is the nonfoil copy; -(usd>1 shopprice<5) every copy but midtown's.
    expect(await shown("shock -usd>1")).toEqual([["Shock", true, ["test-downtown"]]]);
    expect(await shown("shock -(usd>1 shopprice<5)")).toEqual([
      ["Shock", true, ["test-downtown", "test-oklahoma-city"]],
    ]);
    expect(await shown("shock (usd<1 or shopprice>5)")).toEqual([
      ["Shock", true, ["test-downtown", "test-oklahoma-city"]],
    ]);
  });
});
