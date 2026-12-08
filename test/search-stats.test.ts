import { describe, expect, it } from "vitest";
import { syntheticId } from "./scryfall-fixtures";
import {
  cardNames,
  database,
  expectFinds,
  expectIgnored,
  expectSame,
  find,
  names,
  placeAfter,
  searchData,
} from "./search-data";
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

const fixtures = searchData({
  printings: [...searchLines, ...statsLines],
  control: "Shock",
  controlSearch: "!shock",
});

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

  it.each([
    ["mv=two", 'mv: "two" isn\'t a number, even or odd'],
    ["mv=abc", 'mv: "abc" isn\'t a number, even or odd'],
    ["mv:/1/", "mv: takes no pattern"],
    ["-mv=1k", 'mv: "1k" isn\'t a number, even or odd'],
  ] as const)(
    "ignores a value it can't take, with a warning, and searches the rest (%s)",
    expectIgnored,
  );

  it("reads letters after the number as a name word", async () => {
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
    for (const [text, word] of [
      ["pow>pow", "pow"],
      ["pow!=power", "pow"],
      ["pt<powtou", "pt"],
      ["-toughness=tou", "tou"],
    ] as const) {
      const result = await find(`!"Akki Lavarunner" ${text}`);
      expect(cardNames(result), text).toEqual([AKKI]);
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
      await expectIgnored(text, "mv: the two sides compare the same stat");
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
  it("is an unknown word, ignored with a warning", async () => {
    const result = await find("!shock def<loy");
    expect(result.cards).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(await find("!shock defense>=5")).toMatchObject({ cards: [], warnings: [] });
    await expectIgnored("def=3", 'unknown search word "def"');
    await expectIgnored("defense=5", 'unknown search word "defense"');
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
      await expectSame(text, same);
    }
  });

  it("end a value after its first star or X, and read the rest as more search text", async () => {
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
      ["pow=yy", "pow=y y"],
      ["pow=zz", "pow=z z"],
      ["pow=yx", "pow=y x"],
      ["POW=ZY", "pow=Z Y"],
      ["pow>yy", "pow>y y"],
    ] as const) {
      await expectSame(text, split);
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
  it.each([
    ["pow:er", 'pow: "er" isn\'t a number or a stat'],
    ["tou=abc", 'tou: "abc" isn\'t a number or a stat'],
    ["loy:/3/", "loy: takes no pattern"],
  ] as const)("ignores a value that isn't a number or a stat, with a warning (%s)", expectIgnored);
});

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
    expect(cardNames(result)).toEqual(["Shock"]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ reason: 'usd: "defense" isn\'t a number or a stat' }),
    ]);
  });
});

// The number words other than the stats and mana value.
const NUMBER_WORDS = [
  ...["cn", "year", "edhrec", "usd", "usdfoil", "shopprice", "prints", "sets"],
  ...["paperprints", "papersets", "illustrations", "artists"],
];

