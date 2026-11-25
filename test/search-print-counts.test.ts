import { describe, expect, it } from "vitest";
import { database, expectIgnored, names, searchData } from "./search-data";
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
    // Scryfall: !"Shivan Dragon" prints=53 and paperprints=49, and !"Lightning Bolt"
    // paperprints=69, each its printings but variations; !"Whiteout" prints=3 and
    // paperprints=2 (Nov 2, 2026).
    expect(await names("prints=17")).toEqual([SHIVAN]);
    expect(await names("prints:17")).toEqual([SHIVAN]);
    expect(await names("paperprints=13")).toEqual([SHIVAN]);
    expect(await names("paperprints:13")).toEqual([SHIVAN]);
    expect(await names("prints>3")).toEqual([SHIVAN]);
    expect(await names("prints>=3")).toEqual([SHIVAN, WHITEOUT]);
    expect(await names("paperprints>=3")).toEqual([SHIVAN]);
    expect(await names("prints<2")).toEqual([HAG]);
    expect(await names("prints<=2")).toEqual([ACID_RAIN, HAG, LANDING, HATEBLADE]);
    expect(await names("prints!=2")).toEqual([HAG, SHIVAN, WHITEOUT]);
    expect(await names("paperprints>1.5 paperprints<2.5")).toEqual([LANDING, HATEBLADE, WHITEOUT]);
    // One printing of Shivan Dragon is enough to find it.
    expect(await names("prints=17 s:lea")).toEqual([SHIVAN]);
    expect(await names("paperprints=13 s:lea")).toEqual([SHIVAN]);
  });

  it("count digital-only printings in prints, and in paperprints those in a paper set", async () => {
    // Scryfall: !"Acid Rain" prints=2 and paperprints=1, its me4 36 on Magic Online
    // alone; !"Mardu Hateblade" paperprints=2, its ktk 16y on Arena alone but in Khans
    // of Tarkir (Nov 2, 2026).
    expect(await names("prints=2")).toEqual([ACID_RAIN, LANDING, HATEBLADE]);
    expect(await names("paperprints=2")).toEqual([LANDING, HATEBLADE, WHITEOUT]);
    expect(await names("paperprints=1")).toEqual([ACID_RAIN, HAG]);
  });

  it("leave out variations and missing printings", async () => {
    // Scryfall: !"Shivan Dragon" paperprints=49 though it lists 50 paper printings,
    // 5ed 267† a variation; !"Reality Ripple" paperprints=1, with a variation of its
    // own; !"Grafted Identity" prints=6 and !Vizzerdrix prints=6, each with digital-only
    // variations as well (Nov 2, 2026). A printing Scryfall no longer lists isn't
    // searched (decision 77).
    expect(await names("prints=18")).toEqual([]);
    expect(await names('!"Brine Hag" prints=1')).toEqual([HAG]);
    await markMissing(database, [historyId("sld", "7180")]);
    expect(await names("prints=16")).toEqual([SHIVAN]);
    expect(await names("paperprints=12")).toEqual([SHIVAN]);
  });

  it("means not with a minus sign", async () => {
    expect(await names("-prints>1")).toEqual([HAG]);
    expect(await names("-paperprints=2")).toEqual([ACID_RAIN, HAG, SHIVAN]);
  });
});

describe("sets and papersets", () => {
  it("count the sets a card was printed in, sets digital ones too", async () => {
    // Scryfall: !"Shivan Dragon" sets=41 and papersets=38, !"Acid Rain" sets=2,
    // !"Mardu Hateblade" sets=1, !"Sol Ring" papersets=72 and !"Lightning Bolt"
    // papersets=42 (Nov 2, 2026).
    expect(await names("sets=14")).toEqual([SHIVAN]);
    expect(await names("papersets=11")).toEqual([SHIVAN]);
    expect(await names("sets<11")).toEqual([ACID_RAIN, HAG, LANDING, HATEBLADE, WHITEOUT]);
    expect(await names("sets=1")).toEqual([HAG, HATEBLADE]);
    expect(await names("papersets=1")).toEqual([ACID_RAIN, HAG, HATEBLADE]);
    expect(await names("-sets=1")).toEqual([ACID_RAIN, LANDING, SHIVAN, WHITEOUT]);
    expect(await names("-papersets=1")).toEqual([LANDING, SHIVAN, WHITEOUT]);
  });
});

describe("illustrations", () => {
  it("counts a card's artworks, variations' included", async () => {
    // Scryfall: !"Sol Ring" illustrations=75 and !"Reality Ripple" illustrations=2,
    // its variation's art its own (Nov 2, 2026).
    expect(await names("illustrations=6")).toEqual([SHIVAN]);
    expect(await names("illustrations>1")).toEqual([SHIVAN]);
    expect(await names("illustrations=1")).toEqual([ACID_RAIN, HAG, LANDING, HATEBLADE, WHITEOUT]);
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

// Scryfall compares a card's count with a stat or the mana value (Nov 24, 2026):
// t:creature date<2026-11-01 prints>tou gives 6,012 cards, prints<tou 8,803, sets>tou
// 4,581, illustrations>tou 1,482 and prints>mv 4,414; !"Delver of Secrets" (1/1, back
// 3/2) is found by prints>pow, not by prints<pow.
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
    // Scryfall: !"Signal Pest" pow=0e finds it, and pow=0q doesn't; prints, sets,
    // paperprints, papersets and illustrations split the same way (Oct 30, 2026).
    // The cards counted once whose name holds an "e": not Acid Rain.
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
    // Scryfall: t:pest prints:abc is ignored ("Unknown keyword “prints”"), as are
    // !"Sol Ring" prints=+1 and t:pest prints:/1/; prints>=+1 finds nothing (Oct 30 and
    // Nov 2, 2026).
    for (const word of WORDS) {
      await expectIgnored(`${word}:abc`, `${word}: "abc" isn't a number or a stat`);
      await expectIgnored(`${word}=+1`, `${word}: "+1" has a plus sign`);
      await expectIgnored(`${word}:/1/`, `${word}: takes no pattern`);
      expect(await names(`${word}>=+1`), word).toEqual([]);
    }
  });
});
