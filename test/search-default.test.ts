import { describe, expect, it } from "vitest";
import { namesWithExtras as names, searchData } from "./search-data";
import { defaultLines, defaultSetLines } from "./search-fixtures";

// is:default and is:atypical (#95, part of #43), as Scryfall matches them (research note
// §2, "Default and atypical printings"). Each fixture printing is a different card,
// and Scryfall's answer for each was checked against its is:atypical list (Oct 30,
// 2026; defaultLines).

searchData({ sets: defaultSetLines, printings: defaultLines, control: "Grizzly Bears" });
// Each search here shows the extras too (#98): the expected lists count tokens and the like.

const DEFAULT = ["Applejack", "Grizzly Bears", "Pearl Collector", "Spot, Felis catus", "Swamp"];

const ATYPICAL = [
  "Auspicious Aquarium",
  "Captain America, Living Legend",
  "Captain Kathryn Janeway",
  "Dust to Dust",
  "Elspeth, Storm Slayer",
  "Flickering Hound",
  "Goblin",
  "Grievous Wound",
  "Jhoira, Weatherlight Captain",
  "Konstrari Charm",
  "Merfolk Thaumaturgist",
  "Mox Jasper",
  "Nyota Uhura, Communications",
  "Phoenix Fleet Airship",
  "Running Is Useless",
  "Spell Pierce",
  "Super-Duper Lost",
  "Thoughtcast",
  "Urza, Chief Artificer",
];

describe("is:default and is:atypical", () => {
  it("match the printings with a traditional frame, border and finish, and only those", async () => {
    // Scryfall, with game:paper, --unique prints --extras: is:default 79,615 printings,
    // is:atypical 30,964 (Oct 30, 2026).
    expect(await names("is:default")).toEqual(DEFAULT);
    expect(await names("is:atypical")).toEqual(ATYPICAL);
  });

  it("take Scryfall's other names for them", async () => {
    // Scryfall: is:typical, normal, traditional and baseline give is:default's 79,615,
    // and is:nondefault, abnormal and nontraditional is:atypical's 30,964 (Oct 30, 2026).
    for (const word of ["typical", "normal", "traditional", "baseline"]) {
      expect(await names(`is:${word}`), word).toEqual(DEFAULT);
    }
    for (const word of ["nondefault", "abnormal", "nontraditional"]) {
      expect(await names(`is:${word}`), word).toEqual(ATYPICAL);
    }
  });

  it("make is:atypical exactly -is:default", async () => {
    // Scryfall: is:default is:atypical and -is:default -is:atypical find nothing, and
    // not:default gives is:atypical's 30,964, not:atypical is:default's 79,615 (Oct 30,
    // 2026).
    expect(await names("-is:default")).toEqual(ATYPICAL);
    expect(await names("not:default")).toEqual(ATYPICAL);
    expect(await names("-is:atypical")).toEqual(DEFAULT);
    expect(await names("not:atypical")).toEqual(DEFAULT);
    expect(await names("is:default is:atypical")).toEqual([]);
    expect(await names("-is:default -is:atypical")).toEqual([]);
  });

  it("read has: as is:", async () => {
    // Scryfall: has:default gives 79,615 and has:atypical 30,964 (Oct 30, 2026).
    expect(await names("has:default")).toEqual(DEFAULT);
    expect(await names("has:atypical")).toEqual(ATYPICAL);
  });
});
