import { describe, expect, it } from "vitest";
import { syntheticId } from "./scryfall-fixtures";
import { database, namesWithExtras as names, searchData } from "./search-data";
import { defaultLines, defaultSetLines, editedLine, loadPrintings } from "./search-fixtures";

// is:default and is:atypical (#95, part of #43), as Scryfall matches them (research note
// §2, "Default and atypical printings"). Each fixture printing is a different card,
// and Scryfall's answer for each was checked against its is:atypical list (Oct 30,
// 2026; defaultLines).

searchData({ sets: defaultSetLines, printings: defaultLines, control: "Grizzly Bears" });
// Each search here shows the extras too (#98): the expected lists count tokens and the like.

const DEFAULT = [
  "Applejack",
  "Arcane Denial",
  "Deadly Dispute",
  "Grizzly Bears",
  "Mox Opal",
  "Pearl Collector",
  "Spot, Felis catus",
  "Swamp",
  "Treasure",
];

const ATYPICAL = [
  "Auspicious Aquarium",
  "Captain America, Living Legend",
  "Captain Kathryn Janeway",
  "Dust to Dust",
  "Elspeth, Storm Slayer",
  "Flickering Hound",
  "Flumph",
  "Goblin",
  "Grievous Wound",
  "Jhoira, Weatherlight Captain",
  "Konstrari Charm",
  "Merfolk Thaumaturgist",
  "Mox Jasper",
  "Nyota Uhura, Communications",
  "Phoenix Fleet Airship",
  "Running Is Useless",
  "Shrine",
  "Snapping Voidcraw",
  "Spell Pierce",
  "Spirit",
  "Super-Duper Lost",
  "Thoughtcast",
  "Topsy Turvy",
  "Urza, Chief Artificer",
  "Yennett, Cryptic Sovereign",
];

describe("is:default and is:atypical", () => {
  it("match the printings with a traditional frame, border and finish, and only those", async () => {
    // Scryfall, with game:paper, --unique prints --extras: is:default 79,615 printings,
    // is:atypical 30,964 (Oct 30, 2026).
    expect(await names("is:default")).toEqual(DEFAULT);
    expect(await names("is:atypical")).toEqual(ATYPICAL);
  });

  it("leave out the foil-only printings with a special finish, and upside-down cards", async () => {
    // Scryfall: is:default with is:embossed, is:rainbowfoil, is:thick or is:upsidedown
    // finds nothing; with is:ripplefoil it gives 283 and with is:plastic 6, none foil
    // only (is:default is:ripplefoil -is:nonfoil finds nothing); with is:dazzlefoil 6,
    // all foil only (Oct 31, 2026).
    expect(await names("is:atypical (s:pafr or s:mh3 or s:wmkm or s:und or s:sld)")).toEqual([
      "Flumph",
      "Shrine",
      "Snapping Voidcraw",
      "Spirit",
      "Topsy Turvy",
      "Yennett, Cryptic Sovereign",
    ]);
    expect(await names("is:default (s:m3c or s:wmom or s:sld)")).toEqual([
      "Applejack",
      "Arcane Denial",
      "Deadly Dispute",
      "Mox Opal",
      "Treasure",
    ]);
  });

  it("count an etched-only printing as default unless it has a special finish", async () => {
    // Scryfall: is:default is:etched -is:nonfoil -is:foil gives 3, Mox Opal, Mox
    // Tantalite and Sol Ring (sld 1072–1074), the only etched-only printings here that
    // meet every other criterion and aren't thick; is:atypical with is:thick gives 73
    // (Nov 1, 2026, game:paper).
    expect(await names("is:default (s:sld or s:brc)")).toContain("Mox Opal");
    expect(await names("is:atypical (s:sld or s:brc)")).toContain("Urza, Chief Artificer");
  });

  it("count an etched-only printing with a special finish, and nothing else atypical, as atypical", async () => {
    // Made up: no real etched-only printing has a special finish other than thick and
    // meets every other criterion (Nov 1, 2026). Mox Opal sld 1072, given a ripple foil.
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
