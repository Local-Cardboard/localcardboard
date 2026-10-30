import { describe, expect, it } from "vitest";
import { find, searchData } from "./search-data";
import { setKindLines, setKindSetLines } from "./search-fixtures";

// The kinds-of-set words (#90), as Scryfall matches them (research note §2, "Kinds of
// set"). Each expected list is worked out by hand from the fixture printings' Scryfall
// data (setKindLines).

searchData({ sets: setKindSetLines, printings: setKindLines, control: "Lhurgoyf" });

const sets = [...new Set(setKindLines.map((line) => (JSON.parse(line) as { set: string }).set))];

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

const FUNNY = [
  "Applejack sld 1537",
  "Blacker Lotus olep 47",
  "Blacker Lotus ugl 70",
  "Boulder Jockey mb2 560",
  "Dragon h17 4",
  "The Superlatorium unf 230a",
];

describe("the kinds-of-set words", () => {
  it("match a masterpiece or memorabilia set's printings, by its set type", async () => {
    // Scryfall: is:masterpiece gives st:masterpiece's 1,768 printings and is:memorabilia
    // st:memorabilia's 6,018; is:masterpiece -st:masterpiece, st:masterpiece
    // -is:masterpiece and the same for memorabilia find nothing (Oct 30, 2026).
    expect(await everyPrinting("is:masterpiece")).toEqual(["Cataclysmic Gearhulk mps 1"]);
    expect(await everyPrinting("is:memorabilia")).toEqual([
      "Blacker Lotus olep 47",
      "Lhurgoyf wc97 sg309",
    ]);
  });

  it("find no Alchemy printing, which is digital, with no warning", async () => {
    // Scryfall: is:alchemy gives st:alchemy's 1,012 printings, and is:alchemy
    // -is:digital none (Oct 30, 2026). Our card file has no digital printing.
    const { cards, warnings } = await find("is:alchemy");
    expect(cards).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("match the joke cards as is:funny, in a funny set or not", async () => {
    // Scryfall: is:funny gives 1,972 printings with -is:digital; st:funny -is:funny 434
    // (legal or banned in Vintage, Attractions without an acorn, sticker sheets and
    // the Happy Holidays Treasure); is:funny -st:funny 158 (playtest cards, the
    // silver-bordered Ponies, and other printings of joke cards, such as Blacker
    // Lotus's olep one); and silver-bordered tokens outside funny sets, such as Storm
    // Crow, aren't (Oct 30, 2026).
    expect(await everyPrinting("is:funny")).toEqual(FUNNY);
  });

  it("leave out each kind's printings when negated, and read has: as is:", async () => {
    const all = await everyPrinting("-is:alchemy");
    expect(all).toHaveLength(setKindLines.length);
    const others = (...left: string[]) => all.filter((printing) => !left.includes(printing));
    expect(await everyPrinting("-is:funny")).toEqual(others(...FUNNY));
    expect(await everyPrinting("not:funny")).toEqual(others(...FUNNY));
    expect(await everyPrinting("not:masterpiece")).toEqual(others("Cataclysmic Gearhulk mps 1"));
    expect(await everyPrinting("-is:memorabilia")).toEqual(
      others("Blacker Lotus olep 47", "Lhurgoyf wc97 sg309"),
    );
    for (const word of ["alchemy", "masterpiece", "memorabilia", "funny"]) {
      expect(await everyPrinting(`has:${word}`), word).toEqual(await everyPrinting(`is:${word}`));
    }
  });
});
