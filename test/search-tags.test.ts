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

// Tag names (#120): a tag is found by its slug, label or any alias, compared after
// lower-casing, dropping accents and removing everything but letters and digits.
describe("tag names", () => {
  it("finds a tag by its slug, label or alias, without capitals, accents or punctuation", async () => {
    // Scryfall: otag:"modal-1/3", otag:modal13 and otag:charm find 115 cards each;
    // otag:"dethrone effect", otag:Pseudo_Dethrone and otag:pseudodethrone 12 each
    // (Nov 2, 2026).
    for (const text of ["otag:charm", 'otag:"modal-1/3"', "otag:modal13", "otag:CHARM"]) {
      expect(await names(text), text).toEqual(["Fire // Ice"]);
    }
    for (const text of [
      "otag:ninjutsu-matters",
      'otag:"ninjútsu matters"',
      "otag:NinjutsuMatters",
      "otag:ninjutsu_matters",
      "otag:忍術",
    ]) {
      expect(await names(text), text).toEqual(["Agents of HYDRA"]);
    }
  });

  it("finds a tag by its label or alias even with no taggings of its own", async () => {
    // Scryfall: otag:SacrificeMatters, otag:"sacrifice matters" and otag:"thank you for
    // your sacrifice" find 136 cards each (Nov 2, 2026), all through its child tags.
    for (const text of [
      'otag:"sacrifice matters"',
      "otag:SacrificeMatters",
      'otag:"thank you for your sacrifice"',
      "otag:synergy_sacrifice",
    ]) {
      expect((await find(text)).warnings, text).toEqual([]);
    }
  });

  it("matches the whole name, not part of it", async () => {
    // Scryfall: otag:pseudo-dethron finds nothing (Nov 2, 2026).
    await expectIgnored("otag:charms", 'no function tag is named "charms"');
    await expectIgnored("otag:modal", 'no function tag is named "modal"');
    await expectIgnored('otag:"-"', 'no function tag is named "-"');
  });

  it("finds no art tag by its name", async () => {
    // Scryfall: otag:doppelganger and otag:絶対領域 find nothing, art:doppelganger 104
    // cards (Nov 2, 2026).
    await expectIgnored("otag:doppelganger", 'no function tag is named "doppelganger"');
    await expectIgnored("otag:doppelgänger", 'no function tag is named "doppelgänger"');
    await expectIgnored("otag:絶対領域", 'no function tag is named "絶対領域"');
    await expectIgnored("otag:chipmunk", 'no function tag is named "chipmunk"');
  });
});
