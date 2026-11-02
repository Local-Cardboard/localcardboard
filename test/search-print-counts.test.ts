import { describe, expect, it } from "vitest";
import { database, expectIgnored, names, searchData } from "./search-data";
import { historyId, historyLines, markMissing } from "./search-fixtures";

// The print-count words, prints, sets, paperprints, papersets and illustrations (#123),
// as Scryfall counts a card's printings (research note §2, "Print counts"). Each count
// is worked out by hand from the history fixtures (historyLines): Shivan Dragon has 14
// printings in 11 sets, one a variation, with 6 artworks; Legion's Landing 2 printings
// sharing a front face's art; Whiteout 2, one with no art; Brine Hag 1.

searchData({ printings: historyLines, control: "Brine Hag" });

const SHIVAN = "Shivan Dragon";
const LANDING = "Legion's Landing // Adanto, the First Fort";
const WHITEOUT = "Whiteout";
const HAG = "Brine Hag";

describe("prints and paperprints", () => {
  it("count a card's printings, whatever else the search matches", async () => {
    // Scryfall: !"Shivan Dragon" paperprints=49 and !"Lightning Bolt" paperprints=69,
    // each its printings but variations; !"Whiteout" paperprints=2 (Nov 2, 2026).
    for (const word of ["prints", "paperprints"]) {
      expect(await names(`${word}=13`), word).toEqual([SHIVAN]);
      expect(await names(`${word}:13`), word).toEqual([SHIVAN]);
      expect(await names(`${word}>2`), word).toEqual([SHIVAN]);
      expect(await names(`${word}>=2`), word).toEqual([LANDING, SHIVAN, WHITEOUT]);
      expect(await names(`${word}<2`), word).toEqual([HAG]);
      expect(await names(`${word}<=2`), word).toEqual([HAG, LANDING, WHITEOUT]);
      expect(await names(`${word}!=2`), word).toEqual([HAG, SHIVAN]);
      expect(await names(`${word}>1.5 ${word}<2.5`), word).toEqual([LANDING, WHITEOUT]);
      // One printing of Shivan Dragon is enough to find it.
      expect(await names(`${word}=13 s:lea`), word).toEqual([SHIVAN]);
    }
  });

  it("leave out variations and missing printings", async () => {
    // Scryfall: !"Shivan Dragon" paperprints=49 though it lists 50 paper printings,
    // 5ed 267† a variation; !"Reality Ripple" paperprints=1, with a variation of its
    // own (Nov 2, 2026). A printing Scryfall no longer lists isn't searched (decision 77).
    expect(await names("prints=14")).toEqual([]);
    await markMissing(database, [historyId("sld", "7180")]);
    expect(await names("prints=12")).toEqual([SHIVAN]);
  });

  it("means not with a minus sign", async () => {
    expect(await names("-prints>1")).toEqual([HAG]);
    expect(await names("-paperprints=2")).toEqual([HAG, SHIVAN]);
  });
});

describe("sets and papersets", () => {
  it("count the sets a card was printed in", async () => {
    // Scryfall: !"Sol Ring" papersets=72 and !"Lightning Bolt" papersets=42 (Nov 2, 2026).
    for (const word of ["sets", "papersets"]) {
      expect(await names(`${word}=11`), word).toEqual([SHIVAN]);
      expect(await names(`${word}<11`), word).toEqual([HAG, LANDING, WHITEOUT]);
      expect(await names(`${word}=1`), word).toEqual([HAG]);
      expect(await names(`-${word}=1`), word).toEqual([LANDING, SHIVAN, WHITEOUT]);
    }
  });
});

describe("illustrations", () => {
  it("counts a card's artworks, variations' included", async () => {
    // Scryfall: !"Sol Ring" illustrations=75 and !"Reality Ripple" illustrations=2,
    // its variation's art its own (Nov 2, 2026).
    expect(await names("illustrations=6")).toEqual([SHIVAN]);
    expect(await names("illustrations>1")).toEqual([SHIVAN]);
    expect(await names("illustrations=1")).toEqual([HAG, LANDING, WHITEOUT]);
    expect(await names("-illustrations=1")).toEqual([SHIVAN]);
  });

  it("counts a two-faced printing's art by its front face", async () => {
    // Scryfall: !"Legion's Landing" illustrations=1, though pxtc 22's back face has
    // art of its own; !"Treasure Map" illustrations=2 (Nov 2, 2026).
    expect(await names(`!"Legion's Landing" illustrations=1`)).toEqual([LANDING]);
    expect(await names(`!"Legion's Landing" illustrations=2`)).toEqual([]);
  });

  it("leaves out a printing with no art", async () => {
    // Scryfall: !"Whiteout" illustrations=1, mb2 77 having no art (Nov 2, 2026).
    expect(await names("!Whiteout illustrations=1")).toEqual([WHITEOUT]);
    expect(await names("!Whiteout illustrations=2")).toEqual([]);
  });

  it("leaves out missing printings", async () => {
    await markMissing(database, [historyId("sld", "7180")]);
    expect(await names("illustrations=5")).toEqual([SHIVAN]);
  });
});

describe("every print-count word", () => {
  const WORDS = ["prints", "sets", "paperprints", "papersets", "illustrations"];

  it("splits a value where its number ends", async () => {
    // Scryfall: !"Signal Pest" pow=0e finds it, and pow=0q doesn't; prints, sets,
    // paperprints, papersets and illustrations split the same way (Oct 30, 2026).
    for (const word of WORDS) {
      const once = word === "illustrations" ? [HAG, LANDING, WHITEOUT] : [HAG];
      expect(await names(`${word}=1e`), word).toEqual(once);
      expect(await names(`${word}=1q`), word).toEqual([]);
    }
  });

  it("ignores a value that isn't a number, a plus sign, and a pattern", async () => {
    // Scryfall: t:pest prints:abc is ignored ("Unknown keyword “prints”"), as are
    // !"Sol Ring" prints=+1 and t:pest prints:/1/; prints>=+1 finds nothing (Oct 30 and
    // Nov 2, 2026).
    for (const word of WORDS) {
      await expectIgnored(`${word}:abc`, `${word}: "abc" isn't a number`);
      await expectIgnored(`${word}=+1`, `${word}: "+1" has a plus sign`);
      await expectIgnored(`${word}:/1/`, `${word}: takes no pattern`);
      expect(await names(`${word}>=+1`), word).toEqual([]);
    }
  });
});
