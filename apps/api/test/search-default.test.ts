import { describe, expect, it } from "vitest";
import { syntheticId } from "./scryfall-fixtures";
import { database, namesWithExtras as names, searchData } from "./search-data";
import { defaultLines, defaultSetLines, editedLine, loadPrintings } from "./search-fixtures";

// is:default and is:atypical (#95, part of #43), as Scryfall matches them (research note
// §2, "Default and atypical printings"). Each fixture printing is a different card,
// and Scryfall's answer for each was checked against its is:atypical list (defaultLines).

searchData({ sets: defaultSetLines, printings: defaultLines, control: "Grizzly Bears" });
// Each search here shows the extras too (#98): the expected lists count tokens and the like.

const DEFAULT = [
  ...["Applejack", "Arcane Denial", "Deadly Dispute", "Grizzly Bears", "Mox Opal"],
  ...["Pearl Collector", "Spot, Felis catus", "Swamp", "Treasure"],
];

const ATYPICAL = [
  ...["Auspicious Aquarium", "Captain America, Living Legend", "Captain Kathryn Janeway"],
  ...["Dust to Dust", "Elspeth, Storm Slayer", "Flickering Hound", "Flumph", "Goblin"],
  ...["Grievous Wound", "Jhoira, Weatherlight Captain", "Konstrari Charm"],
  ...["Merfolk Thaumaturgist", "Mox Jasper", "Nyota Uhura, Communications"],
  ...["Phoenix Fleet Airship", "Running Is Useless", "Shrine", "Snapping Voidcraw"],
  ...["Spell Pierce", "Spirit", "Super-Duper Lost", "Thoughtcast", "Topsy Turvy"],
  ...["Urza, Chief Artificer", "Yennett, Cryptic Sovereign"],
];

describe("is:default and is:atypical", () => {
  it("count an etched-only printing with a special finish, and nothing else atypical, as atypical", async () => {
    // Made up: no real etched-only printing has a special finish other than thick and meets
    // every other criterion. Mox Opal sld 1072, given a ripple foil.
    const opal = defaultLines.find((line) => line.includes('"name": "Mox Opal"'))!;
    const rippleOpal = editedLine(opal, 1, {
      name: "Rippling Opal",
      oracle_id: syntheticId(300),
      promo_types: ["ripplefoil"],
    });
    await loadPrintings(database, [rippleOpal]);
    expect(await names('!"Rippling Opal" is:atypical')).toEqual(["Rippling Opal"]);
    expect(await names('!"Rippling Opal" is:default')).toEqual([]);
  });

  it("take Scryfall's other names for them", async () => {
    // Scryfall: is:typical, normal, traditional and baseline give is:default's 79,615, and
    // is:nondefault, abnormal and nontraditional is:atypical's 30,964.
    for (const word of ["typical", "normal", "traditional", "baseline", "default"]) {
      expect(await names(`is:${word}`), word).toEqual(DEFAULT);
    }
    for (const word of ["nondefault", "abnormal", "nontraditional", "atypical"]) {
      expect(await names(`is:${word}`), word).toEqual(ATYPICAL);
    }
  });

  it("make is:atypical exactly -is:default, and read has: as is:", async () => {
    // Scryfall: is:default is:atypical and -is:default -is:atypical find nothing, and
    // not:default gives is:atypical's 30,964, not:atypical is:default's 79,615.
    // Scryfall: has:default gives 79,615 and has:atypical 30,964.
    for (const text of ["-is:default", "not:default", "has:atypical"]) {
      expect(await names(text), text).toEqual(ATYPICAL);
    }
    for (const text of ["-is:atypical", "not:atypical", "has:default"]) {
      expect(await names(text), text).toEqual(DEFAULT);
    }
    for (const text of ["is:default is:atypical", "-is:default -is:atypical"]) {
      expect(await names(text), text).toEqual([]);
    }
  });
});
