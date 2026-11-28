import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { search, type SearchRequest } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import {
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
  watchDatabaseWrites,
  type WatchedDatabase,
} from "./db";
import { placeAfter } from "./search-data";
import { syntheticId } from "./scryfall-fixtures";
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

let database: TestDatabase;
let writes: WatchedDatabase;

const load = async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadPrintings(database, searchLines);
};

beforeAll(async () => {
  database = await openTestDatabase();
  writes = await watchDatabaseWrites(database);
});

beforeEach(() => writes.loadUnlessHeld(load));

afterAll(async () => {
  await writes.stop();
  await database.close();
});

// These tests load no stock, so they search every card (decision 60).
async function find(text: string, options: Omit<SearchRequest, "text"> = {}) {
  const result = await search(database.db, { text: `${text} include:unstocked`, ...options });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result;
}

const names = async (text: string) => (await find(text)).cards.map((card) => card.name);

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
    // Scryfall: t:pest colour:b and colours:b give the 5 cards c:b does, and t:dragon
    // colour>=br 43 and colour=2 64, as c>=br and c=2 (Nov 23, 2026).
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
      "Abrupt Decay",
      "Boltwing Marauder",
      "Fire // Ice",
      "Glint-Eye Nephilim",
      "Sprouting Thrinax",
    ];
    expect(await names("c:c")).toEqual(COLOURLESS);
    expect(await names("c:colorless")).toEqual(COLOURLESS);
    expect(await names("c=c")).toEqual(COLOURLESS);
    expect(await names("c:m")).toEqual(multicolour);
    expect(await names("c:multicolor")).toEqual(multicolour);
    expect(await names("c=m")).toEqual(multicolour);
  });

  it("takes Scryfall's other spellings of multicolour and colourless", async () => {
    // Scryfall: t:pest c:multicolour, c:multi, c:multicolored and c:multicoloured give
    // the 4 cards c:m does, t:dragon c<multi the 304 c<m does, and c:colourless the 20
    // c:c does; c:multicolors and c:grey are ignored (Nov 23, 2026).
    for (const spelling of ["multicolour", "multi", "multicolored", "MultiColoured"]) {
      expect(await names(`c:${spelling}`), spelling).toEqual(await names("c:m"));
    }
    expect(await names("bolt c<multi")).toEqual(await names("bolt c<m"));
    expect(await names("c:colourless")).toEqual(COLOURLESS);
    expect(await names("id:multicolour")).toEqual(await names("id:m"));
    expect(await names("id:colourless")).toEqual(await names("id:c"));
    expect((await find("c:multicolour")).warnings).toEqual([]);
  });

  // Scryfall reads m as multicolour with every comparison: c>m and c>=m find the
  // multicolour cards, as c=m does; c<m and c!=m the others; c<=m every card (c>m and
  // c=m both found 4,691 cards, c<m and c!=m 29,391, and c<=m all 34,025; Oct 30, 2026).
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

  // Scryfall reads a number of colours as one digit from 0 to 5, and ignores any other
  // number with "Unknown color": c=6, c=05, id<10, and c= and id= with 400 nines each
  // find every card (32,887 with date<2026-11-01; Nov 23, 2026). The warning names the
  // lowest digit: “0” for c=05 and id<10, “2” for c=52.
  it("ignores a number of colours other than one digit from 0 to 5, with a warning", async () => {
    const nines = "9".repeat(400);
    for (const [text, reason] of [
      ["c=6", 'c: unknown colour "6"'],
      ["c=05", 'c: unknown colour "0"'],
      ["c=52", 'c: unknown colour "2"'],
      ["id<10", 'id: unknown colour "0"'],
      [`c=${nines}`, 'c: unknown colour "9"'],
      [`id=${nines}`, 'id: unknown colour "9"'],
    ]) {
      const result = await find(`!shock ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Shock"]);
      expect(
        result.warnings.map((warning) => warning.reason),
        text,
      ).toEqual([reason]);
    }
  });

  it("ignores a value that isn't a colour, with a warning, and searches the rest", async () => {
    for (const [text, reason] of [
      ["c:xyz", 'c: unknown colour "x"'],
      ["c:xwa", 'c: unknown colour "a"'],
      ["id:yx", 'id: unknown colour "x"'],
      ["color:rc", "c: a card can't be both coloured and colourless"],
      ["produces:colorless", 'produces: unknown mana colour "e"'],
    ] as const) {
      const result = await find(`!shock ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Shock"]);
      const span = placeAfter("!shock ", text);
      expect(result.warnings, text).toEqual([{ text, kind: "unknown", reason, span }]);
    }
  });

  // Scryfall's answers with t:pest (Nov 23, 2026).
  it("names the unknown character lowest in upper case, by code point, in lower case", async () => {
    for (const [text, reason] of [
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
    ]) {
      const result = await find(`!shock ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Shock"]);
      expect(
        result.warnings.map((warning) => warning.reason),
        text,
      ).toEqual([reason]);
    }
  });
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
    // Scryfall: t:pest ci:b and commander:b give the 1 card id:b does, t:dragon ci>=br
    // 46 and commander=br 13, as id>=br and id=br; cid: and cmd: are unknown (Nov 23,
    // 2026).
    expect(await names("ci:bg")).toEqual(await names("id:bg"));
    expect(await names("commander:BG")).toEqual(await names("id:bg"));
    expect(await names("ci>bg")).toEqual(await names("id>bg"));
    expect(await names("commander=wu")).toEqual(await names("id=wu"));
    expect((await find("ci:bg")).warnings).toEqual([]);
  });

  it("takes the other comparisons, colourless, multicolour and numbers", async () => {
    const two = [
      "Abrupt Decay",
      "Adarkar Wastes",
      "Azorius Signet",
      "Boltwing Marauder",
      "Fire // Ice",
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

  // As on Scryfall: produces<=wu found 219 cards, each making white or blue mana, and
  // produces!=wu every card but the 51 that make exactly those (Oct 30, 2026).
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
    // Scryfall: produces:white t:land date<2026-11-01 gives the 416 cards produces:w
    // does, produces:azorius the 223 produces:wu does, produces:bant the 168 produces:wug
    // does, and produces=white the 53 produces=w does; produces:colorless and
    // produces:colourless are ignored with "Unknown color “e”" (Nov 23, 2026).
    expect(await names("produces:white")).toEqual(await names("produces:w"));
    expect(await names("produces:Blue")).toEqual(await names("produces:u"));
    expect(await names("produces:azorius")).toEqual(await names("produces:wu"));
    expect(await names("produces=azorius")).toEqual(["Azorius Signet"]);
    expect(await names("produces>white")).toEqual(await names("produces>w"));
    expect(await names("produces:bant")).toEqual(await names("produces:wug"));
    expect((await find("produces:white")).warnings).toEqual([]);
    const result = await find("!shock produces:colourless");
    expect(result.warnings.map((warning) => warning.reason)).toEqual([
      'produces: unknown mana colour "e"',
    ]);
  });

  // Scryfall, Nov 23, 2026, t:land date<2026-11-01: produces=2 and produces:2 give 402
  // cards, produces>=2 and produces>1 657, produces=1 515, produces=0 and produces<1 52,
  // produces!=1 709; !Wastes produces=1, !"Coral Atoll" ({U} and {C}) produces=2 and
  // !"Shimmering Grotto" produces=6 find them. produces:m, multi and multicolour give
  // the 657, as do produces=m, >m and >=m; produces<m and !=m the 515 that make one kind;
  // produces<=m the 1,172 that make any. produces:2w and produces=1.5 are ignored.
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

  // Scryfall, t:land date<2026-11-01: produces=6, produces:6 and produces>=6 give 86
  // cards, produces>6 none, produces<=6 all 1,224; produces=7, :7, >=7, >7, <7, <=7,
  // !=7, -produces=7, 8, 9, 05, 00, 06, 10, 11, 66 and 400 nines are ignored with
  // "Unknown color", naming the lowest digit: “0” for 05 and 10, “7” for produces<=97
  // (Nov 23, 2026).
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
      const result = await find(`!shock ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Shock"]);
      expect(
        result.warnings.map((warning) => warning.reason),
        text,
      ).toEqual([reason]);
    }
  });

  // Scryfall's produces=1.5 names “1”, reading past the "." (Nov 23, 2026), as ours does.
  it("ignores a number with letters or decimals, with a warning", async () => {
    for (const [text, reason] of [
      ["produces:2w", 'produces: unknown mana colour "2"'],
      ["produces=1.5", 'produces: unknown mana colour "1"'],
    ] as const) {
      const result = await find(`!shock ${text}`);
      expect(
        result.warnings.map((warning) => warning.reason),
        text,
      ).toEqual([reason]);
    }
  });

  it("finds a card that makes no mana with != only", async () => {
    const bolts = ["Emeritus of Conflict // Lightning Bolt", "Firebolt", "Lightning Bolt"];
    expect(await names("bolt produces!=wu")).toEqual(["Boltwing Marauder", ...bolts]);
    expect(await names("bolt produces<=wubrgc")).toEqual([]);
  });
});

