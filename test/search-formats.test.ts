import { describe, expect, it } from "vitest";
import { expectNames } from "./search-data";
import {
  EMERITUS,
  expectIgnored,
  expectNameSearch,
  find,
  names,
  printings,
  searchSetData,
} from "./search-set-data";

// Formats and games (#73), as Scryfall matches them (research note §1.11 and §2).
// Each expected list is worked out by hand from the fixture printings' Scryfall
// data.

searchSetData();

// The fixtures' legalities: Sol Ring is banned in Legacy, Duel Commander, Oathbreaker
// and tlr, and restricted in Vintage; the tokens are legal nowhere.
const NOT_TOKENS = [
  ...["Bloom Tender", "Cloud Sprite", EMERITUS, "Jace, the Mind Sculptor"],
  ...["Pestilence Demon", "Plains", "Sol Ring"],
];
const withoutSolRing = NOT_TOKENS.filter((name) => name !== "Sol Ring");
const PAUPER = ["Cloud Sprite", "Plains"];
const STANDARD = ["Bloom Tender", EMERITUS, "Plains"];

describe("f (format)", () => {
  it("finds cards legal in the format, whatever its capitals", async () => {
    await expectNames(["f:modern", "format=MODERN", "f:legacy"], withoutSolRing);
    await expectNames(["f:pauper"], PAUPER);
    await expectNames(["f:standard"], STANDARD);
    await expectNames(["f:commander"], NOT_TOKENS);
  });

  it("takes every format in Scryfall's card data, tlr included", async () => {
    await expectNames(["f:tlr"], ["Bloom Tender", "Cloud Sprite", EMERITUS, "Plains"]);
    await expectNames(["f:paupercommander"], PAUPER);
    await expectNames(["f:penny"], ["Bloom Tender", "Cloud Sprite", "Pestilence Demon", "Plains"]);
    for (const format of [
      "future historic timeless gladiator pioneer vintage oathbreaker standardbrawl brawl",
      "competitivebrawl alchemy duel oldschool premodern predh",
    ]
      .join(" ")
      .split(" ")) {
      expect((await find(`f:${format}`)).warnings, format).toEqual([]);
    }
  });

  it("counts a card restricted in the format as legal there", async () => {
    // Scryfall: !"Sol Ring" f:vintage finds Sol Ring.
    await expectNames(["f:vintage"], NOT_TOKENS);
  });

  it("takes Scryfall's shortcuts for formats", async () => {
    // Measured on Scryfall (research note §2): each gives the same count as the format
    // it stands for. f:1.5, f:ch, f:ok and f:ex are shortcuts no 2017 list names, found by
    // trying every one- and two-letter value.
    await expectNames(["f:edh", "f:c", "f:v", "f:1", "f:ch"], NOT_TOKENS);
    await expectNames(["f:dc", "f:m", "f:l", "f:1.5", "f:ok"], withoutSolRing);
    await expectNames(["f:s", "f:t2", "f:ex"], STANDARD);
    await expectNames(["f:p", "f:pdh"], PAUPER);
    expect(await names("f:pd")).toEqual(await names("f:penny"));
  });

  it("takes legal: as f:", async () => {
    // Scryfall: t:pest legal:modern and legal=modern give the 7 cards f:modern does,
    // legal:edh and legal:m read the shortcuts, !"Sol Ring" legal:vintage finds the
    // restricted Sol Ring, and legal:xyz warns "Unknown game format “xyz”"; legality:
    // and legalities: are unknown.
    await expectNames(["legal:modern", "legal=MODERN"], withoutSolRing);
    await expectNames(["legal:edh", "legal:vintage"], NOT_TOKENS);
    await expectIgnored("legal:zzz", 'unknown value "zzz" for f:');
    await expectNameSearch("legal!=modern", "legal=modern");
  });

  it("is rejected by a minus sign", async () => {
    expect(await names("-f:modern")).toEqual(["Sol Ring"]);
    // The tokens are extras, shown when the search names them (#98).
    expect(await names("-f:modern t:token")).toEqual(["Elemental", "Elk"]);
  });

  it("searches a name for another comparison and warns on an unknown format or a pattern", async () => {
    // Scryfall: `t:pest f:zzz` finds the Pests and warns "Unknown game format “zzz”";
    // f!=modern and f>modern find nothing; f:/modern/ is ignored.
    for (const value of ["zzz", "extended"]) {
      await expectIgnored(`f:${value}`, `unknown value "${value}" for f:`);
    }
    await expectNameSearch("f!=modern", "f=modern");
    await expectIgnored("f:/modern/", "f: takes no pattern");
  });
});

describe("banned and restricted", () => {
  it("find cards banned or restricted in the format, by any of its spellings", async () => {
    // Scryfall: restricted:1 finds the 52 cards restricted:vintage does.
    const solRing = ["banned:legacy", "banned:l", "banned:tlr", "restricted:vintage"];
    await expectNames([...solRing, "restricted=1"], ["Sol Ring"]);
    await expectNames(["banned:vintage", "restricted:legacy"], []);
  });

  it("ignore an unknown format, another comparison or a pattern, with a warning", async () => {
    // Scryfall: `t:pest banned:zzz` warns "Unknown constructed format “zzz”".
    for (const key of ["banned", "restricted"]) {
      await expectIgnored(`${key}:zzz`, `unknown value "zzz" for ${key}:`);
    }
    await expectNameSearch("banned!=modern", "banned=modern");
    await expectIgnored("restricted:/vintage/", "restricted: takes no pattern");
  });
});

describe("game", () => {
  it("finds paper printings that are also in that game", async () => {
    // Our data holds only paper printings (decision 31).
    expect(await names("game:arena")).toEqual(["Bloom Tender", "Jace, the Mind Sculptor"]);
    expect(await printings("game:ARENA")).toEqual([
      "Bloom Tender ecl 166",
      "Jace, the Mind Sculptor wwk 31",
    ]);
    expect(await names("game=mtgo")).toEqual(NOT_TOKENS.filter((name) => name !== EMERITUS));
    // A card is found by its printings that aren't on Magic Online. The tokens are
    // extras, shown when the search names them (#98).
    expect(await printings("-game:mtgo")).toEqual([
      "Bloom Tender pecl 166p",
      `${EMERITUS} psos 113p`,
      "Pestilence Demon proe 124★",
    ]);
    expect(await printings("-game:mtgo t:token")).toEqual(["Elemental tecc 2", "Elk tecl 2"]);
    expect(await names("game:paper or t:token")).toHaveLength(9);
  });

  it("finds nothing for Scryfall's other games, with no warning", async () => {
    // Scryfall: game:astral and game:sega find nothing, with no warning.
    await expectNames(["game:astral", "game:sega"], []);
    expect((await find("game:sega")).warnings).toEqual([]);
  });

  it("searches a name for another comparison and warns on an unknown game or a pattern", async () => {
    // Scryfall: `t:pest game:zzz` warns "Unknown game `zzz`".
    await expectIgnored("game:zzz", 'unknown value "zzz" for game:');
    await expectNameSearch("game!=arena", "game=arena");
    await expectIgnored("game:/arena/", "game: takes no pattern");
  });
});
