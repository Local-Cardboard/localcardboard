import { describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import { syntheticId } from "./scryfall-fixtures";
import { database, expectIgnored, names, searchData } from "./search-data";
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
  it("takes one digit from 0 to 6 as a number of kinds of mana", async () => {
    expect(await names("!shock produces<=6")).toEqual(["Shock"]);
    expect(await names("!shock produces>6")).toEqual([]);
  });
});

describe("a colour word's value", () => {
  it("of spaces or marks alone is no colours", async () => {
    const bolts = await names("bolt");
    expect(await names('bolt c:" "')).toEqual(bolts);
    expect(await names('c=" "')).toEqual(await names("c=0"));
    expect(await names("bolt c:.")).toEqual(bolts);
    expect(await names("c=.")).toEqual(await names("c=0"));
    expect(await names("bolt -c:.")).toEqual([]);
  });
});
