import { describe, expect, it } from "vitest";
import { expectIgnored, find, searchData } from "./search-data";
import { flagLines } from "./search-fixtures";

// The lists and flags (#89, part of #43), as Scryfall matches them (research note §2,
// "Lists and flags"). Each expected list is worked out by hand from the fixture
// printings' Scryfall flags (flagLines).

searchData({ printings: flagLines, control: "Grizzly Bears" });

const sets = [...new Set(flagLines.map((line) => (JSON.parse(line) as { set: string }).set))];

// Every fixture printing `text` finds, as "name set number": a search shows one printing
// a card, so this searches each fixture set in turn.
async function everyPrinting(text: string): Promise<string[]> {
  const found = await Promise.all(
    sets.map(async (set) =>
      (await find(`(${text}) s:${set}`)).cards.map(
        (card) => `${card.name} ${card.printing.setCode} ${card.printing.collectorNumber}`,
      ),
    ),
  );
  return found.flat().sort();
}

const AD_NAUSEAM = "Ad Nauseam ala 63";
const ABEYANCE = "Abeyance wth 1";
const SPOTLIGHT = "Awakening of Vitu-Ghazi war 152";
const PROMO = "Awakening of Vitu-Ghazi pwar 152s";
const BEARS = "Grizzly Bears 10e 268";
const TOWER = "Command Tower c13 281";
const EVERY_PRINTING = [ABEYANCE, AD_NAUSEAM, PROMO, SPOTLIGHT, TOWER, BEARS].sort();

// What each is: word finds among the fixture printings.
const FOUND: Record<string, string[]> = {
  gamechanger: [AD_NAUSEAM],
  reserved: [ABEYANCE],
  booster: [ABEYANCE, AD_NAUSEAM, SPOTLIGHT, BEARS].sort(),
  promo: [PROMO],
  spotlight: [SPOTLIGHT],
  digital: [],
};

describe("the lists and flags", () => {
  it("match the printings Scryfall flags", async () => {
    // Scryfall, with -is:digital: is:gamechanger 439 printings, is:reserved 1,095,
    // is:booster 50,805, is:promo 8,994, is:spotlight 451 (Oct 30, 2026).
    for (const [word, found] of Object.entries(FOUND)) {
      expect(await everyPrinting(`is:${word}`), word).toEqual(found);
    }
  });

  it("read is:story as is:spotlight", async () => {
    expect(await everyPrinting("is:story")).toEqual([SPOTLIGHT]);
  });

  it("find no digital printing, with no warning, and leave out none when negated", async () => {
    // Scryfall: is:digital gives 9,161 printings, is:digital game:paper none (Oct 30,
    // 2026). Our card file has no digital printing (decision 31).
    const { cards, warnings } = await find("is:digital");
    expect(cards).toEqual([]);
    expect(warnings).toEqual([]);
    expect(await everyPrinting("-is:digital")).toEqual(EVERY_PRINTING);
    expect(await everyPrinting("not:digital")).toEqual(EVERY_PRINTING);
  });

  it("ignore is:online, as Scryfall does", async () => {
    // Scryfall: "Checking if cards are “online” is not supported" (Oct 30, 2026).
    await expectIgnored("is:online", 'unknown value "online" for is:');
  });

  it("leave out each word's printings when negated, and read has: as is:", async () => {
    for (const [word, found] of Object.entries(FOUND)) {
      const others = EVERY_PRINTING.filter((printing) => !found.includes(printing));
      expect(await everyPrinting(`-is:${word}`), word).toEqual(others);
      expect(await everyPrinting(`not:${word}`), word).toEqual(others);
      expect(await everyPrinting(`has:${word}`), word).toEqual(found);
    }
  });
});
