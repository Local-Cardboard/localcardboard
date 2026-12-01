import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { search, type SearchRequest } from "@/db/search/engine";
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
import { placeAfter } from "./search-data";
import {
  editedLine,
  layoutLines,
  loadPrintings,
  lookLines,
  searchLines,
  statsLines,
} from "./search-fixtures";

// Mana value and stats (#56), as Scryfall matches them (research note §1.2, §1.4 and
// §7). Each expected list is worked out by hand from the fixture printings' Scryfall
// data.

let database: TestDatabase;
let writes: WatchedDatabase;

const fixtures = layeredLoad(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadPrintings(database, [...searchLines, ...statsLines]);
});

beforeAll(async () => {
  database = await openTestDatabase();
  writes = await watchDatabaseWrites(database);
});

beforeEach(() => writes.loadUnlessHeld(fixtures.current()));

afterAll(async () => {
  await database.close();
});

// These tests load no stock, so they search every card (decision 60).
async function find(text: string, options: Omit<SearchRequest, "text"> = {}) {
  const result = await search(database.db, { text: `${text} include:unstocked`, ...options });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result;
}

const names = async (text: string) => (await find(text)).cards.map((card) => card.name);

const WESTVALE = "Westvale Abbey // Ormendahl, Profane Prince";

describe("mv (mana value)", () => {
  it("takes every comparison", async () => {
    expect(await names("mv=0")).toEqual(["Adarkar Wastes", "Wasteland", WESTVALE]);
    expect(await names("mv:3")).toEqual([
      "Agent Venom",
      "Nissa, Vastwood Seer // Nissa, Sage Animist",
      "Sprouting Thrinax",
    ]);
    expect(await names("mv>=5")).toEqual(["Boltwing Marauder", "Lim-Dûl the Necromancer"]);
    expect(await names("manavalue>4")).toEqual(["Boltwing Marauder", "Lim-Dûl the Necromancer"]);
    expect(await names("cmc<1")).toEqual(["Adarkar Wastes", "Little Girl", "Wasteland", WESTVALE]);
    expect(await names("mv<=0.5")).toEqual(await names("cmc<1"));
    expect(await names("bolt mv!=1")).toEqual([
      "Boltwing Marauder",
      "Emeritus of Conflict // Lightning Bolt",
    ]);
  });

  it("takes halves", async () => {
    expect(await names("mv=0.5")).toEqual(["Little Girl"]);
    expect(await names("mv=.5")).toEqual(["Little Girl"]);
  });

  it("takes even and odd, and a half is neither", async () => {
    expect(await names("bolt mv:odd")).toEqual(["Boltwing Marauder", "Firebolt", "Lightning Bolt"]);
    expect(await names("bolt mv=even")).toEqual(["Emeritus of Conflict // Lightning Bolt"]);
    expect(await names("bolt mv!=even")).toEqual(await names("bolt mv:odd"));
    expect(await names('!"Little Girl" mv:even')).toEqual([]);
    expect(await names('!"Little Girl" mv:odd')).toEqual([]);
  });

  it("uses a split card's whole mana value, not its halves'", async () => {
    expect(await names('!"Fire // Ice" mv=2')).toEqual([]);
    expect(await names('!"Fire // Ice" mv=4')).toEqual(["Fire // Ice"]);
  });

  it("ignores a value it can't take, with a warning, and searches the rest", async () => {
    for (const [text, reason] of [
      ["mv=two", 'mv: "two" isn\'t a number, even or odd'],
      ["mv=abc", 'mv: "abc" isn\'t a number, even or odd'],
      ["mv:/1/", "mv: takes no pattern"],
      ["-mv=1k", 'mv: "1k" isn\'t a number, even or odd'],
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

  it("reads letters after the number as a name word", async () => {
    // Scryfall: !"Signal Pest" mv=1e and pow=0e find it, mv=1q and pow=0q don't, and
    // -mv=2e is ignored with "The value must be a number" (Oct 30, 2026).
    expect(await names("!shock mv=1k")).toEqual(["Shock"]);
    expect(await names("!shock cmc=1q")).toEqual([]);
    expect(await names("!tarmogoyf pow=0g tou=1y")).toEqual(["Tarmogoyf"]);
    expect(await names("!tarmogoyf pow=0q")).toEqual([]);
  });
});

const ULVENWALD = "Ulvenwald Captive // Ulvenwald Abomination";
const INVASION = "Invasion of Zendikar // Awakened Skyclave";
const NISSA_SEER = "Nissa, Vastwood Seer // Nissa, Sage Animist";

describe("pow, tou and pt (power, toughness and their total)", () => {
  it("take every comparison", async () => {
    expect(await names("pow>=5")).toEqual(["Boltwing Marauder", WESTVALE]);
    expect(await names("power>4")).toEqual(["Boltwing Marauder", WESTVALE]);
    expect(await names("tou>=6")).toEqual([ULVENWALD, WESTVALE]);
    expect(await names("toughness=4")).toEqual([
      "Boltwing Marauder",
      INVASION,
      "Lim-Dûl the Necromancer",
    ]);
    expect(await names("pt>=9")).toEqual(["Boltwing Marauder"]);
    expect(await names("powtou:9")).toEqual(["Boltwing Marauder"]);
    expect(await names("pow<1")).toEqual(["Little Girl", "Tarmogoyf"]);
    expect(await names("pow<=1 tou!=1")).toEqual(["Little Girl", ULVENWALD]);
  });

  it("compare with each other, any face's with any face's", async () => {
    // Ulvenwald Captive is 1/2 with a 4/6 back: the back's 4 beats the front's 2.
    expect(await names("pow>tou")).toEqual(["Boltwing Marauder", ULVENWALD, WESTVALE]);
    expect(await names("pow<toughness")).toEqual(["Agent Venom", "Tarmogoyf", ULVENWALD]);
    expect(await names("tou<pow")).toEqual(await names("pow>tou"));
    expect(await names("pow=tou")).toEqual([
      "Agents of HYDRA",
      "Emeritus of Conflict // Lightning Bolt",
      "Glint-Eye Nephilim",
      INVASION,
      "Lim-Dûl the Necromancer",
      "Little Girl",
      NISSA_SEER,
      "Sprouting Thrinax",
    ]);
    // Nissa, Vastwood Seer is a 2/2 with a back of loyalty 3.
    expect(await names("loy>pow")).toEqual([NISSA_SEER]);
    expect(await names("pow<loy")).toEqual([NISSA_SEER]);
  });
});

// Scryfall, Nov 2, 2026: !"Akki Lavarunner" (1/1, flipped 2/2) is found by pow>tou and
// pow<tou, !"Nightmare Moon" (6/6, back 4/4) by pow>tou; pt=2 finds Akki Lavarunner and
// pt=3 and pt=4 don't; Ulvenwald Captive's pt=3 finds it and pt=10 doesn't (research
// note §2, "One stat against another").
describe("cards with two faces, one stat against another", () => {
  const AKKI = "Akki Lavarunner // Tok-Tok, Volcano Born";
  const NIGHTMARE_MOON = "Nightmare Moon // Princess Luna";

  fixtures.also(async () => {
    await loadPrintings(database, [
      ...layoutLines.filter((line) => line.includes(`"name": "${AKKI}"`)),
      ...lookLines.filter((line) => line.includes(`"name": "${NIGHTMARE_MOON}"`)),
    ]);
  });

  it("match when one face's stat beats another face's", async () => {
    expect(await names('!"Akki Lavarunner" pow>tou')).toEqual([AKKI]);
    expect(await names('!"Akki Lavarunner" pow<tou')).toEqual([AKKI]);
    expect(await names('!"Nightmare Moon" pow>tou')).toEqual([NIGHTMARE_MOON]);
    expect(await names('!"Nightmare Moon" -pow>tou')).toEqual([]);
  });

  it("still compare a number with each face alone", async () => {
    expect(await names('!"Akki Lavarunner" pow=2')).toEqual([AKKI]);
    expect(await names('!"Akki Lavarunner" pow=3')).toEqual([]);
  });

  it("read pt as the front face's total, not added across faces", async () => {
    expect(await names('!"Akki Lavarunner" pt=2')).toEqual([AKKI]);
    expect(await names('!"Akki Lavarunner" pt=3')).toEqual([]);
    expect(await names('!"Akki Lavarunner" pt=4')).toEqual([]);
    expect(await names('!"Ulvenwald Captive" pt=3')).toEqual([ULVENWALD]);
    expect(await names('!"Ulvenwald Captive" pt=10')).toEqual([]);
    expect(await names('!"Westvale Abbey" pt>=0')).toEqual([]);
    expect(await names('!"Invasion of Zendikar" pt>=0')).toEqual([]);
  });

  it("compare pt with any face's other stat", async () => {
    // The front's total, 3, against the back's power, 4; Nissa's 4 against its back's
    // loyalty, 3.
    expect(await names('!"Ulvenwald Captive" pt<pow')).toEqual([ULVENWALD]);
    expect(await names('!"Nissa, Vastwood Seer" pt>loy')).toEqual([NISSA_SEER]);
    expect(await names('!"Akki Lavarunner" tou>pt')).toEqual([]);
    // No front total: Westvale Abbey's 9/7 back gives it none.
    expect(await names('!"Westvale Abbey" pt>pow')).toEqual([]);
    // Ulvenwald Captive's total is 3, its toughnesses 2 and 6.
    expect(await names('!"Ulvenwald Captive" pt=tou')).toEqual([]);
  });

  it("ignore a stat compared with itself, with a warning", async () => {
    // Scryfall: "Invalid expression “pow>pow” was ignored. The sides of your
    // comparison must be different." (Nov 2, 2026), for pow>power and pt<powtou too.
    for (const [text, word] of [
      ["pow>pow", "pow"],
      ["pow!=power", "pow"],
      ["pt<powtou", "pt"],
      ["-toughness=tou", "tou"],
    ] as const) {
      const result = await find(`!"Akki Lavarunner" ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual([AKKI]);
      expect(result.warnings, text).toEqual([
        {
          text,
          kind: "unknown",
          reason: `${word}: the two sides compare the same stat`,
          span: placeAfter('!"Akki Lavarunner" ', text),
        },
      ]);
    }
  });
});

// Scryfall, Nov 23, 2026: t:pest pow>mv finds 1 card and mv>pow 5; t:dragon pow>mv,
// mv<pow, cmc<pow, manavalue<power and pow>cmc each 28, pow=mv, mv=pow and mv:pow 117,
// tou>mv and mv<tou 36, pt>mv 394, and t:planeswalker loy>mv 64; !"Delver of Secrets"
// (mana value 1, 1/1 with a 3/2 back) is found by pow>mv, mv<pow and mv=pow but not
// mv>pow; mv>mv and mv>cmc are ignored with "The sides of your comparison must be
// different."
describe("a stat against mana value", () => {
  it("compares the mana value with every face's stat", async () => {
    const ulvenwaldAndWestvale = [ULVENWALD, WESTVALE];
    expect(await names("pow>mv")).toEqual(ulvenwaldAndWestvale);
    expect(await names("mv>pow")).toEqual([
      "Agents of HYDRA",
      "Agent Venom",
      "Glint-Eye Nephilim",
      "Lim-Dûl the Necromancer",
      NISSA_SEER,
      "Tarmogoyf",
      ULVENWALD,
    ]);
    // Ulvenwald Captive's mana value, 2, is above its front's power and below its back's.
    expect(await names('!"Ulvenwald Captive" mv>pow')).toEqual([ULVENWALD]);
    expect(await names('!"Ulvenwald Captive" mv<pow')).toEqual([ULVENWALD]);
    expect(await names('!"Ulvenwald Captive" mv=pow')).toEqual([]);
    expect(await names('!"Westvale Abbey" pow>mv')).toEqual([WESTVALE]);
  });

  it("reads either side, by any spelling", async () => {
    expect(await names("mv<pow")).toEqual(await names("pow>mv"));
    expect(await names("cmc<power")).toEqual(await names("pow>mv"));
    expect(await names("pow>manavalue")).toEqual(await names("pow>mv"));
    expect(await names("mv:pow")).toEqual(await names("pow=mv"));
    expect(await names("mv=pow")).toEqual(await names("pow=mv"));
    expect(await names("mv!=pow")).toEqual(await names("pow!=mv"));
    expect(await names("mv<tou")).toEqual(await names("tou>mv"));
    expect(await names("mv<pt")).toEqual(await names("pt>mv"));
    expect(await names("mv<loy")).toEqual(await names("loy>mv"));
    expect((await find("pow>mv")).warnings).toEqual([]);
  });

  it("ignores the mana value compared with itself, with a warning", async () => {
    for (const text of ["mv>mv", "mv=cmc", "-manavalue<cmc"]) {
      const result = await find(`!shock ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Shock"]);
      expect(result.warnings.map((warning) => warning.reason)).toEqual([
        "mv: the two sides compare the same stat",
      ]);
    }
  });
});

describe("loy (loyalty)", () => {
  it("takes every comparison", async () => {
    expect(await names("loy=3")).toEqual([NISSA_SEER]);
    expect(await names("loyalty>=0")).toEqual(["Nissa, Steward of Elements", NISSA_SEER]);
    expect(await names("loy<3")).toEqual(["Nissa, Steward of Elements"]);
  });
});

describe("def", () => {
  // Scryfall has no defense word: t:battle def=3 warns "Unknown keyword 'def'" and
  // finds every battle (Oct 30, 2026). With < or > it is a name word, so t:battle def>5
  // finds nothing, with no warning (Nov 27, 2026; #650).
  it("is an unknown word, ignored with a warning", async () => {
    const result = await find("!shock def<loy");
    expect(result.cards).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(await find("!shock defense>=5")).toMatchObject({ cards: [], warnings: [] });
    for (const text of ["def=3", "defense=5"]) {
      const result = await find(`!shock ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Shock"]);
      const word = text.match(/^[a-z]+/)![0];
      expect(result.warnings, text).toEqual([
        {
          text,
          kind: "unknown",
          reason: `unknown search word "${word}"`,
          span: placeAfter("!shock ", text),
        },
      ]);
    }
  });
});

describe("cards with two faces", () => {
  it("match a stat on either face", async () => {
    expect(await names('!"Westvale Abbey" pow=9')).toEqual([WESTVALE]);
    expect(await names('!"Westvale Abbey" pow=8')).toEqual([]);
    expect(await names('!"Ulvenwald Captive" pow=1')).toEqual([ULVENWALD]);
    expect(await names('!"Ulvenwald Captive" pow=4')).toEqual([ULVENWALD]);
    expect(await names('!"Invasion of Zendikar" pow=4')).toEqual([INVASION]);
  });

  it("are rejected by a negated stat word when any face matches", async () => {
    expect(await names('!"Westvale Abbey" -pow=9')).toEqual([]);
    expect(await names('!"Ulvenwald Captive" -tou>5')).toEqual([]);
    expect(await names('!"Invasion of Zendikar" -tou=4')).toEqual([]);
    expect(await names('!"Ulvenwald Captive" -pow>4')).toEqual([ULVENWALD]);
  });
});

describe("values that aren't numbers", () => {
  // Made-up creatures, each with a power and toughness from Scryfall's odd ones.
  const tarmogoyf = statsLines.find((line) => line.includes('"name": "Tarmogoyf"'))!;
  const oddStats = [
    ["*+1", "7-*"],
    ["*²", "?"],
    ["+1", "-1"],
    ["2.5", "∞"],
    ["1d4+1", "1d4+1"],
  ];
  const creature = (n: number) => `Test Creature ${n}`;

  fixtures.also(async () => {
    await loadPrintings(
      database,
      oddStats.map(([power, toughness], i) =>
        editedLine(tarmogoyf, i + 1, {
          name: creature(i + 1),
          oracle_id: syntheticId(100 + i),
          power,
          toughness,
        }),
      ),
    );
  });

  it("count *, X and ? as 0, and the number beside a *", async () => {
    expect(await names("!Tarmogoyf pow=0")).toEqual(["Tarmogoyf"]);
    expect(await names("!Tarmogoyf tou=1")).toEqual(["Tarmogoyf"]);
    expect(await names("!Tarmogoyf pt=1")).toEqual(["Tarmogoyf"]);
    expect(await names('!"Nissa, Steward of Elements" loy=0')).toEqual([
      "Nissa, Steward of Elements",
    ]);
    expect(await names('"test creature" pow=1')).toEqual([creature(1), creature(3)]);
    expect(await names('"test creature" tou=7')).toEqual([creature(1)]);
    expect(await names('"test creature" pow=0')).toEqual([creature(2)]);
    expect(await names('"test creature" tou=0')).toEqual([creature(2)]);
  });

  it("read a lone star or X as 0, and stars after it as a name word every card matches", async () => {
    // Scryfall: pow=*, pow:*, pow=x, pow=X, pow=**, pow=x*, pow=x** and pow=***
    // t:creature date<2026-11-01 each give the 1,029 cards pow=0 does, pow>* the 17,268
    // pow>0 does, tou=* and pt=* what tou=0 and pt=0 do, loy=x and loy=* t:planeswalker
    // the 4 loy=0 does, and mv=x and mv=* t:creature the 37 mv=0 does (Nov 23, 2026).
    for (const text of ["pow=*", "pow:*", "pow=x", "pow=X", "pow=**", "pow=x*", "pow=x**"]) {
      expect(await names(text), text).toEqual(await names("pow=0"));
    }
    expect(await names("pow=***")).toEqual(await names("pow=0"));
    expect(await names("pow>*")).toEqual(await names("pow>0"));
    expect(await names("tou=*")).toEqual(await names("tou=0"));
    expect(await names("pt=x")).toEqual(await names("pt=0"));
    expect(await names("!Tarmogoyf pow=*")).toEqual(["Tarmogoyf"]);
    expect(await names('!"Nissa, Steward of Elements" loy=x')).toEqual([
      "Nissa, Steward of Elements",
    ]);
    expect(await names("loy=*")).toEqual(await names("loy=0"));
    expect(await names("mv=x")).toEqual(await names("mv=0"));
    expect(await names("cmc=*")).toEqual(await names("mv=0"));
    expect((await find("pow=*")).warnings).toEqual([]);
  });

  it("read a lone Y or Z as 0, as a lone X (LOC-142)", async () => {
    // Scryfall, each t:creature date<2026-11-01 (Nov 27, 2026): pow=y, pow=z, pow=Y,
    // pow=Z and power=y give the 1,029 cards pow=0 does, and pow>y, pow<z, pow!=y, pow>=Z
    // and pow<=y the 17,268, 4, 17,272, 18,283 and 1,033 of pow>0, pow<0, pow!=0, pow>=0
    // and pow<=0; tou=y and toughness=z tou=0's 423, pt=y and powtou=Z pt=0's 398, mv=z,
    // manavalue=y and cmc=z mv=0's 37, and t:planeswalker date<2026-11-01 loy=y loy=0's 4.
    for (const text of ["pow=y", "pow=z", "pow=Y", "pow=Z", "pow:y", "power=y"]) {
      expect(await names(text), text).toEqual(await names("pow=0"));
    }
    for (const [text, same] of [
      ["pow>y", "pow>0"],
      ["pow<z", "pow<0"],
      ["pow!=y", "pow!=0"],
      ["pow>=Z", "pow>=0"],
      ["pow<=y", "pow<=0"],
      ["tou=y", "tou=0"],
      ["toughness=z", "tou=0"],
      ["pt=y", "pt=0"],
      ["powtou=Z", "pt=0"],
      ["loy=y", "loy=0"],
      ["mv=z", "mv=0"],
      ["manavalue=y", "mv=0"],
      ["cmc=Z", "mv=0"],
    ] as const) {
      const result = await find(text);
      expect(result.warnings, text).toEqual([]);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(await names(same));
    }
  });

  it("end a value after its first star or X, and read the rest as more search text", async () => {
    // Scryfall: t:creature date<2026-11-01 pow=xx gives the 44 cards pow=x x does, pow=*x
    // the 44 of pow=* x, pow=xxx none, tou=xx 16, mv=xx 2, pt=xx 14, pow>xx 761 and
    // pow<*x none, each as its split spelling, and t:planeswalker date<2026-11-01 loy=xx
    // none (Nov 23, 2026); pow>toux and pow>tou x 163, mv>powx and mv>pow x 492 (Nov 24,
    // 2026; research note §2).
    for (const [text, split] of [
      ["pow=xx", "pow=x x"],
      ["pow=*x", "pow=* x"],
      ["pow=xxx", "pow=x xx"],
      ["pow=x*x", "pow=x *x"],
      ["pow=**x", "pow=* *x"],
      ["pow:XX", "pow:X X"],
      ["pow>xx", "pow>x x"],
      ["pow<*x", "pow<* x"],
      ["tou=xx", "tou=x x"],
      ["pt=xx", "pt=x x"],
      ["loy=xx", "loy=x x"],
      ["mv=xx", "mv=x x"],
      ["cmc=*x", "mv=* x"],
      ["pow>toux", "pow>tou x"],
      ["mv>=powx", "mv>=pow x"],
      // Scryfall: pow=yy and pow=y y give 195, pow=zz, pow=yz and pow=z z 38, pow=yx 44,
      // as pow=x x, and pow>yy and pow>y y 2,933 (Nov 27, 2026; LOC-142).
      ["pow=yy", "pow=y y"],
      ["pow=zz", "pow=z z"],
      ["pow=yx", "pow=y x"],
      ["POW=ZY", "pow=Z Y"],
      ["pow>yy", "pow>y y"],
    ] as const) {
      const result = await find(text);
      expect(result.warnings, text).toEqual([]);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(await names(split));
    }
    expect(await names("pow>xx")).toEqual(["Sprouting Thrinax"]);
    expect(await names("tou>=powx")).toEqual(["Sprouting Thrinax"]);
  });

  it("take signs and halves as written, and ∞ as above every number", async () => {
    expect(await names('"test creature" tou<0')).toEqual([creature(3)]);
    expect(await names('"test creature" pow=2.5')).toEqual([creature(4)]);
    expect(await names('"test creature" tou>1000')).toEqual([creature(4)]);
    expect(await names('"test creature" pt>1000')).toEqual([creature(4)]);
    expect(await names('!"Little Girl" pow=.5')).toEqual(["Little Girl"]);
  });

  it("match no comparison when they hold no number, so a negated word keeps them", async () => {
    expect(await names('"test creature" pow>=-1000')).toEqual([1, 2, 3, 4].map(creature));
    expect(await names('"test creature" -tou>=0')).toEqual([creature(3), creature(5)]);
  });
});

describe("stat values", () => {
  it("ignores a value that isn't a number or a stat, with a warning", async () => {
    for (const [text, reason] of [
      ["pow:er", 'pow: "er" isn\'t a number or a stat'],
      ["tou=abc", 'tou: "abc" isn\'t a number or a stat'],
      ["loy:/3/", "loy: takes no pattern"],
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

// Scryfall compares every number word with a stat or the mana value, by any spelling, as
// one stat against another (Nov 24, 2026): t:creature date<2026-11-01 usd>tou gives
// 4,354 cards, usd>toughness and USD>TOU the same, cn:tou 195, year>tou 18,287 and
// artists>pow 1,079; !"Westvale Abbey" (a land, back 9/7) is found by year>pow, not by
// year>pt.
describe("every other number word against a stat", () => {
  it("compares with each face's stat", async () => {
    expect(await names('!"Westvale Abbey" year>pow')).toEqual([WESTVALE]);
    expect(await names('!"Westvale Abbey" year>pt')).toEqual([]);
    expect(await names('!"Westvale Abbey" cn>toughness')).toEqual([WESTVALE]);
    expect(await names('!"Westvale Abbey" cn<tou')).toEqual([]);
    expect(await names('!"Westvale Abbey" edhrec>pow')).toEqual([WESTVALE]);
    expect(await names('!"Westvale Abbey" edhrec<=POW')).toEqual([]);
  });

  it("compares with the stat, not with a number", async () => {
    // One artist each: Little Girl's power is ½, Tarmogoyf's * reads as 0, and Agents of
    // HYDRA and Ulvenwald Captive's front have power 1.
    expect(await names("artists>pow")).toEqual(["Little Girl", "Tarmogoyf"]);
    expect(await names("artists=power")).toEqual(["Agents of HYDRA", ULVENWALD]);
    expect(await names("artists:mv t:creature")).toEqual([]);
  });

  it("finds no card with no such stat", async () => {
    expect(await names("!shock year>tou")).toEqual([]);
    expect(await names("!shock year>mv")).toEqual(["Shock"]);
    expect(await names("!shock -year>tou")).toEqual(["Shock"]);
  });

  it("ignores a value that is neither a number nor a stat, with a warning", async () => {
    const result = await find("!shock usd=defense");
    expect(result.cards.map((card) => card.name)).toEqual(["Shock"]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ reason: 'usd: "defense" isn\'t a number or a stat' }),
    ]);
  });
});

describe("a lone star or X in the other number words", () => {
  // Scryfall reads one as 0 and ends the value after it, each t:creature
  // date<2026-11-01 (Nov 24, 2026; research note §2): usd>x gives the 18,281 cards usd>0
  // does, year>x and prints>x the 18,288 of year>0 and prints>0, and year>xa, prints>xa
  // and cn>xa the 14,718 of prints>x a.
  it("reads it as 0 and ends the value after it", async () => {
    const words = [
      ...["cn", "year", "edhrec", "usd", "usdfoil", "shopprice", "prints", "sets"],
      ...["paperprints", "papersets", "illustrations", "artists"],
    ];
    for (const word of words) {
      for (const [text, same] of [
        [`${word}>x`, `${word}>0`],
        [`${word}>=*`, `${word}>=0`],
        [`${word}>xa`, `${word}>0 a`],
      ] as const) {
        const result = await find(text);
        expect(result.warnings, text).toEqual([]);
        expect(
          result.cards.map((card) => card.name),
          text,
        ).toEqual(await names(same));
      }
    }
  });

  // Scryfall reads a lone Y or Z as it reads an X, each t:creature date<2026-11-01 (Nov
  // 27, 2026; LOC-142): usd>y gives usd>0's 18,281 cards, edhrec>y edhrec>0's 18,025,
  // usdfoil>z usdfoil>0's 15,837, year>y, prints>z, sets>y, paperprints>Y, papersets>z,
  // artists>y and illustrations>z all 18,288, usd>y1 usd>x 1's 5, and cn=y, cn=z, cn:Y,
  // number=z and cn=ys Viscera Seer alone, as cn=0 does.
  it("reads a lone Y or Z as 0 too, and ends the value after it (LOC-142)", async () => {
    const words = [
      ...["cn", "year", "edhrec", "usd", "usdfoil", "shopprice", "prints", "sets"],
      ...["paperprints", "papersets", "illustrations", "artists"],
    ];
    for (const word of words) {
      for (const [text, same] of [
        [`${word}>y`, `${word}>0`],
        [`${word}>=Z`, `${word}>=0`],
        [`${word}>za`, `${word}>0 a`],
      ] as const) {
        const result = await find(text);
        expect(result.warnings, text).toEqual([]);
        expect(
          result.cards.map((card) => card.name),
          text,
        ).toEqual(await names(same));
      }
    }
    for (const [text, same] of [
      ["cn=y", "cn=0"],
      ["cn=z", "cn=0"],
      ["cn:Y", "cn=0"],
      ["number=z", "cn=0"],
      ["cn=ys", "cn=0 s"],
    ] as const) {
      expect(await names(text), text).toEqual(await names(same));
    }
  });
});

describe("a run of digits and dots", () => {
  // Scryfall reads a number word's run of digits and dots as one number, its leading
  // number, or 0 where the run has none, each t:creature date<2026-11-01 (Nov 24, 2026;
  // research note §2): pow=., pow:., POWER=., pow=-., pow=.., pow=..5, pow=0..5 and
  // pow=0.0.5 give the 1,029 cards pow=0 does, and pow!=., pow<., pow<=., pow>. and
  // pow>=. the 17,272, 4, 1,033, 17,268 and 18,283 of pow!=0, pow<0, pow<=0, pow>0 and
  // pow>=0; tou=., pt=. and mv=. give tou=0's 423, pt=0's 398 and mv=0's 37, and
  // t:planeswalker date<2026-11-01 loy>. loy>0's 318; pow=0.5.5 finds Little Girl, as
  // pow=0.5 does; pow=.x gives pow=x x's 44, and pow>.tou pow>. tou's 28.
  it("reads it as its leading number, or 0 where it has none, in every stat", async () => {
    for (const [text, same] of [
      ["pow=.", "pow=0"],
      ["pow:.", "pow:0"],
      ["pow!=.", "pow!=0"],
      ["pow<.", "pow<0"],
      ["pow<=.", "pow<=0"],
      ["pow>.", "pow>0"],
      ["pow>=.", "pow>=0"],
      ["POWER=.", "pow=0"],
      ["pow=-.", "pow=0"],
      ["pow=..", "pow=0"],
      ["pow=..5", "pow=0"],
      ["pow=0..5", "pow=0"],
      ["pow=0.0.5", "pow=0"],
      ["pow=0.5.5", "pow=0.5"],
      ["tou=.", "tou=0"],
      ["pt=.", "pt=0"],
      ["loy>.", "loy>0"],
      ["mv=.", "mv=0"],
      ["pow=.x", "pow=x x"],
      ["pow>.tou", "pow>. tou"],
    ] as const) {
      const result = await find(text);
      expect(result.warnings, text).toEqual([]);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(await names(same));
    }
    expect(await names('!"Little Girl" pow=0.5.5')).toEqual(["Little Girl"]);
    // Scryfall ignores -pow=. as it does -pow=0 ("Unknown keyword “-pow”"); we read a
    // negated number word as "not" (research note §2, "Not followed").
    expect(await names("-pow=.")).toEqual(await names("-pow=0"));
  });

  // Scryfall, each t:creature date<2026-11-01 (Nov 24, 2026): usd>. and usd>..5 give
  // usd>0's 18,281 cards, edhrec>. edhrec>0's 18,025, usdfoil>. usdfoil>0's 15,836, cn=.,
  // cn=-. and cn=..5 cn=0's 1, and year>., year>-., artists>. and prints>. all 18,288;
  // usd<=., edhrec<=., year<=-., prints<=., sets<=., paperprints<=., papersets<=. and
  // illustrations<=. find nothing.
  it("reads it as a number in the other number words", async () => {
    const words = [
      ...["cn", "year", "edhrec", "usd", "usdfoil", "shopprice", "prints", "sets"],
      ...["paperprints", "papersets", "illustrations", "artists"],
    ];
    for (const word of words) {
      for (const [text, same] of [
        [`${word}>.`, `${word}>0`],
        [`${word}<=-.`, `${word}<=0`],
        [`${word}>..5a`, `${word}>0 a`],
      ] as const) {
        const result = await find(text);
        expect(result.warnings, text).toEqual([]);
        expect(
          result.cards.map((card) => card.name),
          text,
        ).toEqual(await names(same));
      }
    }
    expect(await names("cn=.")).toEqual(await names("cn=0"));
  });
});

describe("a number out of Scryfall's range", () => {
  // Scryfall: t:pest pow=99999999999, and pow= or mv= with 400 nines, find the 8 Pests
  // with "Invalid expression “pow=99999999999” was ignored. Value out of range"; so do
  // tou<2461449601 and power>-2461449601, and -pow=2461449601, which it ignores as
  // "Unknown keyword “-pow”" (Nov 23, 2026; research note §2).
  it("is ignored with a warning, and the rest of the search runs", async () => {
    for (const [text, reason] of [
      ["pow=99999999999", 'pow: "99999999999" is out of range'],
      [`mv=${"9".repeat(400)}`, `mv: "${"9".repeat(400)}" is out of range`],
      ["tou<2461449601", 'tou: "2461449601" is out of range'],
      ["power>-2461449601", 'pow: "-2461449601" is out of range'],
      ["-pow=2461449601", 'pow: "2461449601" is out of range'],
      // Scryfall reads a run's leading number: t:pest pow=99999999999.5.5 is ignored with
      // "Value out of range" too (Nov 24, 2026).
      ["pow=99999999999.5.5", 'pow: "99999999999.5.5" is out of range'],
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

  it("is searched up to 2,461,449,600 either side of 0", async () => {
    // Scryfall: t:pest pow<2461449600 and tou>-2461449600 find all 8 Pests, and
    // pow=2461449600 none, each with no warning.
    expect(await names('!"Sprouting Thrinax" pow<2461449600')).toEqual(["Sprouting Thrinax"]);
    expect(await names('!"Sprouting Thrinax" tou>-2461449600')).toEqual(["Sprouting Thrinax"]);
    expect((await find('!"Sprouting Thrinax" pow=2461449600')).warnings).toEqual([]);
    expect(await names('!"Sprouting Thrinax" pow=2461449600')).toEqual([]);
  });
});

describe("a number with a plus sign", () => {
  // Scryfall: !"Signal Pest" pow=+0, tou=+1, pt=+1 and Jace Beleren's loy=+3 are
  // ignored ("Unknown keyword “pow”"), !"Sol Ring" mv=+1 too ("The value must be a
  // number"); pow>=+0, tou>+0, pow!=+5, loy<+5 and cmc<+5 find nothing, with no warning
  // (Oct 30, 2026; research note §2). A plus sign before a dot or a lone star or X is
  // read as before a number: t:creature date<2026-11-01 pow=+., pow=+..5, pow=+x, pow=+X
  // and pow=+* are ignored ("Unknown keyword “pow”"), and mv=+x too ("The value must be
  // a number"); pow>+., pow>+.5, pow>+x, pow>=+x, pow>+*, mv>+x, usd>+x, year>+x,
  // edhrec<+x and cn>+x find nothing, with no warning (Nov 24, 2026).
  it("is ignored with : or =, with a warning", async () => {
    for (const [text, reason] of [
      ["mv=+1", 'mv: "+1" has a plus sign'],
      ["cmc:+1", 'mv: "+1" has a plus sign'],
      ["pow=+0", 'pow: "+0" has a plus sign'],
      ["tou:+1", 'tou: "+1" has a plus sign'],
      ["pt=+1", 'pt: "+1" has a plus sign'],
      ["loyalty=+3", 'loy: "+3" has a plus sign'],
      // Scryfall keeps the value whole, letters too: "Invalid expression “pow=+0e”".
      ["pow=+0e", 'pow: "+0e" has a plus sign'],
      ["-pow=+0", 'pow: "+0" has a plus sign'],
      ["pow=+.", 'pow: "+." has a plus sign'],
      ["pow=+..5", 'pow: "+..5" has a plus sign'],
      ["pow=+x", 'pow: "+x" has a plus sign'],
      ["pow=+X", 'pow: "+X" has a plus sign'],
      ["pow=+*", 'pow: "+*" has a plus sign'],
      ["mv=+x", 'mv: "+x" has a plus sign'],
      // Scryfall reads a lone Y or Z as an X here too: t:creature date<2026-11-01 pow=+y
      // and pow=+z are ignored, "Unknown keyword “pow”", as pow=+x is, and pow>+y and
      // pow>=+Z find nothing, with no warning (Nov 27, 2026; LOC-142).
      ["pow=+y", 'pow: "+y" has a plus sign'],
      ["pow=+Z", 'pow: "+Z" has a plus sign'],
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

  it("finds nothing with any other comparison, with no warning", async () => {
    // Scryfall: !"Signal Pest" pow>=+0e and pow>=+0q find nothing too.
    for (const text of [
      ...["pow>=+0", "tou>+0", "pow!=+5", "pt<+9", "cmc<+5", "mv>=+0", "pow>=+0q"],
      ...["pow>+.", "pow>+.5", "pow>+x", "pow>=+x", "pow>+*", "mv>+x"],
      ...["usd>+x", "year>+x", "edhrec<+x", "cn>+x", "pow>+y", "pow>=+Z"],
    ]) {
      const result = await find(`!tarmogoyf ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual([]);
      expect(result.warnings, text).toEqual([]);
    }
    expect(await names('!"Nissa, Steward of Elements" loy<+5')).toEqual([]);
    // A minus sign means "not", as Scryfall's syntax guide says (research note §2).
    expect(await names("!tarmogoyf -pow>+0")).toEqual(["Tarmogoyf"]);
  });
});

describe("a number in quotes", () => {
  // Scryfall reads no quoted value as a number: t:pest pow="1", tou:"2", pt="3",
  // pow='1', pow=“1”, POW="1" and pow="tou" give the 8 Pests with "Unknown keyword
  // “pow”" (naming its own word), and mv="2" with "The value must be a number, or
  // “even”/“odd”"; pow<"1", tou>"2", pt<"3", mv!="2", cmc<"2" and pow>'1' find nothing,
  // with no warning, as Jace Beleren's loy>"3" does (Nov 24, 2026; research note §2).
  it("is ignored with : or =, with a warning", async () => {
    for (const [text, reason] of [
      ['pow="1"', 'pow: "1" is in quotes'],
      ["tou:'1'", 'tou: "1" is in quotes'],
      ["pt=“3”", 'pt: "3" is in quotes'],
      ['cmc="1"', 'mv: "1" is in quotes'],
      ['POW="1"', 'pow: "1" is in quotes'],
      ['-pow="1"', 'pow: "1" is in quotes'],
      ['pow="tou"', 'pow: "tou" is in quotes'],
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

  // With any other comparison Scryfall reads the whole term as a name word, which drops
  // the comparison's < > and !, the quote marks and the spaces, and keeps its =. After
  // t:creature date<2026-11-01, pow>"." and pow<"." give the 19 cards the name word pow
  // does, pow>"er", pow>"e r" and power>"." power's 17, pow>"der" powder's 2 and
  // POW>"*" 19; pow>=".", pow<="." and pow!="." find nothing, as no name holds pow=, and
  // so do pow>"1", pow>"x" and powtou>"."; -pow>"." gives -pow's 18,270, with no warning.
  // !"Abrupt Decay" pt>"d" and !"Ulvenwald Captive" pt>"ive" find the card, and
  // !"Abrupt Decay" -pt>"." nothing (Nov 26, 2026; research note §2, "Numbers in
  // quotes").
  it("reads the term as a name word with any other comparison", async () => {
    const ulvenwald = "Ulvenwald Captive // Ulvenwald Abomination";
    for (const [text, expected] of [
      ['pt>"."', ["Abrupt Decay", ulvenwald]],
      ["pt<'.'", ["Abrupt Decay", ulvenwald]],
      ['pt>" "', ["Abrupt Decay", ulvenwald]],
      ['pt>"d"', ["Abrupt Decay"]],
      ["PT>“IVE”", [ulvenwald]],
      ['pt>="."', []],
      ['pt<="."', []],
      ['pt!="."', []],
      ['pt>"1"', []],
      ['powtou>"."', []],
      ['!"Abrupt Decay" -pt>"."', []],
      ['!tarmogoyf -pt>"."', ["Tarmogoyf"]],
      ['!tarmogoyf pow<"1"', []],
    ] as const) {
      const result = await find(text);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(expected);
      expect(result.warnings, text).toEqual([]);
    }
  });

  // Empty quotes too: after t:creature date<2026-11-01, pow>"", pow<"", pow>'', pow>“”,
  // POW>"" and (pow>"") give the name word pow's 19 cards, pt>"" pt's 378 and power>""
  // power's 17; pow>="", pow<="" and pow!="" find nothing, as no name holds pow=, and
  // nor does pow>"" t:goblin; -pow>"" gives -pow's 18,270, !"Galepowder Mage" pow>""
  // finds it and !"Galepowder Mage" -pow>"" nothing; and pow:"" and pow="" are ignored
  // with "Unknown keyword “pow”" (Nov 27, 2026; LOC-70).
  it("reads empty quotes as a name word too, and ignores them with : or =", async () => {
    const ulvenwald = "Ulvenwald Captive // Ulvenwald Abomination";
    for (const [text, expected] of [
      ['pt>""', ["Abrupt Decay", ulvenwald]],
      ["pt<''", ["Abrupt Decay", ulvenwald]],
      ["PT>“”", ["Abrupt Decay", ulvenwald]],
      ['(pt>"")', ["Abrupt Decay", ulvenwald]],
      ['pt>=""', []],
      ['pt<=""', []],
      ['pt!=""', []],
      ['pt>"" t:goblin', []],
      ['!"Abrupt Decay" -pt>""', []],
      ['!tarmogoyf -pt>""', ["Tarmogoyf"]],
      ['!tarmogoyf pow>""', []],
      // No value at all, and a pattern after it, which is a name word of its own: after
      // t:creature date<2026-11-01, pow> gives pow's 19 cards, -pow> 18,270 and pow>/er/
      // 19 (Nov 27, 2026; LOC-167).
      ["pt>", ["Abrupt Decay", ulvenwald]],
      ["pt> /decay/", ["Abrupt Decay"]],
      ["pt>/decay/", ["Abrupt Decay"]],
      ["pt>=/decay/", []],
      ["!tarmogoyf -pt>", ["Tarmogoyf"]],
      ["!tarmogoyf pow>", []],
    ] as const) {
      const result = await find(text);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(expected);
      expect(result.warnings, text).toEqual([]);
    }
    for (const text of ['pt:""', 'pt=""', "pow=''"]) {
      const result = await find(`!shock ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Shock"]);
      const span = placeAfter("!shock ", text);
      expect(result.warnings, text).toEqual([
        { text, kind: "skipped", reason: "has no value", span },
      ]);
    }
  });

  // cn matches a quoted value with : or = as a whole collector number, and we load no
  // euro prices, yet Scryfall reads these as the rest: after t:creature
  // date<2026-11-01, cn>"." and cn<"." give the name word cn's 7 cards, cn>"ish" Arctic
  // Nishoba alone, cn>="." none and number>"." none, as the name word number does; and
  // eur>"." gives the name word eur's 35, Amateur Auteur among them (Nov 26, 2026).
  it("reads cn's and eur's the same way", async () => {
    const tarmogoyf = statsLines.find((line) => line.includes('"name": "Tarmogoyf"'))!;
    await loadPrintings(database, [
      editedLine(tarmogoyf, 1, { name: "Arctic Nishoba", oracle_id: syntheticId(300) }),
      editedLine(tarmogoyf, 2, { name: "Amateur Auteur", oracle_id: syntheticId(301) }),
    ]);
    for (const [text, expected] of [
      ['cn>"."', ["Arctic Nishoba"]],
      ['cn<"."', ["Arctic Nishoba"]],
      ['cn>"ish"', ["Arctic Nishoba"]],
      ['number>"."', []],
      ['cn>="."', []],
      ['eur>"."', ["Amateur Auteur"]],
      ["tix<'.'", []],
      // And with empty quotes: cn>"" gives cn's 7 and eur>"" eur's 35 (Nov 27, 2026; LOC-70).
      ['cn>""', ["Arctic Nishoba"]],
      ['eur>""', ["Amateur Auteur"]],
    ] as const) {
      const result = await find(text);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(expected);
      expect(result.warnings, text).toEqual([]);
    }
  });

  it("reads mv's even and odd in quotes, as Scryfall does", async () => {
    // Scryfall: t:pest mv:"odd", mv:“odd” and manavalue:"odd" find the 7 Pests mv:odd
    // does, and mv:"EVEN", mv:'even' and cmc="even" the 1 of mv=even.
    for (const text of ['mv:"odd"', "mv:“ODD”", "cmc='odd'"]) {
      const result = await find(`!shock ${text}`);
      expect(result.warnings, text).toEqual([]);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Shock"]);
    }
    expect(await names('!shock mv="even"')).toEqual([]);
  });
});

// Scryfall reads a number word's plain value that is no number or stat as it reads a
// quoted one, as the name word of the whole term: after t:creature date<2026-11-01,
// pow>er, pow<er, POW>er, pow>-er and pow>e.r give the 17 cards of the name word power,
// pow>der 2, tou>gh 3 (Raphael, Tough Turtle among them), loy>al 28 and cn>ish Arctic
// Nishoba; pow>=er, pow<=er, pow!=er, power>er, pow>+er, usd>abc, usd>to, edhrec>abc,
// mv>even, mv<odd and mv>"even" find nothing, as no name holds pow=er, powerer, pow+er,
// usdabc, usdto, edhrecabc, mveven or mvodd; -pow>er gives -power's 18,272 and (pow>er
// or t:goblin) 557, each with no warning; and pow:er and pow=er are ignored, "Unknown
// keyword “pow”" (Nov 27, 2026; LOC-69).
describe("a plain value that is no number or stat", () => {
  it("reads the term as a name word with any comparison but : and =", async () => {
    const ulvenwald = "Ulvenwald Captive // Ulvenwald Abomination";
    for (const [text, expected] of [
      ["pt>d", ["Abrupt Decay"]],
      ["pt<d", ["Abrupt Decay"]],
      ["PT>IVE", [ulvenwald]],
      ["pt>-d", ["Abrupt Decay"]],
      ["pt>d.ecay", ["Abrupt Decay"]],
      ["pt>=d", []],
      ["pt<=d", []],
      ["pt!=d", []],
      ["pt>+d", []],
      ["powtou>d", []],
      ["pt>d t:goblin", []],
      ["(pt>d or !shock)", ["Abrupt Decay", "Shock"]],
      ['!"Abrupt Decay" -pt>d', []],
      ["!tarmogoyf -pt>d", ["Tarmogoyf"]],
      ["!tarmogoyf pow>goyf", []],
      ["!shock usd>defense", []],
      ["!shock cmc>even", []],
      ["!shock mv<odd", []],
      ['!shock mv>"even"', []],
      // mv!=even reads as "not even", where Scryfall finds nothing (Ronny, Nov 24, 2026; #625).
      ["!shock mv!=even", ["Shock"]],
    ] as const) {
      const result = await find(text);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(expected);
      expect(result.warnings, text).toEqual([]);
    }
  });

  it("reads cn's, eur's and tix's the same way", async () => {
    const tarmogoyf = statsLines.find((line) => line.includes('"name": "Tarmogoyf"'))!;
    await loadPrintings(database, [
      editedLine(tarmogoyf, 1, { name: "Arctic Nishoba", oracle_id: syntheticId(300) }),
      editedLine(tarmogoyf, 2, { name: "Amateur Auteur", oracle_id: syntheticId(301) }),
    ]);
    for (const [text, expected] of [
      ["cn>ish", ["Arctic Nishoba"]],
      ["number<ish", []],
      ["cn>=ish", []],
      ["eur>a", ["Amateur Auteur"]],
      ["tix>a", []],
    ] as const) {
      const result = await find(text);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(expected);
      expect(result.warnings, text).toEqual([]);
    }
  });
});
