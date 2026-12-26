import { describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import { syntheticId } from "./scryfall-fixtures";
import { database, expectIgnored, expectSame, names, searchData } from "./search-data";
import {
  editedLine,
  loadPrintings,
  loadStock,
  printingId,
  searchLine,
  searchLines,
  testShops,
} from "./search-fixtures";

// Colour, colour identity and produced mana (#55). Expected matches come from
// the fixture printings' Scryfall data.

searchData({ printings: searchLines, control: "Shock", controlSearch: "!shock" });

const ULVENWALD = "Ulvenwald Captive // Ulvenwald Abomination";
const WESTVALE = "Westvale Abbey // Ormendahl, Profane Prince";

describe("c: (colour)", () => {
  it("ignores a number of colours other than one digit from 0 to 5, with a warning", async () => {
    const nines = "9".repeat(400);
    for (const [text, reason] of [
      ["c=6", 'c: unknown colour "6"'],
      ["c=05", 'c: unknown colour "0"'],
      ["c=52", 'c: unknown colour "2"'],
      ["id<10", 'id: unknown colour "0"'],
      [`c=${nines}`, 'c: unknown colour "9"'],
      [`id=${nines}`, 'id: unknown colour "9"'],
    ] as const) {
      await expectIgnored(text, reason);
    }
  });

  it.each([
    ["c:xyz", 'c: unknown colour "x"'],
    ["c:xwa", 'c: unknown colour "a"'],
    ["id:yx", 'id: unknown colour "x"'],
    ["color:rc", "c: a card can't be both coloured and colourless"],
    ["produces:colorless", 'produces: unknown mana colour "e"'],
  ] as const)(
    "ignores a value that isn't a colour, with a warning, and searches the rest (%s)",
    expectIgnored,
  );

  it.each([
    ["c:a^", 'c: unknown colour "a"'],
    ["c:a=", 'c: unknown colour "="'],
    ["id:z^", 'id: unknown colour "z"'],
  ] as const)(
    "names the unknown character lowest in upper case, by code point, in lower case (%s)",
    expectIgnored,
  );
});

describe("cards with two faces", () => {
  it("match a colour on either face", async () => {
    expect(await names('!"Ulvenwald Captive" c:c')).toEqual([ULVENWALD]);
    expect(await names('!"Ulvenwald Captive" c:g')).toEqual([ULVENWALD]);
    expect(await names('!"Westvale Abbey" c:b')).toEqual([WESTVALE]);
    expect(await names('!"Westvale Abbey" c=c')).toEqual([WESTVALE]);
  });

  it("are rejected by a negated colour word when any face matches", async () => {
    expect(await names('!"Ulvenwald Captive" -c:c')).toEqual([]);
    expect(await names('!"Ulvenwald Captive" -c:g')).toEqual([]);
    expect(await names('!"Westvale Abbey" -c:b')).toEqual([]);
    expect(await names('!"Westvale Abbey" -c:r')).toEqual([WESTVALE]);
  });
});

describe("stock", () => {
  it("comes only from printings that pass the search", async () => {
    // A made-up colourless printing of Lightning Bolt, so its printings differ in colour.
    const colourlessBolt = editedLine(searchLine("Lightning Bolt", "m11"), 1, { colors: [] });
    await loadPrintings(database, [colourlessBolt]);
    await loadShops(database.db, testShops);
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: printingId("Lightning Bolt", "lea") },
      { shop: "test-midtown", scryfallId: syntheticId(1) },
    ]);
    const shopsFor = async (text: string) => {
      const result = await search(database.db, { text });
      if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
      return result.cards.map((card) => [card.name, card.shops.map((shop) => shop.slug)]);
    };
    expect(await shopsFor('!"Lightning Bolt" c:r')).toEqual([
      ["Lightning Bolt", ["test-downtown"]],
    ]);
    expect(await shopsFor('!"Lightning Bolt" c:c')).toEqual([["Lightning Bolt", ["test-midtown"]]]);
    expect(await shopsFor('!"Lightning Bolt" -c:c')).toEqual([
      ["Lightning Bolt", ["test-downtown"]],
    ]);
  });
});

describe("produces:", () => {
  it("ignores a number of kinds of mana other than one digit from 0 to 6, with a warning", async () => {
    expect(await names("!shock produces<=6")).toEqual(["Shock"]);
    expect(await names("!shock produces>6")).toEqual([]);
    for (const [text, reason] of [
      ["produces=7", 'produces: unknown mana colour "7"'],
      ["produces>=7", 'produces: unknown mana colour "7"'],
      ["produces<7", 'produces: unknown mana colour "7"'],
      ["produces=05", 'produces: unknown mana colour "0"'],
      ["produces=10", 'produces: unknown mana colour "0"'],
      ["produces<=97", 'produces: unknown mana colour "7"'],
      [`produces=${"9".repeat(400)}`, 'produces: unknown mana colour "9"'],
    ] as const) {
      await expectIgnored(text, reason);
    }
  });

  it.each([
    ["produces:2w", 'produces: unknown mana colour "2"'],
    ["produces=1.5", 'produces: unknown mana colour "1"'],
  ] as const)("ignores a number with letters or decimals, with a warning (%s)", expectIgnored);
});

describe("a colour word's value", () => {
  it.each([
    ['c:"r g"', "c:rg"],
    ['c:"gol gari"', "c:golgari"],
    ['id:"b g"', "id:bg"],
    ['produces:"w u"', "produces:wu"],
    ['c:"b\u200br"', "c:br"],
  ] as const)("is read without spaces in quotes (%s)", expectSame);

  it("of spaces or marks alone is no colours", async () => {
    const bolts = await names("bolt");
    expect(await names('bolt c:" "')).toEqual(bolts);
    expect(await names('c=" "')).toEqual(await names("c=0"));
    expect(await names("bolt c:.")).toEqual(bolts);
    expect(await names("c=.")).toEqual(await names("c=0"));
    expect(await names("bolt -c:.")).toEqual([]);
  });

  it.each([
    ["c:/r#/", 'c: unknown colour "#"'],
    ["c:/x/", 'c: unknown colour "x"'],
    ["produces:/w#/", 'produces: unknown mana colour "#"'],
  ] as const)("with any other character is ignored, with a warning naming it (%s)", expectIgnored);
});
