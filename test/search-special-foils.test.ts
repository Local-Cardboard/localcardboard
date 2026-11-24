import { describe, expect, it } from "vitest";
import { everyPrinting, find, others, searchData } from "./search-data";
import { specialFoilLines } from "./search-fixtures";

// Universes Beyond and the special foils (#92, part of #43), as Scryfall matches them
// (research note §2, "Universes Beyond and special foils"). Each expected list is
// worked out by hand from the fixture printings' Scryfall promo types
// (specialFoilLines).

searchData({ printings: specialFoilLines, control: "Grizzly Bears" });

const APRIL = "April O'Neil, Hacktivist tmt 292";
const SURGE_CRYPT = "Blood Crypt trk 489";
const CRYPT = "Blood Crypt trk 278";
const BONTU = "God-Eternal Bontu ps19 92";
const AERIALEPHANT = "Aerialephant unf 288";
const BEARS = "Grizzly Bears 10e 268";
const EVERY = [APRIL, SURGE_CRYPT, CRYPT, BONTU, AERIALEPHANT, BEARS].sort();

// What each is: word finds among the fixture printings.
const FOUND: Record<string, string[]> = {
  universesbeyond: [APRIL, CRYPT, SURGE_CRYPT].sort(),
  notuniversesbeyond: [AERIALEPHANT, BEARS, BONTU].sort(),
  glossy: [BONTU],
  surgefoil: [SURGE_CRYPT],
  galaxyfoil: [AERIALEPHANT],
  fracturefoil: [APRIL],
};

describe("Universes Beyond and the special foils", () => {
  it("match the printings with that promo type", async () => {
    for (const [word, found] of Object.entries(FOUND)) {
      expect(await everyPrinting(`is:${word}`), word).toEqual(found);
    }
  });

  it("read Scryfall's ub and notub as universesbeyond and notuniversesbeyond", async () => {
    // Scryfall: is:ub gives 12,459 and is:notub 98,120 with game:paper, as the long
    // words do (Oct 30, 2026).
    expect(await everyPrinting("is:ub")).toEqual(FOUND.universesbeyond);
    expect(await everyPrinting("is:notub")).toEqual(FOUND.notuniversesbeyond);
  });

  it("read Scryfall's other spellings, and a word with underscores or hyphens in it", async () => {
    // Scryfall: is:surge gives is:surgefoil's 1,853 cards, is:galaxy is:galaxyfoil's 283
    // and is:fracture is:fracturefoil's 70, each with a minus sign before its word
    // nothing; with t:dragon date<2026-11-01, is:surge_foil, is:surge-foil and
    // IS:SURGE-FOIL give is:surgefoil's 11 cards, and not:surge_foil -is:surgefoil's 467
    // (Nov 23, 2026).
    for (const text of ["is:surge", "is:surge_foil", "is:surge-foil", "IS:SURGE-FOIL"]) {
      expect(await everyPrinting(text), text).toEqual(FOUND.surgefoil);
    }
    expect(await everyPrinting("is:galaxy")).toEqual(FOUND.galaxyfoil);
    expect(await everyPrinting("is:fracture")).toEqual(FOUND.fracturefoil);
    expect(await everyPrinting("is:notuniverses-beyond")).toEqual(FOUND.notuniversesbeyond);
    expect(await everyPrinting("not:surge_foil")).toEqual(await everyPrinting("-is:surgefoil"));
  });

  it("end a word at a mark, reading the rest as more search text (#608)", async () => {
    // Scryfall: t:dragon date<2026-11-01 is:surgefoil., is:surgefoil—, is:surgefoil--,
    // has:surgefoil. and is=surgefoil. give is:surgefoil's 11 cards; -is:surgefoil. and
    // not:surgefoil-- -is:surgefoil's 467; is:surge.foil finds nothing; is:b.a.b is
    // ignored as is:b and gives .a.b's 7 (Nov 24, 2026).
    for (const text of [
      "is:surgefoil.",
      "is:surgefoil—",
      "is:surgefoil--",
      "has:surgefoil.",
      "is=surgefoil.",
    ]) {
      expect(await everyPrinting(text), text).toEqual(FOUND.surgefoil);
    }
    for (const text of ["-is:surgefoil.", "not:surgefoil--"]) {
      expect(await everyPrinting(text), text).toEqual(await everyPrinting("-is:surgefoil"));
    }
    expect(await everyPrinting("is:surge.foil")).toEqual([]);
    const cut = await find("is:b.a.b");
    expect(cut.warnings.map((warning) => warning.text)).toEqual(["is:b"]);
    expect(cut.cards.map((card) => card.name)).toEqual(
      (await find(".a.b")).cards.map((card) => card.name),
    );
  });

  it("read has: as is:", async () => {
    for (const [word, found] of Object.entries(FOUND)) {
      expect(await everyPrinting(`has:${word}`), word).toEqual(found);
    }
  });

  it("leave out a word's printings when negated", async () => {
    // Scryfall: not:surgefoil is:surgefoil finds nothing (Oct 30, 2026).
    for (const word of Object.keys(FOUND)) {
      expect(await everyPrinting(`-is:${word}`), word).toEqual(others(EVERY, ...FOUND[word]!));
      expect(await everyPrinting(`not:${word}`), word).toEqual(others(EVERY, ...FOUND[word]!));
    }
    expect(await everyPrinting("not:surgefoil is:surgefoil")).toEqual([]);
  });

  it("split every printing between universesbeyond and notuniversesbeyond", async () => {
    // Scryfall: is:notuniversesbeyond is:universesbeyond and -is:universesbeyond
    // -is:notuniversesbeyond find nothing (Oct 30, 2026).
    expect(await everyPrinting("is:universesbeyond or is:notuniversesbeyond")).toEqual(EVERY);
    expect(await everyPrinting("is:universesbeyond is:notuniversesbeyond")).toEqual([]);
    expect(await everyPrinting("-is:notuniversesbeyond")).toEqual(FOUND.universesbeyond);
  });
});