describe("a lone star or X in the other number words", () => {
  it("reads it as 0 and ends the value after it", async () => {
    for (const word of NUMBER_WORDS) {
      for (const [text, same] of [
        [`${word}>x`, `${word}>0`],
        [`${word}>=*`, `${word}>=0`],
        [`${word}>xa`, `${word}>0 a`],
      ] as const) {
        await expectSame(text, same);
      }
    }
  });

  it("reads a lone Y or Z as 0 too, and ends the value after it (LOC-142)", async () => {
    for (const word of NUMBER_WORDS) {
      for (const [text, same] of [
        [`${word}>y`, `${word}>0`],
        [`${word}>=Z`, `${word}>=0`],
        [`${word}>za`, `${word}>0 a`],
      ] as const) {
        await expectSame(text, same);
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
      await expectSame(text, same);
    }
    expect(await names('!"Little Girl" pow=0.5.5')).toEqual(["Little Girl"]);
    // Scryfall ignores -pow=. as it does -pow=0 ("Unknown keyword “-pow”"); we read a
    // negated number word as "not" (research note §2, "Not followed").
    expect(await names("-pow=.")).toEqual(await names("-pow=0"));
  });

  it("reads it as a number in the other number words", async () => {
    for (const word of NUMBER_WORDS) {
      for (const [text, same] of [
        [`${word}>.`, `${word}>0`],
        [`${word}<=-.`, `${word}<=0`],
        [`${word}>..5a`, `${word}>0 a`],
      ] as const) {
        await expectSame(text, same);
      }
    }
    expect(await names("cn=.")).toEqual(await names("cn=0"));
  });
});

describe("a number out of Scryfall's range", () => {
  it.each([
    ["pow=99999999999", 'pow: "99999999999" is out of range'],
    [`mv=${"9".repeat(400)}`, `mv: "${"9".repeat(400)}" is out of range`],
    ["tou<2461449601", 'tou: "2461449601" is out of range'],
    ["power>-2461449601", 'pow: "-2461449601" is out of range'],
    ["-pow=2461449601", 'pow: "2461449601" is out of range'],
    ["pow=99999999999.5.5", 'pow: "99999999999.5.5" is out of range'],
  ] as const)("is ignored with a warning, and the rest of the search runs (%s)", expectIgnored);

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
  it.each([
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
    ["pow=+y", 'pow: "+y" has a plus sign'],
    ["pow=+Z", 'pow: "+Z" has a plus sign'],
  ] as const)("is ignored with : or =, with a warning (%s)", expectIgnored);

  it("finds nothing with any other comparison, with no warning", async () => {
    for (const text of [
      ...["pow>=+0", "tou>+0", "pow!=+5", "pt<+9", "cmc<+5", "mv>=+0", "pow>=+0q"],
      ...["pow>+.", "pow>+.5", "pow>+x", "pow>=+x", "pow>+*", "mv>+x"],
      ...["usd>+x", "year>+x", "edhrec<+x", "cn>+x", "pow>+y", "pow>=+Z"],
    ]) {
      await expectFinds(`!tarmogoyf ${text}`, []);
    }
    expect(await names('!"Nissa, Steward of Elements" loy<+5')).toEqual([]);
    // A minus sign means "not", as Scryfall's syntax guide says (research note §2).
    expect(await names("!tarmogoyf -pow>+0")).toEqual(["Tarmogoyf"]);
  });
});

describe("a number in quotes", () => {
  it.each([
    ['pow="1"', 'pow: "1" is in quotes'],
    ["tou:'1'", 'tou: "1" is in quotes'],
    ["pt=“3”", 'pt: "3" is in quotes'],
    ['cmc="1"', 'mv: "1" is in quotes'],
    ['POW="1"', 'pow: "1" is in quotes'],
    ['-pow="1"', 'pow: "1" is in quotes'],
    ['pow="tou"', 'pow: "tou" is in quotes'],
  ] as const)("is ignored with : or =, with a warning (%s)", expectIgnored);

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
      await expectFinds(text, expected);
    }
  });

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
      ["pt>", ["Abrupt Decay", ulvenwald]],
      ["pt> /decay/", ["Abrupt Decay"]],
      ["pt>/decay/", ["Abrupt Decay"]],
      ["pt>=/decay/", []],
      ["!tarmogoyf -pt>", ["Tarmogoyf"]],
      ["!tarmogoyf pow>", []],
    ] as const) {
      await expectFinds(text, expected);
    }
    for (const text of ['pt:""', 'pt=""', "pow=''"]) {
      await expectIgnored(text, "has no value", "skipped");
    }
  });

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
      ['cn>""', ["Arctic Nishoba"]],
      ['eur>""', ["Amateur Auteur"]],
    ] as const) {
      await expectFinds(text, expected);
    }
  });

  it("reads mv's even and odd in quotes, as Scryfall does", async () => {
    for (const text of ['mv:"odd"', "mv:“ODD”", "cmc='odd'"]) {
      await expectFinds(`!shock ${text}`, ["Shock"]);
    }
    expect(await names('!shock mv="even"')).toEqual([]);
  });
});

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
      await expectFinds(text, expected);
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
      await expectFinds(text, expected);
    }
  });
});
