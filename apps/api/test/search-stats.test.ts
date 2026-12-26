import { describe, expect, it } from "vitest";
import { syntheticId } from "./scryfall-fixtures";
import {
  cardNames,
  database,
  expectFinds,
  expectIgnored,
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

describe("mv (mana value)", () => {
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

describe("cards with two faces, one stat against another", () => {
  const AKKI = "Akki Lavarunner // Tok-Tok, Volcano Born";
  const NIGHTMARE_MOON = "Nightmare Moon // Princess Luna";

  fixtures.also(async () => {
    await loadPrintings(database, [
      ...layoutLines.filter((line) => line.includes(`"name": "${AKKI}"`)),
      ...lookLines.filter((line) => line.includes(`"name": "${NIGHTMARE_MOON}"`)),
    ]);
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
});

describe("stat values", () => {
  it.each([
    ["pow:er", 'pow: "er" isn\'t a number or a stat'],
    ["tou=abc", 'tou: "abc" isn\'t a number or a stat'],
    ["loy:/3/", "loy: takes no pattern"],
  ] as const)("ignores a value that isn't a number or a stat, with a warning (%s)", expectIgnored);
});

describe("every other number word against a stat", () => {
  it("ignores a value that is neither a number nor a stat, with a warning", async () => {
    const result = await find("!shock usd=defense");
    expect(cardNames(result)).toEqual(["Shock"]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ reason: 'usd: "defense" isn\'t a number or a stat' }),
    ]);
  });
});

describe("a number with a plus sign or in quotes", () => {
  it("ignores plus-signed and quoted numbers with : or =, and reads non-equality quoted terms as names", async () => {
    await expectIgnored("mv=+1", 'mv: "+1" has a plus sign');
    await expectIgnored("pow=+x", 'pow: "+x" has a plus sign');
    await expectIgnored('pow="1"', 'pow: "1" is in quotes');
    await expectIgnored('pt:""', "has no value", "skipped");
    await expectFinds("!tarmogoyf pow>=+0", []);
    await expectFinds('pt>"d"', ["Abrupt Decay"]);
    await expectFinds('!shock mv:"odd"', ["Shock"]);
  });
});
