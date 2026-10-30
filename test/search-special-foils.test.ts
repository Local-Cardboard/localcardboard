import { describe, expect, it } from "vitest";
import { find, searchData } from "./search-data";
import { specialFoilLines } from "./search-fixtures";

// Universes Beyond and the special foils (#92, part of #43), as Scryfall matches them
// (research note §2, "Universes Beyond and special foils"). Each expected list is
// worked out by hand from the fixture printings' Scryfall promo types
// (specialFoilLines).

searchData({ printings: specialFoilLines, control: "Grizzly Bears" });

const printings = specialFoilLines.map(
  (line) => JSON.parse(line) as { name: string; set: string; collector_number: string },
);

// Every fixture printing `text` finds, as "name set number": a search shows one printing
// a card, so this searches each fixture printing in turn.
async function everyPrinting(text: string): Promise<string[]> {
  const found = await Promise.all(
    printings.map(async (printing) =>
      (await find(`(${text}) s:${printing.set} cn:"${printing.collector_number}"`)).cards.map(
        (card) => `${card.name} ${card.printing.setCode} ${card.printing.collectorNumber}`,
      ),
    ),
  );
  return found.flat().sort();
}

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

  it("read has: as is:", async () => {
    for (const [word, found] of Object.entries(FOUND)) {
      expect(await everyPrinting(`has:${word}`), word).toEqual(found);
    }
  });

  it("leave out a word's printings when negated", async () => {
    // Scryfall: not:surgefoil is:surgefoil finds nothing (Oct 30, 2026).
    for (const word of Object.keys(FOUND)) {
      const others = EVERY.filter((printing) => !FOUND[word]!.includes(printing));
      expect(await everyPrinting(`-is:${word}`), word).toEqual(others);
      expect(await everyPrinting(`not:${word}`), word).toEqual(others);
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
