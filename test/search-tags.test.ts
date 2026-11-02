import { describe, expect, it } from "vitest";
import { everyPrinting, expectIgnored, find, names, searchData } from "./search-data";
import { searchLines, testTags } from "./search-fixtures";

// Function tags (#117; decisions 57 and 63), as Scryfall matches them (research notes
// scryfall-tags.md §8 and scryfall-search.md §2): a tag found by its slug finds the
// cards it tags, through their oracle IDs. The test tag tree is testTags.

searchData({ printings: searchLines, tags: testTags, control: "Wasteland" });

describe("otag", () => {
  it("finds the cards a function tag tags, on every printing", async () => {
    expect(await names("otag:burn")).toEqual(["Fire // Ice", "Lightning Bolt", "Shock"]);
    expect(await everyPrinting("otag:burn")).toEqual([
      "Fire // Ice dmr 215",
      "Lightning Bolt lea 161",
      "Lightning Bolt m11 149",
      "Shock m21 159",
    ]);
  });

  it("is function: and oracletag: too, with : or =", async () => {
    // Scryfall: otag:, function:, oracletag: and otag= each find 12 cards for
    // pseudo-dethrone (Nov 2, 2026).
    for (const text of ["function:burn", "oracletag:burn", "otag=burn", "OTAG:burn"]) {
      expect(await names(text), text).toEqual(["Fire // Ice", "Lightning Bolt", "Shock"]);
    }
  });

  it("finds only the tags it names, not the art tag of that slug", async () => {
    // Abrupt Decay is tagged removal, burn's parent; Boltwing Marauder art:burn.
    expect(await names("otag:flashback-burn")).toEqual(["Firebolt"]);
    expect(await names("otag:removal")).toEqual(["Abrupt Decay"]);
  });

  it("ignores a tag name we don't have, with a warning", async () => {
    // Scryfall: `t:pest or otag:zzz-no-such-tag` finds the 8 Pests, with no warning
    // (Nov 2, 2026).
    await expectIgnored("otag:zzz-no-such-tag", 'no function tag is named "zzz-no-such-tag"');
    await expectIgnored("otag:mammal", 'no function tag is named "mammal"');
  });

  it("finds nothing for a tag with no taggings, with no warning", async () => {
    // Scryfall: otag:typal-eye finds nothing, with no warning (Nov 2, 2026).
    const result = await find("otag:typal-eye");
    expect(result.cards).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("finds every other card with a minus sign", async () => {
    const every = await names("-is:contentwarning");
    const burn = ["Fire // Ice", "Lightning Bolt", "Shock"];
    expect(await names("-otag:burn")).toEqual(every.filter((name) => !burn.includes(name)));
    expect(await names("-otag:typal-eye")).toEqual(every);
  });

  it("takes no other comparison and no pattern", async () => {
    // Scryfall: otag!=, otag> and otag< find nothing, with no warning; otag:/dethrone/
    // is ignored, "Unknown regular expression keyword “otag”" (Nov 2, 2026).
    await expectIgnored("otag!=burn", 'function: takes only ":", "="');
    await expectIgnored("otag:/burn/", "function: takes no pattern");
  });
});