// Scryfall reads the value of c:, id: and produces: without ! " $ % & ' * , - . / : ; <
// > ? @ [ \ ] _ ` { | }, so a pattern's slashes go too: t:pest c:/b/, colour:/b/ and
// c:"/b/" give c:b's 5 cards, id:/b/ and ci:/b/ id:b's 1, t:dragon c:/b|r/, c:/[br]/,
// c:b/r, c:b"r and c:rak.dos c:br's 43, t:pest c=-1 c=1's 3, and t:land
// date<2026-11-01 produces:/w/ produces:w's 416 and produces>-1 produces>1's 657
// (Nov 23, 2026).
describe("a colour word's value", () => {
  it("is read without a pattern's slashes and the other marks Scryfall drops", async () => {
    for (const [text, same] of [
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
      // Scryfall: t:goblin date<2026-11-01 c:r‑‑g and c:r-‑g, with a non-breaking hyphen
      // (U+2011) beside a hyphen, give the 25 cards of c:r-g (Nov 27, 2026; LOC-27).
      ["c:r‑‑g", "c:rg"],
      ["c:r-‑g", "c:rg"],
    ] as const) {
      const result = await find(text);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(await names(same));
      expect(result.warnings, text).toEqual([]);
    }
  });

  // Scryfall: t:dragon c:"b r", c:'b r', c:“b r”, c:‘b r’, c:"b   r", c:" br ",
  // C:"B R", COLOR:"B R" and c:"rak dos" give c:br's 43, with a tab, a line break, a
  // no-break space or an ideographic space between too; c="b r", c>="b r", c<="b r",
  // c>"b r", c<"b r" and c!="b r" give c=br's 12, c>=br's 43, c<=br's 226, c>br's 31,
  // c<br's 214 and c!=br's 416, and -c:"b r" -c:br's 385; id:"b r" and ci:"b r" give
  // id:br's 222, id:"gru ul" id:gruul's 222 and -id:"b r" -id:br's 206; t:pest
  // c:"/b g/" gives c:bg's 4, c:"multi color" c:m's 4, c:"color less" c:c's 1 and
  // c=" 1" c=1's 3; t:land date<2026-11-01 produces:"w u" and PRODUCES:"W U" give
  // produces:wu's 223, produces="w u" produces=wu's 41, -produces:"w u" -produces:wu's
  // 1,001 and produces=" 2" produces=2's 402 (Nov 24, 2026).
  it("is read without the spaces in quotes", async () => {
    for (const [text, same] of [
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
    ] as const) {
      const result = await find(text);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(await names(same));
      expect(result.warnings, text).toEqual([]);
    }
  });

  // Scryfall: t:pest c:" " gives all 8 cards, c=" " c=0's 1, -c:" " none, and t:land
  // date<2026-11-01 -produces:" " none (Nov 24, 2026).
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
  ])("reads %s as %s (LOC-187)", async (text, same) => {
    const result = await find(text);
    expect(result.cards.map((card) => card.name)).toEqual(await names(same));
    expect(result.warnings).toEqual([]);
  });

  // Scryfall: t:pest c:. and c:/ give all 8 cards, c=. the colourless one, as c=0 does,
  // c>. the 7 others, and -c:. and -c:/ none; id:. gives 1; t:land
  // date<2026-11-01 produces:. gives all 1,224 and -produces:. none (Nov 23, 2026).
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

  // Scryfall: t:pest c:/b#/, c:/b+/ and c:/^b$/ are ignored with "Unknown color" naming
  // “#”, “+” and “^”, c:/x/, c:.z, c:z. and id:z/ naming the letter, and t:land
  // date<2026-11-01 produces:/w#/ naming “#” (Nov 23 and 24, 2026). t:dragon c:"b x"
  // names “x”, c:"b #r" “#”, and t:pest c:"1 2" “1”, never the space (Nov 24, 2026).
  it("with any other character is ignored, with a warning naming it, not a mark it drops", async () => {
    for (const [text, reason] of [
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
    ] as const) {
      const result = await find(`!shock ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Shock"]);
      expect(
        result.warnings.map((warning) => warning.reason),
        text,
      ).toEqual([reason]);
    }
  });
});
