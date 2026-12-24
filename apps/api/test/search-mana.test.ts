import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { readSearch } from "@/lib/search/reader";
import { syntheticId } from "./scryfall-fixtures";
import { database, expectIgnored, names, searchData } from "./search-data";
import {
  editedLine,
  loadPrintings,
  manaFaceLines,
  manaLines,
  manaSearches,
  searchLines,
  statsLines,
} from "./search-fixtures";

// Mana cost and devotion (#57). Expected matches come from the fixture faces and costs.

const fixtures = searchData({
  printings: [...searchLines, ...statsLines, ...manaLines],
  control: "Shock",
  controlSearch: "!shock",
});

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

  it("ignores a space or a line break in quotes, as any other unknown symbol", async () => {
    for (const space of [" ", "\n", "\r", "\u2028"]) {
      await expectIgnored(`m:"w${space}w"`, `m: unknown card symbol "${space}"`);
    }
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

  it("counts no cost as less than {0}", async () => {
    expect(await names("m={0}")).toEqual(["Ornithopter"]);
    expect(await names("m<{0}")).toEqual(["Adarkar Wastes", "Wasteland", WESTVALE]);
    expect(await names("m<={0}")).toEqual(["Adarkar Wastes", "Ornithopter", "Wasteland", WESTVALE]);
    expect(await names("!Wasteland m>={0}")).toEqual([]);
    expect(await names("!Wasteland m!={0}")).toEqual(["Wasteland"]);
    expect(await names("!Ornithopter m>{0}")).toEqual([]);
    expect(await names("!Shock m>{0}")).toEqual(["Shock"]);
  });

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
  it.each([
    ["m:2/G", "m: a split symbol needs braces, as in {2/G}"],
    ["m:R/P", "m: a split symbol needs braces, as in {2/G}"],
    ["m:{Q}", 'm: unknown card symbol "{Q}"'],
    ["m:{2/Q}", 'm: unknown card symbol "{2/Q}"'],
    ["m:hello", 'm: unknown card symbol "H"'],
    ["m:HW", 'm: unknown card symbol "H"'],
    ["m:{2", 'm: unknown card symbol "{2"'],
    ["mana:/R/", "m: takes no pattern"],
  ])("ignores %s, a value it can't read, with a warning, and searches the rest", expectIgnored);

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

describe("mana cost and devotion on cards with two faces", () => {
  fixtures.also(() => loadPrintings(database, manaFaceLines));

  async function check({ text, expected }: (typeof manaSearches.costs)[number]) {
    expect(await search(database.db, { text })).toMatchObject(expected);
  }

  // Scryfall put the same reversible cost both above and below {W} (#563).
  // Compare each nonempty face cost. Only Wasteland needs the empty cost here.
  // Ishgard has mana value zero, but Faith & Grief costs {3}{W}{W}.
  it.each(manaSearches.costs)("uses an empty cost only when no face has a cost for $text", check);

  // Either permanent face can be on the battlefield (#564). Plargg gives no white
  // devotion and Augusta gives one. Ishgard's Adventure is a sorcery.
  it.each(manaSearches.permanents)(
    "counts devotion on each permanent face separately for $text",
    check,
  );

  // Scryfall's hybrid counts could satisfy neither = nor != (#564). Count each
  // symbol once if either colour matches. Jinnie has three green or white symbols,
  // but her red and white are on two different symbols.
  it.each(manaSearches.hybrid)("counts each matching symbol once for $text", check);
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

  it("counts every symbol with either colour of a hybrid symbol", async () => {
    expect(await names("devotion:{u/b}{u/b}{u/b}")).toEqual(["Mindleech Mass"]);
    const blueOrBlackTwice = [
      ...["Crackleburr", "Glint-Eye Nephilim", "Lim-Dûl the Necromancer", "Mindleech Mass"],
      ...["Reaper King"],
    ];
    expect(await names("devotion:{u/b}{u/b}")).toEqual(blueOrBlackTwice);
    expect(await names("devotion:{B/U}{B/U}")).toEqual(blueOrBlackTwice);
    expect(await names("devotion={u/b}{u/b}{u/b}")).toEqual(["Mindleech Mass"]);
  });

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
  const notOneColour = "devotion: takes one colour or hybrid symbol, as in {G} or {U/B}";
  it.each([
    ["devotion:{G}{U}", notOneColour],
    ["devotion:{G}{G/U}", notOneColour],
    ["devotion:{C}", notOneColour],
    ["devotion:{2/G}", notOneColour],
    ["devotion:{G/P}", notOneColour],
    ["devotion:2G", notOneColour],
    ["devotion:{Q}", 'devotion: unknown card symbol "{Q}"'],
  ])("ignores %s, not one colour or hybrid symbol, with a warning", expectIgnored);
});
