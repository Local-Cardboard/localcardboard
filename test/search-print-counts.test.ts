import { describe, expect, it } from "vitest";
import { database, expectIgnored, expectNames, names, searchData } from "./search-data";
import {
  ACID_RAIN,
  digitalHistoryLines,
  digitalHistorySetLines,
  HAG,
  HATEBLADE,
  historyDigitalLines,
  historyId,
  historyLines,
  LANDING,
  markMissing,
  SHIVAN,
  WHITEOUT,
} from "./search-fixtures";

// The print-count words, prints, sets, paperprints, papersets and illustrations (#123),
// as Scryfall counts a card's printings (research note §2, "Print counts"). Each count
// is worked out by hand from the history fixtures (historyLines): Shivan Dragon has 14
// paper printings in 11 sets, one a variation, with 6 artworks, and 4 digital-only ones
// in 3 sets more; Legion's Landing 2 printings sharing a front face's art; Whiteout 2,
// one with no art, and 1 digital-only in a set more; Brine Hag 1, and a digital-only
// variation. And (#166) Mardu Hateblade, 1 paper printing and 1 digital-only in its set,
// ktk, a paper set; Acid Rain, 1 paper printing and 1 digital-only in a digital set.

searchData({
  sets: digitalHistorySetLines,
  printings: [...historyLines, ...digitalHistoryLines],
  digitalPrintings: historyDigitalLines,
  control: HAG,
});

describe("prints and paperprints", () => {
  it("count a card's printings, whatever else the search matches", async () => {
    // As on Scryfall, each its printings but variations.
    await expectNames(
      ["prints=17", "prints:17", "paperprints=13", "paperprints:13", "prints>3"],
      [SHIVAN],
    );
    expect(await names("prints>=3")).toEqual([SHIVAN, WHITEOUT]);
    expect(await names("paperprints>=3")).toEqual([SHIVAN]);
    expect(await names("prints<2")).toEqual([HAG]);
    expect(await names("prints<=2")).toEqual([ACID_RAIN, HAG, LANDING, HATEBLADE]);
    expect(await names("prints!=2")).toEqual([HAG, SHIVAN, WHITEOUT]);
    expect(await names("paperprints>1.5 paperprints<2.5")).toEqual([LANDING, HATEBLADE, WHITEOUT]);
    // One printing of Shivan Dragon is enough to find it.
    await expectNames(["prints=17 s:lea", "paperprints=13 s:lea"], [SHIVAN]);
  });

  it("count digital-only printings in prints, and in paperprints those in a paper set", async () => {
    // As on Scryfall: Acid Rain's me4 36 is on Magic Online alone, and Mardu Hateblade's
    // ktk 16y on Arena alone but in Khans of Tarkir.
    expect(await names("prints=2")).toEqual([ACID_RAIN, LANDING, HATEBLADE]);
    expect(await names("paperprints=2")).toEqual([LANDING, HATEBLADE, WHITEOUT]);
    expect(await names("paperprints=1")).toEqual([ACID_RAIN, HAG]);
  });

  it("leave out variations and missing printings", async () => {
    // As on Scryfall, digital-only variations too. A printing Scryfall no longer lists
    // isn't searched (decision 33).
    expect(await names("prints=18")).toEqual([]);
    expect(await names('!"Brine Hag" prints=1')).toEqual([HAG]);
    await markMissing(database, [historyId("sld", "7180")]);
    await expectNames(["prints=16", "paperprints=12"], [SHIVAN]);
  });

  it("means not with a minus sign", async () => {
    expect(await names("-prints>1")).toEqual([HAG]);
    expect(await names("-paperprints=2")).toEqual([ACID_RAIN, HAG, SHIVAN]);
  });
});

describe("sets and papersets", () => {
  it("count the sets a card was printed in, sets digital ones too", async () => {
    // As on Scryfall.
    await expectNames(["sets=14", "papersets=11"], [SHIVAN]);
    expect(await names("sets<11")).toEqual([ACID_RAIN, HAG, LANDING, HATEBLADE, WHITEOUT]);
    expect(await names("sets=1")).toEqual([HAG, HATEBLADE]);
    expect(await names("papersets=1")).toEqual([ACID_RAIN, HAG, HATEBLADE]);
    expect(await names("-sets=1")).toEqual([ACID_RAIN, LANDING, SHIVAN, WHITEOUT]);
    expect(await names("-papersets=1")).toEqual([LANDING, SHIVAN, WHITEOUT]);
  });
});

