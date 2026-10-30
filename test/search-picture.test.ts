import { describe, expect, it } from "vitest";
import { namesWithExtras as names, searchData } from "./search-data";
import { criteriaLines, pictureLines } from "./search-fixtures";

// The picture words (#93), as Scryfall matches them (research note §2, "The
// picture"). Each expected list is worked out by hand from the fixture printings'
// Scryfall data (criteriaLines and pictureLines).

searchData({ printings: [...criteriaLines, ...pictureLines], control: "Gaea's Cradle" });
// Each search here shows the extras too (#98): the expected lists count tokens and the like.

const PICTURE_WORDS: [string, string[]][] = [
  ["full", ["Disenchant", "Forest"]],
  ["textless", ["Disenchant"]],
  ["oversized", ["Tazeem"]],
  ["variation", ["Reality Ripple"]],
];

describe("the picture words", () => {
  it("match the printings whose flag is set", async () => {
    // Scryfall, with game:paper, --unique prints --extras: is:full 2,360 printings,
    // is:textless 242, is:oversized 720, is:variation 92 (Oct 30, 2026).
    for (const [word, cards] of PICTURE_WORDS) {
      expect(await names(`is:${word}`), word).toEqual(cards);
    }
  });

  it("match a high-resolution image, which every printing here but Reality Ripple has", async () => {
    // Scryfall: is:hires game:paper gives 106,478 printings, not:hires game:paper 4,101,
    // and not:hires is:hires none (Oct 30, 2026).
    const all = await everyCard();
    expect(await names("is:hires")).toEqual(all.filter((card) => card !== "Reality Ripple"));
  });

  it("take Scryfall's other names for them", async () => {
    // Scryfall: is:fullart gives what is:full does, and is:highres what is:hires does
    // (is:full -is:fullart none; Oct 30, 2026).
    expect(await names("is:fullart")).toEqual(await names("is:full"));
    expect(await names("is:highres")).toEqual(await names("is:hires"));
  });

  it("leave out each flag's printings when negated, and read has: as is:", async () => {
    // Scryfall: not:hires is:hires finds nothing, and has:full, has:hires,
    // has:textless, has:oversized and has:variation give what their is: words do
    // (Oct 30, 2026).
    const all = await everyCard();
    const hires = all.filter((card) => card !== "Reality Ripple");
    for (const [word, cards] of [...PICTURE_WORDS, ["hires", hires] as [string, string[]]]) {
      const others = all.filter((card) => !cards.includes(card));
      expect(await names(`-is:${word}`), `-is:${word}`).toEqual(others);
      expect(await names(`not:${word}`), `not:${word}`).toEqual(others);
      expect(await names(`has:${word}`), `has:${word}`).toEqual(await names(`is:${word}`));
    }
  });
});

// Every fixture card, by name: none has a content warning.
async function everyCard(): Promise<string[]> {
  const all = await names("-is:contentwarning");
  expect(all).toHaveLength(17);
  return all;
}
