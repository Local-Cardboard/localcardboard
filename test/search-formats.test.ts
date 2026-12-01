import { describe, expect, it } from "vitest";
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

describe("f (format)", () => {
  // The fixtures' legalities: Sol Ring is banned in Legacy, Duel Commander, Oathbreaker
  // and tlr, and restricted in Vintage; the tokens are legal nowhere.
  const NOT_TOKENS = [
    "Bloom Tender",
    "Cloud Sprite",
    EMERITUS,
    "Jace, the Mind Sculptor",
    "Pestilence Demon",
    "Plains",
    "Sol Ring",
  ];
  const withoutSolRing = NOT_TOKENS.filter((name) => name !== "Sol Ring");

  it("finds cards legal in the format, whatever its capitals", async () => {
    expect(await names("f:modern")).toEqual(withoutSolRing);
    expect(await names("format=MODERN")).toEqual(withoutSolRing);
    expect(await names("f:pauper")).toEqual(["Cloud Sprite", "Plains"]);
    expect(await names("f:standard")).toEqual(["Bloom Tender", EMERITUS, "Plains"]);
    expect(await names("f:commander")).toEqual(NOT_TOKENS);
    expect(await names("f:legacy")).toEqual(withoutSolRing);
  });

  it("takes every format in Scryfall's card data, tlr included", async () => {
    expect(await names("f:tlr")).toEqual(["Bloom Tender", "Cloud Sprite", EMERITUS, "Plains"]);
    expect(await names("f:paupercommander")).toEqual(["Cloud Sprite", "Plains"]);
    expect(await names("f:penny")).toEqual([
      "Bloom Tender",
      "Cloud Sprite",
      "Pestilence Demon",
      "Plains",
    ]);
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
    // Scryfall: !"Sol Ring" f:vintage finds Sol Ring (Oct 30, 2026).
    expect(await names("f:vintage")).toEqual(NOT_TOKENS);
  });

  it("takes Scryfall's shortcuts for formats", async () => {
    // Measured on Scryfall, Oct 30, 2026 (research note §2): each gives the same count
    // as the format it stands for.
    expect(await names("f:edh")).toEqual(NOT_TOKENS);
    expect(await names("f:c")).toEqual(NOT_TOKENS);
    expect(await names("f:dc")).toEqual(withoutSolRing);
    expect(await names("f:pd")).toEqual(await names("f:penny"));
    expect(await names("f:s")).toEqual(["Bloom Tender", EMERITUS, "Plains"]);
    expect(await names("f:t2")).toEqual(["Bloom Tender", EMERITUS, "Plains"]);
    expect(await names("f:m")).toEqual(withoutSolRing);
    expect(await names("f:l")).toEqual(withoutSolRing);
    expect(await names("f:v")).toEqual(NOT_TOKENS);
    expect(await names("f:1")).toEqual(NOT_TOKENS);
    expect(await names("f:p")).toEqual(["Cloud Sprite", "Plains"]);
    expect(await names("f:pdh")).toEqual(["Cloud Sprite", "Plains"]);
    // Shortcuts no 2017 list names, found by trying every one- and two-letter value.
    expect(await names("f:1.5")).toEqual(withoutSolRing);
    expect(await names("f:ch")).toEqual(NOT_TOKENS);
    expect(await names("f:ok")).toEqual(withoutSolRing);
    expect(await names("f:ex")).toEqual(["Bloom Tender", EMERITUS, "Plains"]);
  });

  it("takes legal: as f:", async () => {
    // Scryfall: t:pest legal:modern and legal=modern give the 7 cards f:modern does,
    // legal:edh and legal:m read the shortcuts, !"Sol Ring" legal:vintage finds the
    // restricted Sol Ring, and legal:xyz warns "Unknown game format “xyz”"; legality:
    // and legalities: are unknown (Nov 23, 2026).
    expect(await names("legal:modern")).toEqual(withoutSolRing);
    expect(await names("legal=MODERN")).toEqual(withoutSolRing);
    expect(await names("legal:edh")).toEqual(NOT_TOKENS);
    expect(await names("legal:vintage")).toEqual(NOT_TOKENS);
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
    // f!=modern and f>modern find nothing; f:/modern/ is ignored (Oct 30, 2026).
    await expectIgnored("f:zzz", 'unknown value "zzz" for f:');
    await expectIgnored("f:extended", 'unknown value "extended" for f:');
    await expectNameSearch("f!=modern", "f=modern");
    await expectIgnored("f:/modern/", "f: takes no pattern");
  });
});

describe("banned and restricted", () => {
  it("find cards banned or restricted in the format, by any of its spellings", async () => {
    expect(await names("banned:legacy")).toEqual(["Sol Ring"]);
    expect(await names("banned:l")).toEqual(["Sol Ring"]);
    expect(await names("banned:tlr")).toEqual(["Sol Ring"]);
    expect(await names("banned:vintage")).toEqual([]);
    expect(await names("restricted:vintage")).toEqual(["Sol Ring"]);
    // Scryfall: restricted:1 finds the 52 cards restricted:vintage does (Oct 30, 2026).
    expect(await names("restricted=1")).toEqual(["Sol Ring"]);
    expect(await names("restricted:legacy")).toEqual([]);
  });

  it("ignore an unknown format, another comparison or a pattern, with a warning", async () => {
    // Scryfall: `t:pest banned:zzz` warns "Unknown constructed format “zzz”" (Oct 30, 2026).
    await expectIgnored("banned:zzz", 'unknown value "zzz" for banned:');
    await expectIgnored("restricted:zzz", 'unknown value "zzz" for restricted:');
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
    expect(await names("game=mtgo")).toEqual([
      "Bloom Tender",
      "Cloud Sprite",
      "Jace, the Mind Sculptor",
      "Pestilence Demon",
      "Plains",
      "Sol Ring",
    ]);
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
    // Scryfall: game:astral and game:sega find nothing, with no warning (Oct 30, 2026).
    expect(await names("game:astral")).toEqual([]);
    expect(await names("game:sega")).toEqual([]);
    expect((await find("game:sega")).warnings).toEqual([]);
  });

  it("searches a name for another comparison and warns on an unknown game or a pattern", async () => {
    // Scryfall: `t:pest game:zzz` warns "Unknown game `zzz`" (Oct 30, 2026).
    await expectIgnored("game:zzz", 'unknown value "zzz" for game:');
    await expectNameSearch("game!=arena", "game=arena");
    await expectIgnored("game:/arena/", "game: takes no pattern");
  });
});
