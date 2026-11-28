import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { search, type SearchRequest } from "@/db/search/engine";
import { readSearch } from "@/lib/search/reader";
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
import { editedLine, loadPrintings, manaLines, searchLines, statsLines } from "./search-fixtures";

// Mana cost and devotion (#57), as Scryfall matches them (research note §1.2 and §7).
// Each expected list is worked out by hand from the fixture printings' Scryfall data.

let database: TestDatabase;
let writes: WatchedDatabase;

const load = async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadPrintings(database, [...searchLines, ...statsLines, ...manaLines]);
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

const BONECRUSHER = "Bonecrusher Giant // Stomp";
const EMERITUS = "Emeritus of Conflict // Lightning Bolt";
const INVASION = "Invasion of Zendikar // Awakened Skyclave";
const ULVENWALD = "Ulvenwald Captive // Ulvenwald Abomination";
const WESTVALE = "Westvale Abbey // Ormendahl, Profane Prince";

// Search's name order for these fixtures: spaces and punctuation don't count.
const byFoldedName = (a: string, b: string) => {
  const fold = (name: string) => name.toLowerCase().replace(/[^a-z]/g, "");
  return fold(a) < fold(b) ? -1 : 1;
};

describe("m: (mana cost)", () => {
  it("takes braced symbols, and : means at least those symbols", async () => {
    expect(await names("m:{R}{R}")).toEqual(["Shivan Dragon"]);
    expect(await names("m:{B}{B}")).toEqual(["Lim-Dûl the Necromancer", "Mindleech Mass"]);
    expect(await names("mana:{U}{B}")).toEqual(["Glint-Eye Nephilim", "Mindleech Mass"]);
    expect(await names("m:{R}")).toEqual([
      "Boltwing Marauder",
      BONECRUSHER,
      EMERITUS,
      "Firebolt",
      "Fire // Ice",
      "Glint-Eye Nephilim",
      "Lightning Bolt",
      "Shivan Dragon",
      "Shock",
      "Sprouting Thrinax",
    ]);
  });

  it("counts generic mana, so {3} is at least three", async () => {
    expect(await names("m:{3}")).toEqual([
      "Birthing Pod",
      "Boltwing Marauder",
      INVASION,
      "Lim-Dûl the Necromancer",
      "Mindleech Mass",
      "Shivan Dragon",
    ]);
    expect(await names('!"Shivan Dragon" m:{1}{R}')).toEqual(["Shivan Dragon"]);
  });

  // Colorless Ultimatum, a playtest card, costs {2}{C}{C}{C}{2}; Scryfall finds it with
  // m={4}{C}{C}{C}, not m={2}{C}{C}{C} (Oct 30, 2026).
  it("adds up every number in a cost", async () => {
    const shivan = manaLines.find((line) => line.includes('"name": "Shivan Dragon"'))!;
    const ultimatum = editedLine(shivan, 1, {
      name: "Colorless Ultimatum",
      oracle_id: syntheticId(200),
      mana_cost: "{2}{C}{C}{C}{2}",
      cmc: 7,
    });
    await loadPrintings(database, [ultimatum]);
    expect(await names('!"Colorless Ultimatum" m={4}{C}{C}{C}')).toEqual(["Colorless Ultimatum"]);
    expect(await names('!"Colorless Ultimatum" m>{3}{C}{C}{C}')).toEqual(["Colorless Ultimatum"]);
    expect(await names('!"Colorless Ultimatum" m={2}{C}{C}{C}')).toEqual([]);
  });

  // Scryfall reads generic mana of any size: m:, m:{…} and m= with 400 nines find
  // nothing, and m< with 400 nines the 1,465 cards m<=99 does (date<2026-11-01; Nov 23,
  // 2026).
  it("reads generic mana of any size", async () => {
    const nines = "9".repeat(400);
    expect(await names(`m:${nines}`)).toEqual([]);
    expect(await names(`m:{${nines}}`)).toEqual([]);
    expect(await names(`m=${nines}`)).toEqual([]);
    const upToNinetyNine = await names("m<=99");
    expect(upToNinetyNine).toContain("Wasteland");
    expect(await names(`m<${nines}`)).toEqual(upToNinetyNine);
  });

  it("takes the shorthand 2WW for unsplit symbols, in any case", async () => {
    const greenTwos = [
      INVASION,
      "Nissa, Vastwood Seer // Nissa, Sage Animist",
      "Tarmogoyf",
      ULVENWALD,
    ];
    expect(await names("m:{1}{G}")).toEqual(greenTwos);
    expect(await names("m:1G")).toEqual(greenTwos);
    expect(await names("m:1g")).toEqual(greenTwos);
    expect(await names("m:4RR")).toEqual(["Shivan Dragon"]);
    expect(await names("m:BRG")).toEqual(["Glint-Eye Nephilim", "Sprouting Thrinax"]);
    expect(await names("m:xgu")).toEqual(["Nissa, Steward of Elements"]);
  });

  it("takes braced split symbols, in either order, and only matches the same symbol", async () => {
    expect(await names("m:{2/G}")).toEqual(["Reaper King"]);
    expect(await names("m:{G/W}{G/W}")).toEqual(["Kitchen Finks"]);
    expect(await names("m:{w/g}")).toEqual(["Kitchen Finks"]);
    expect(await names('!"Kitchen Finks" m:{G}')).toEqual([]);
    expect(await names("m:{G/P}")).toEqual(["Birthing Pod"]);
    expect(await names("m:{R/U}{U/R}")).toEqual(["Crackleburr"]);
    expect(await names("m:{U/R}{U/R}{U/R}")).toEqual([]);
    expect(await names("m:{HW}")).toEqual(["Little Girl"]);
  });

  it("takes every comparison: greater is the same symbols and more, less a subset", async () => {
    expect(await names("m={R}")).toEqual([EMERITUS, "Firebolt", "Lightning Bolt", "Shock"]);
    expect(await names("m={1}{R}")).toEqual([BONECRUSHER, EMERITUS, "Fire // Ice"]);
    expect(await names("m>={1}{R}")).toEqual([
      "Boltwing Marauder",
      BONECRUSHER,
      EMERITUS,
      "Fire // Ice",
      "Shivan Dragon",
    ]);
    expect(await names("m>{R}")).toEqual([
      "Boltwing Marauder",
      BONECRUSHER,
      EMERITUS,
      "Fire // Ice",
      "Glint-Eye Nephilim",
      "Shivan Dragon",
      "Sprouting Thrinax",
    ]);
    const lessThanOneRed = [
      "Adarkar Wastes",
      "Aether Vial",
      EMERITUS,
      "Firebolt",
      "Lightning Bolt",
      "Ornithopter",
      "Shock",
      "Wasteland",
      WESTVALE,
    ];
    expect(await names("m<{1}{R}")).toEqual(lessThanOneRed);
    expect(await names("m<={1}{R}")).toEqual(
      [...lessThanOneRed, BONECRUSHER, "Fire // Ice"].sort(byFoldedName),
    );
    expect(await names("bolt m!={R}")).toEqual(["Boltwing Marauder", EMERITUS]);
  });

  // Scryfall, Oct 30, 2026: Wasteland is m<{0} and m!={0}, but not m>={0}; Ornithopter
  // is m={0}, but not m>{0}; Shock is m>{0}.
  it("counts no cost as less than {0}", async () => {
    expect(await names("m={0}")).toEqual(["Ornithopter"]);
    expect(await names("m<{0}")).toEqual(["Adarkar Wastes", "Wasteland", WESTVALE]);
    expect(await names("m<={0}")).toEqual(["Adarkar Wastes", "Ornithopter", "Wasteland", WESTVALE]);
    expect(await names("!Wasteland m>={0}")).toEqual([]);
    expect(await names("!Wasteland m!={0}")).toEqual(["Wasteland"]);
    expect(await names("!Ornithopter m>{0}")).toEqual([]);
    expect(await names("!Shock m>{0}")).toEqual(["Shock"]);
  });

  // Scryfall, Oct 30, 2026, for each of these.
  it("reads each face's cost, and a transform card's back has none of its own", async () => {
    expect(await names('!"Fire // Ice" m:{1}{R}')).toEqual(["Fire // Ice"]);
    expect(await names('!"Fire // Ice" m={1}{R}')).toEqual(["Fire // Ice"]);
    expect(await names('!"Fire // Ice" m:{R}{U}')).toEqual([]);
    expect(await names('!"Ulvenwald Captive" m={1}{G}')).toEqual([ULVENWALD]);
    expect(await names('!"Ulvenwald Captive" m<{R}')).toEqual([]);
    expect(await names('!"Westvale Abbey" m<{R}')).toEqual([WESTVALE]);
  });

  it("rejects a card with a negated mana word when any face matches", async () => {
    expect(await names('!"Fire // Ice" -m:{U}')).toEqual([]);
    expect(await names('!"Bonecrusher Giant" -m:{1}{R}')).toEqual([]);
    expect(await names('!"Ulvenwald Captive" -m:{G}')).toEqual([]);
    expect(await names('!"Fire // Ice" -m:{G}')).toEqual(["Fire // Ice"]);
  });

  // Scryfall ignores these too, naming the symbols it doesn't know.
  it("ignores a value it can't read, with a warning, and searches the rest", async () => {
    for (const [text, reason] of [
      ["m:2/G", "m: a split symbol needs braces, as in {2/G}"],
      ["m:R/P", "m: a split symbol needs braces, as in {2/G}"],
      ["m:{Q}", 'm: unknown card symbol "{Q}"'],
      ["m:{2/Q}", 'm: unknown card symbol "{2/Q}"'],
      ["m:hello", 'm: unknown card symbol "H"'],
      ["m:HW", 'm: unknown card symbol "H"'],
      ["m:{2", 'm: unknown card symbol "{2"'],
      ["mana:/R/", "m: takes no pattern"],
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

  it("reads every card symbol for mana in Scryfall's symbology", () => {
    const { data } = JSON.parse(readFileSync("test/fixtures/scryfall/symbology.json", "utf8")) as {
      data: { symbol: string; represents_mana: boolean }[];
    };
    const symbols = data.filter((symbol) => symbol.represents_mana).map(({ symbol }) => symbol);
    expect(symbols.length).toBeGreaterThan(70);
    for (const symbol of symbols) {
      const reading = readSearch(`m:${symbol}`);
      const kind = reading.ok && reading.root?.type === "term" && reading.root.treatment.kind;
      expect(kind, symbol).toBe("searched");
    }
  });
});

describe("devotion:", () => {
  it("takes one colour's symbols, and : means at least that much devotion", async () => {
    expect(await names("devotion:{G}{G}")).toEqual(["Kitchen Finks"]);
    expect(await names("devotion>={G}{G}")).toEqual(["Kitchen Finks"]);
    expect(await names("devotion:gg")).toEqual(["Kitchen Finks"]);
    expect(await names("devotion:{R}{R}")).toEqual(["Crackleburr", "Shivan Dragon"]);
  });

  it("takes every comparison", async () => {
    expect(await names("devotion={G}")).toEqual([
      "Birthing Pod",
      "Glint-Eye Nephilim",
      INVASION,
      "Nissa, Steward of Elements",
      "Nissa, Vastwood Seer // Nissa, Sage Animist",
      "Reaper King",
      "Sprouting Thrinax",
      "Tarmogoyf",
      ULVENWALD,
    ]);
    expect(await names("devotion>{R}")).toEqual(["Crackleburr", "Shivan Dragon"]);
    expect(await names("bolt devotion<{R}")).toEqual(["Firebolt", "Lightning Bolt"]);
    expect(await names("bolt devotion<={R}")).toEqual(await names("bolt"));
    expect(await names("bolt devotion!={R}")).toEqual(["Firebolt", "Lightning Bolt"]);
  });

  // Scryfall, Oct 30, 2026: Mindleech Mass ({5}{U}{B}{B}) is devotion={u/b}{u/b}{u/b},
  // and Crackleburr ({1}{U/R}{U/R}) is devotion:{u/b}{u/b}.
  it("counts every symbol with either colour of a hybrid symbol", async () => {
    expect(await names("devotion:{u/b}{u/b}{u/b}")).toEqual(["Mindleech Mass"]);
    const blueOrBlackTwice = [
      "Crackleburr",
      "Glint-Eye Nephilim",
      "Lim-Dûl the Necromancer",
      "Mindleech Mass",
      "Reaper King",
    ];
    expect(await names("devotion:{u/b}{u/b}")).toEqual(blueOrBlackTwice);
    expect(await names("devotion:{B/U}{B/U}")).toEqual(blueOrBlackTwice);
    expect(await names("devotion={u/b}{u/b}{u/b}")).toEqual(["Mindleech Mass"]);
  });

  // Scryfall, Oct 30, 2026, for each of these.
  it("counts split and Phyrexian symbols, on faces that are permanents only", async () => {
    expect(await names('!"Birthing Pod" devotion:{G}')).toEqual(["Birthing Pod"]);
    expect(await names('!"Reaper King" devotion:{W}')).toEqual(["Reaper King"]);
    expect(await names('!"Kitchen Finks" devotion:{W}{W}')).toEqual(["Kitchen Finks"]);
    expect(await names("!Shock devotion<{R}")).toEqual(["Shock"]);
    expect(await names('!"Bonecrusher Giant" devotion={R}')).toEqual([BONECRUSHER]);
    expect(await names('!"Bonecrusher Giant" devotion<{R}')).toEqual([]);
    expect(await names('!"Ulvenwald Captive" devotion<{G}')).toEqual([]);
    expect(await names("!Wasteland devotion<{R}")).toEqual(["Wasteland"]);
  });

  it("rejects a card with a negated devotion word when any face matches", async () => {
    expect(await names('!"Bonecrusher Giant" -devotion:{R}')).toEqual([]);
    expect(await names('!"Kitchen Finks" -devotion:{G}{G}{G}')).toEqual(["Kitchen Finks"]);
  });

  // Scryfall ignores these too: "Devotion can only match single color or hybrid mana."
  it("ignores a value that isn't one colour or hybrid symbol, with a warning", async () => {
    const notOneColour = "devotion: takes one colour or hybrid symbol, as in {G} or {U/B}";
    for (const [text, reason] of [
      ["devotion:{G}{U}", notOneColour],
      ["devotion:{G}{G/U}", notOneColour],
      ["devotion:{C}", notOneColour],
      ["devotion:{2/G}", notOneColour],
      ["devotion:{G/P}", notOneColour],
      ["devotion:2G", notOneColour],
      ["devotion:{Q}", 'devotion: unknown card symbol "{Q}"'],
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
});