describe("illustrations", () => {
  it("counts a card's artworks, variations' included", async () => {
    // As on Scryfall.
    await expectNames(["illustrations=6", "illustrations>1", "-illustrations=1"], [SHIVAN]);
    expect(await names("illustrations=1")).toEqual([ACID_RAIN, HAG, LANDING, HATEBLADE, WHITEOUT]);
  });

  it("counts a two-faced printing's art by its front face", async () => {
    // As on Scryfall, though pxtc 22's back face has art of its own.
    expect(await names(`!"Legion's Landing" illustrations=1`)).toEqual([LANDING]);
    expect(await names(`!"Legion's Landing" illustrations=2`)).toEqual([]);
  });

  it("leaves out a printing with no art", async () => {
    // As on Scryfall: mb2 77 has no art.
    expect(await names("!Whiteout illustrations=1")).toEqual([WHITEOUT]);
    expect(await names("!Whiteout illustrations=2")).toEqual([]);
  });

  it("leaves out missing printings", async () => {
    await markMissing(database, [historyId("sld", "7180")]);
    expect(await names("illustrations=5")).toEqual([SHIVAN]);
  });
});

// Scryfall compares a card's count with a stat or the mana value, each face's.
describe("against a stat", () => {
  // Shivan Dragon (5/5, mana value 6) has 17 printings, 13 in paper, in 14 sets, 11 in
  // paper, with 6 artworks; Mardu Hateblade (1/1, 1) 2 printings, 2 in paper, in 1 set,
  // with 1 artwork; Brine Hag (2/2, 4) 1 of each. Legion's Landing (1), Whiteout (2) and
  // Acid Rain (4) have no stats.
  it("compares the card's count with each face's stat", async () => {
    expect(await names("prints>tou")).toEqual([HATEBLADE, SHIVAN]);
    expect(await names("prints<toughness")).toEqual([HAG]);
    expect(await names("paperprints>POW")).toEqual([HATEBLADE, SHIVAN]);
    expect(await names("sets>tou")).toEqual([SHIVAN]);
    expect(await names("papersets=pow")).toEqual([HATEBLADE]);
    expect(await names("illustrations>=tou")).toEqual([HATEBLADE, SHIVAN]);
    expect(await names("illustrations<pt")).toEqual([HAG, HATEBLADE, SHIVAN]);
    expect(await names("prints>mv")).toEqual([LANDING, HATEBLADE, SHIVAN, WHITEOUT]);
    expect(await names("-prints>tou")).toEqual([ACID_RAIN, HAG, LANDING, WHITEOUT]);
  });

  it("compares each printing with its own stats", async () => {
    expect(await names("prints>tou s:lea")).toEqual([SHIVAN]);
    expect(await names("prints<tou s:lea")).toEqual([]);
  });
});

describe("every print-count word", () => {
  const WORDS = ["prints", "sets", "paperprints", "papersets", "illustrations"];

  it("splits a value where its number ends", async () => {
    // As on Scryfall. The cards counted once whose name holds an "e": not Acid Rain.
    const once: Record<string, string[]> = {
      prints: [HAG],
      sets: [HAG, HATEBLADE],
      paperprints: [HAG],
      papersets: [HAG, HATEBLADE],
      illustrations: [HAG, LANDING, HATEBLADE, WHITEOUT],
    };
    for (const word of WORDS) {
      expect(await names(`${word}=1e`), word).toEqual(once[word]);
      expect(await names(`${word}=1q`), word).toEqual([]);
    }
  });

  it("ignores a value that isn't a number, a plus sign, and a pattern", async () => {
    // As on Scryfall: "Unknown keyword “prints”".
    for (const word of WORDS) {
      await expectIgnored(`${word}:abc`, `${word}: "abc" isn't a number or a stat`);
      await expectIgnored(`${word}=+1`, `${word}: "+1" has a plus sign`);
      await expectIgnored(`${word}:/1/`, `${word}: takes no pattern`);
      expect(await names(`${word}>=+1`), word).toEqual([]);
    }
  });
});
