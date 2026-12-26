import { describe, expect, it } from "vitest";
import { expectIgnored, expectNames, names, searchData } from "./search-data";
import {
  ACID_RAIN,
  digitalHistoryLines,
  digitalHistorySetLines,
  HAG,
  HATEBLADE,
  historyDigitalLines,
  historyLines,
  LANDING,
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
});

describe("illustrations", () => {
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
});

describe("every print-count word", () => {
  const WORDS = ["prints", "sets", "paperprints", "papersets", "illustrations"];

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
