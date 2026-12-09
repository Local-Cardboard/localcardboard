import { describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import { syntheticId } from "./scryfall-fixtures";
import { database, expectIgnored, expectSame, find, names, searchData } from "./search-data";
import {
  editedLine,
  loadPrintings,
  loadStock,
  printingId,
  searchLine,
  searchLines,
  testShops,
} from "./search-fixtures";

// Colour, colour identity and produced mana (#55), as Scryfall matches them
// (research note §1.1, §1.2 and §7). Each expected list is worked out by hand from
// the fixture printings' Scryfall data.

searchData({ printings: searchLines, control: "Shock", controlSearch: "!shock" });

const ULVENWALD = "Ulvenwald Captive // Ulvenwald Abomination";
const WESTVALE = "Westvale Abbey // Ormendahl, Profane Prince";
const INVASION = "Invasion of Zendikar // Awakened Skyclave";

// Colourless on at least one face.
const COLOURLESS = [
  "Adarkar Wastes",
  "Aether Vial",
  "Azorius Signet",
  ULVENWALD,
  "Wasteland",
  WESTVALE,
];

describe("c: (colour)", () => {
  it("takes colour letters, and : means at least those colours", async () => {
    const green = ["Abrupt Decay", "Glint-Eye Nephilim", INVASION, "Sprouting Thrinax", ULVENWALD];
    expect(await names("c:g")).toEqual(green);
    expect(await names("c:rg")).toEqual(["Glint-Eye Nephilim", "Sprouting Thrinax"]);
    expect(await names("color:GR")).toEqual(["Glint-Eye Nephilim", "Sprouting Thrinax"]);
    expect(await names("colors:rg")).toEqual(["Glint-Eye Nephilim", "Sprouting Thrinax"]);
  });

  it("takes colour: and colours: as c:", async () => {
    expect(await names("colour:rg")).toEqual(await names("c:rg"));
    expect(await names("colours:RG")).toEqual(await names("c:rg"));
    expect(await names("colour>=br")).toEqual(await names("c>=br"));
    expect(await names("colour=2")).toEqual(await names("c=2"));
    expect((await find("colour:rg")).warnings).toEqual([]);
  });

  it("takes colour names and the names of colour groups", async () => {
    const golgari = ["Abrupt Decay", "Glint-Eye Nephilim", "Sprouting Thrinax"];
    expect(await names("c:green")).toEqual(await names("c:g"));
    expect(await names("c:golgari")).toEqual(golgari);
    expect(await names("c:witherbloom")).toEqual(golgari);
    expect(await names("c:jund")).toEqual(["Glint-Eye Nephilim", "Sprouting Thrinax"]);
    expect(await names("c:izzet")).toEqual(["Fire // Ice", "Glint-Eye Nephilim"]);
    expect(await names("c:chaos")).toEqual(["Glint-Eye Nephilim"]);
    expect(await names("c:abzan")).toEqual([]);
  });

  it("takes every comparison", async () => {
    expect(await names("c=br")).toEqual(["Boltwing Marauder"]);
    expect(await names("c>=br")).toEqual([
      "Boltwing Marauder",
      "Glint-Eye Nephilim",
      "Sprouting Thrinax",
    ]);
    expect(await names("c>br")).toEqual(["Glint-Eye Nephilim", "Sprouting Thrinax"]);
    expect(await names("c<r")).toEqual(COLOURLESS);
    expect(await names("c<=r")).toEqual([
      "Adarkar Wastes",
      "Aether Vial",
      "Azorius Signet",
      "Emeritus of Conflict // Lightning Bolt",
      "Firebolt",
      "Lightning Bolt",
      "Shock",
      ULVENWALD,
      "Wasteland",
      WESTVALE,
    ]);
    expect(await names("bolt c!=r")).toEqual(["Boltwing Marauder"]);
  });

  it("takes c or colorless, and m or multicolor", async () => {
    const multicolour = [
      ...["Abrupt Decay", "Boltwing Marauder", "Fire // Ice", "Glint-Eye Nephilim"],
      ...["Sprouting Thrinax"],
    ];
    expect(await names("c:c")).toEqual(COLOURLESS);
    expect(await names("c:colorless")).toEqual(COLOURLESS);
    expect(await names("c=c")).toEqual(COLOURLESS);
    expect(await names("c:m")).toEqual(multicolour);
    expect(await names("c:multicolor")).toEqual(multicolour);
    expect(await names("c=m")).toEqual(multicolour);
  });

  it("takes Scryfall's other spellings of multicolour and colourless", async () => {
    for (const spelling of ["multicolour", "multi", "multicolored", "MultiColoured"]) {
      expect(await names(`c:${spelling}`), spelling).toEqual(await names("c:m"));
    }
    expect(await names("bolt c<multi")).toEqual(await names("bolt c<m"));
    expect(await names("c:colourless")).toEqual(COLOURLESS);
    expect(await names("id:multicolour")).toEqual(await names("id:m"));
    expect(await names("id:colourless")).toEqual(await names("id:c"));
    expect((await find("c:multicolour")).warnings).toEqual([]);
  });

  it("takes every comparison with m", async () => {
    const multicolour = await names("c:m");
    const bolts = ["Emeritus of Conflict // Lightning Bolt", "Firebolt", "Lightning Bolt"];
    expect(await names("c>m")).toEqual(multicolour);
    expect(await names("c>=m")).toEqual(multicolour);
    expect(await names("bolt c<m")).toEqual(bolts);
    expect(await names("bolt c!=m")).toEqual(bolts);
    expect(await names("bolt c<=m")).toEqual(["Boltwing Marauder", ...bolts]);
  });

  it("takes a number of colours", async () => {
    const two = ["Abrupt Decay", "Boltwing Marauder", "Fire // Ice"];
    expect(await names("c=2")).toEqual(two);
    expect(await names("c:2")).toEqual(two);
    expect(await names("c>=3")).toEqual(["Glint-Eye Nephilim", "Sprouting Thrinax"]);
    expect(await names("c=0")).toEqual(COLOURLESS);
  });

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
    ["c:^a", 'c: unknown colour "a"'],
    ["c:z^", 'c: unknown colour "z"'],
    ["c:a=", 'c: unknown colour "="'],
    ["c:^~", 'c: unknown colour "^"'],
    ["c:🔥ａ", 'c: unknown colour "ａ"'],
    ["c:ß^", 'c: unknown colour "s"'],
    ["c:ı^", 'c: unknown colour "i"'],
    ["c:µǧ", 'c: unknown colour "ǧ"'],
    ["id:z^", 'id: unknown colour "z"'],
    ["produces:z^", 'produces: unknown mana colour "z"'],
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

describe("id: (colour identity)", () => {
  it("means fits a deck of these colours: id:bg, id<=bg and id:golgari give the same cards", async () => {
    const golgariDeck = [
      "Abrupt Decay",
      "Aether Vial",
      "Agents of HYDRA",
      "Agent Venom",
      "A Good Day to Die",
      INVASION,
      "Lim-Dûl's Hex",
      "Lim-Dûl the Necromancer",
      ULVENWALD,
      "Wasteland",
      WESTVALE,
    ];
    expect(await names("id:bg")).toEqual(golgariDeck);
    expect(await names("id<=bg")).toEqual(golgariDeck);
    expect(await names("id:golgari")).toEqual(golgariDeck);
    expect(await names("identity:BG")).toEqual(golgariDeck);
  });

  it("takes ci: and commander: as id:", async () => {
    expect(await names("ci:bg")).toEqual(await names("id:bg"));
    expect(await names("commander:BG")).toEqual(await names("id:bg"));
    expect(await names("ci>bg")).toEqual(await names("id>bg"));
    expect(await names("commander=wu")).toEqual(await names("id=wu"));
    expect((await find("ci:bg")).warnings).toEqual([]);
  });

  it("takes the other comparisons, colourless, multicolour and numbers", async () => {
    const two = [
      ...["Abrupt Decay", "Adarkar Wastes", "Azorius Signet", "Boltwing Marauder", "Fire // Ice"],
    ];
    expect(await names("id=wu")).toEqual(["Adarkar Wastes", "Azorius Signet"]);
    expect(await names("id>bg")).toEqual(["Glint-Eye Nephilim", "Sprouting Thrinax"]);
    expect(await names("id:c")).toEqual(["Aether Vial", "Wasteland"]);
    expect(await names("id=2")).toEqual(two);
    expect(await names("id:2")).toEqual(two);
    expect(await names("id:m")).toEqual([...two, "Glint-Eye Nephilim", "Sprouting Thrinax"]);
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
  it("takes colour letters: = means exactly these, : at least these", async () => {
    expect(await names("produces=wu")).toEqual(["Azorius Signet"]);
    expect(await names("produces:wu")).toEqual(["Adarkar Wastes", "Azorius Signet", INVASION]);
    expect(await names("produces:c")).toEqual(["Adarkar Wastes", ULVENWALD, "Wasteland", WESTVALE]);
    expect(await names("produces=c")).toEqual(["Wasteland", WESTVALE]);
  });

  it("takes every comparison: > means more mana than these, < some of these and no other", async () => {
    expect(await names("produces>=wu")).toEqual(["Adarkar Wastes", "Azorius Signet", INVASION]);
    expect(await names("produces>wu")).toEqual(["Adarkar Wastes", INVASION]);
    expect(await names("produces<=wuc")).toEqual([
      "Adarkar Wastes",
      "Azorius Signet",
      "Wasteland",
      WESTVALE,
    ]);
    expect(await names("produces<wuc")).toEqual(["Azorius Signet", "Wasteland", WESTVALE]);
    expect(await names("produces:w produces!=wu")).toEqual(["Adarkar Wastes", INVASION]);
  });

  it("takes colour names and the names of colour groups, but not colourless", async () => {
    expect(await names("produces:white")).toEqual(await names("produces:w"));
    expect(await names("produces:Blue")).toEqual(await names("produces:u"));
    expect(await names("produces:azorius")).toEqual(await names("produces:wu"));
    expect(await names("produces=azorius")).toEqual(["Azorius Signet"]);
    expect(await names("produces>white")).toEqual(await names("produces>w"));
    expect(await names("produces:bant")).toEqual(await names("produces:wug"));
    expect((await find("produces:white")).warnings).toEqual([]);
    await expectIgnored("produces:colourless", 'produces: unknown mana colour "e"');
  });

  it("takes a number of kinds of mana, colourless among them", async () => {
    const twoKinds = ["Azorius Signet", ULVENWALD];
    expect(await names("produces=2")).toEqual(twoKinds);
    expect(await names("produces:2")).toEqual(twoKinds);
    expect(await names("produces>=2")).toEqual([
      "Adarkar Wastes",
      "Azorius Signet",
      INVASION,
      ULVENWALD,
    ]);
    expect(await names("produces=1")).toEqual(["Wasteland", WESTVALE]);
    expect(await names("produces=5")).toEqual([INVASION]);
    const bolts = [
      "Boltwing Marauder",
      "Emeritus of Conflict // Lightning Bolt",
      "Firebolt",
      "Lightning Bolt",
    ];
    expect(await names("bolt produces=0")).toEqual(bolts);
    expect(await names("bolt produces<1")).toEqual(bolts);
    expect(await names("bolt produces!=1")).toEqual(bolts);
  });

  it("takes m as two kinds of mana or more, and leaves out a card that makes none", async () => {
    const multicolour = ["Adarkar Wastes", "Azorius Signet", INVASION, ULVENWALD];
    for (const text of ["produces:m", "produces:multi", "produces:multicolour", "produces=m"]) {
      expect(await names(text), text).toEqual(multicolour);
    }
    expect(await names("produces>m")).toEqual(multicolour);
    expect(await names("produces>=m")).toEqual(multicolour);
    expect(await names("produces<m")).toEqual(["Wasteland", WESTVALE]);
    expect(await names("produces!=m")).toEqual(["Wasteland", WESTVALE]);
    expect(await names("produces<=m")).toEqual([
      "Adarkar Wastes",
      "Azorius Signet",
      INVASION,
      ULVENWALD,
      "Wasteland",
      WESTVALE,
    ]);
    expect(await names("bolt produces<=m")).toEqual([]);
  });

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

  it("finds a card that makes no mana with != only", async () => {
    const bolts = ["Emeritus of Conflict // Lightning Bolt", "Firebolt", "Lightning Bolt"];
    expect(await names("bolt produces!=wu")).toEqual(["Boltwing Marauder", ...bolts]);
    expect(await names("bolt produces<=wubrgc")).toEqual([]);
  });
});

describe("a colour word's value", () => {
  it.each([
    ["c:/g/", "c:g"],
    ["colour:/rg/", "c:rg"],
    ["C:/RG/", "c:rg"],
    ['c:"/g/"', "c:g"],
    ["c=/br/", "c=br"],
    ["c>=/br/", "c>=br"],
    ["c<=/r/", "c<=r"],
    ["-c:/g/", "-c:g"],
    ["c:/r|g/", "c:rg"],
    ["c:/[rg]/", "c:rg"],
    ["c:r/g", "c:rg"],
    ['c:r"g', "c:rg"],
    ["c:/g/r", "c:rg"],
    ["c:gol.gari", "c:golgari"],
    ["c:/2/", "c:2"],
    ["c=-2", "c=2"],
    ["c:/m/", "c:m"],
    ["c:/c/", "c:c"],
    ["id:/bg/", "id:bg"],
    ["ci:/bg/", "id:bg"],
    ["commander:/bg/", "id:bg"],
    ["id:w.", "id:w"],
    ["produces:/wu/", "produces:wu"],
    ["produces:w/u", "produces:wu"],
    ["produces=/c/", "produces=c"],
    ["produces>-1", "produces>1"],
    ["produces:/m/", "produces:m"],
    ["c:r‑‑g", "c:rg"],
    ["c:r-‑g", "c:rg"],
  ] as const)(
    "is read without a pattern's slashes and the other marks Scryfall drops (%s)",
    expectSame,
  );

  it.each([
    ['c:"r g"', "c:rg"],
    ["c:'r g'", "c:rg"],
    ["c:“r g”", "c:rg"],
    ["c:‘r g’", "c:rg"],
    ['c:"r   g"', "c:rg"],
    ['c:" rg "', "c:rg"],
    ['c:"r\tg"', "c:rg"],
    ['c:"r\ng"', "c:rg"],
    ['c:"r\u00a0g"', "c:rg"],
    ['c:"r\u3000g"', "c:rg"],
    ['C:"R G"', "c:rg"],
    ['colour:"r g"', "c:rg"],
    ['c="b r"', "c=br"],
    ['c>="r g"', "c>=rg"],
    ['c<="r g"', "c<=rg"],
    ['c!="r g"', "c!=rg"],
    ['-c:"r g"', "-c:rg"],
    ['c:"/r g/"', "c:rg"],
    ['c:"gol gari"', "c:golgari"],
    ['c:"multi color"', "c:m"],
    ['c:"color less"', "c:c"],
    ['c=" 2"', "c=2"],
    ['id:"b g"', "id:bg"],
    ['ci:"b g"', "id:bg"],
    ['-id:"b g"', "-id:bg"],
    ['produces:"w u"', "produces:wu"],
    ['PRODUCES:"W U"', "produces:wu"],
    ['produces="w u"', "produces=wu"],
    ['-produces:"w u"', "-produces:wu"],
    ['produces=" 2"', "produces=2"],
  ] as const)("is read without the spaces in quotes (%s)", expectSame);

  it("of spaces alone in quotes is no colours", async () => {
    const bolts = await names("bolt");
    expect(await names('bolt c:" "')).toEqual(bolts);
    expect(await names('c=" "')).toEqual(await names("c=0"));
    expect(await names('bolt -c:" "')).toEqual([]);
    expect(await names('bolt -produces:" "')).toEqual([]);
  });

  it.each([
    ['c:"b\u200br"', "c:br"],
    ['c="b\u200br"', "c=br"],
    ['c!="b\u200br"', "c!=br"],
    ['c<"b\u200br"', "c<br"],
    ['c>"b\u200br"', "c>br"],
    ['c<="b\u200br"', "c<=br"],
    ['c>="b\u200br"', "c>=br"],
    ['-c:"b\u200br"', "-c:br"],
    ['id:"b\u200br"', "id:br"],
    ['produces:"w\u200bu"', "produces:wu"],
    ['c="\u200b"', "c=0"],
  ])("reads %s as %s (LOC-187)", expectSame);

  it("of marks alone is no colours", async () => {
    const bolts = await names("bolt");
    for (const text of ["bolt c:.", "bolt c:/", "bolt c://", 'bolt c:"."', "bolt produces:."]) {
      expect(await names(text), text).toEqual(bolts);
      expect((await find(text)).warnings, text).toEqual([]);
    }
    expect(await names("c=.")).toEqual(await names("c=0"));
    expect(await names("c>.")).toEqual(await names("c>0"));
    expect(await names("id:.")).toEqual(await names("id:c"));
    expect(await names("bolt -c:.")).toEqual([]);
    expect(await names("bolt -produces:.")).toEqual([]);
  });

  it.each([
    ["c:/r#/", 'c: unknown colour "#"'],
    ["c:/r+/", 'c: unknown colour "+"'],
    ["c:/^r$/", 'c: unknown colour "^"'],
    ["c:/x/", 'c: unknown colour "x"'],
    ["c:.z", 'c: unknown colour "z"'],
    ["c:z.", 'c: unknown colour "z"'],
    ["id:z/", 'id: unknown colour "z"'],
    ["produces:/w#/", 'produces: unknown mana colour "#"'],
    ['c:"r x"', 'c: unknown colour "x"'],
    ['c:"r #g"', 'c: unknown colour "#"'],
    ['c:"1 2"', 'c: unknown colour "1"'],
    ['c:"b\u200bx"', 'c: unknown colour "x"'],
    ['c:"b\u0085r"', 'c: unknown colour "\u0085"'],
  ] as const)(
    "with any other character is ignored, with a warning naming it, not a mark it drops (%s)",
    expectIgnored,
  );
});
