import { describe, expect, it } from "vitest";
import { find, names, searchData } from "./search-data";
import { frameLines, lookLines } from "./search-fixtures";

// The frame and border is: words (#94), as Scryfall matches them (research note §2,
// "Frame and border is: words"). Each expected list is worked out by hand from the
// fixture printings' Scryfall data (lookLines and frameLines).

searchData({ printings: [...lookLines, ...frameLines], control: "Island" });

const OJER = "Ojer Kaslem, Deepest Growth // Temple of Cultivation";
const DELVER = "Delver of Secrets // Insectile Aberration";
const ILLUSION = "Illusion // Reality";
const CRIME = "Crime // Punishment";
const DRYAD = "Dryad of the Ilysian Grove";

const OLD = [
  "Abbey Gargoyles",
  "Birds of Paradise",
  "Call of the Herd",
  "Coalition Victory",
  "Gemstone Mine",
  ILLUSION,
  "Lhurgoyf",
  "Lotus Bloom",
];
const MODERN = ["Abattoir Ghoul", "Absolver Thrull", CRIME, "Damnation", DELVER, "Island"];

const FRAME_WORDS: [string, string[]][] = [
  ["old", OLD],
  ["modern", MODERN],
  ["future", ["Tarmogoyf"]],
  ["futureshifted", ["Tarmogoyf"]],
  ["colorshifted", ["Damnation"]],
  ["tombstone", ["Call of the Herd"]],
  ["showcase", ["Angelic Harold", "Basri Ket", OJER]],
  ["extended", [DRYAD]],
  ["timeshifted", ["Coalition Victory", "Lotus Bloom"]],
  ["borderless", ["Anger"]],
];

describe("the frame and border is: words", () => {
  it("match the 1993 and 1997 frames for is:old, 2003 for is:modern, and the future frame for is:future", async () => {
    // Scryfall, with --extras -is:digital: is:old 16,615 printings and is:old -frame:old
    // none; is:modern 17,243 and is:modern -frame:2003 none; is:future 249 and
    // is:future -frame:future none (Oct 30, 2026).
    for (const [word, cards] of FRAME_WORDS.slice(0, 3)) {
      expect(await names(`is:${word}`), word).toEqual(cards);
    }
  });

  it("match every frame but the old ones for is:new, as frame:new does", async () => {
    // Scryfall, with --extras -is:digital: is:new gives 94,144 printings, is:new
    // -frame:new and frame:new -is:new none, and is:new -frame:2015 17,492: the 2003
    // and future frames, not the 2015 frame alone (Oct 30, 2026).
    const all = await everyCard();
    expect(await names("is:new")).toEqual(all.filter((card) => !OLD.includes(card)));
    expect(await names("is:new -frame:2015")).toEqual([...MODERN, "Tarmogoyf"]);
  });

  it("read the frame effects, with is:extended for extendedart and is:futureshifted for the future frame", async () => {
    // Scryfall, with --extras -is:digital: is:colorshifted 62, is:tombstone 192,
    // is:showcase 3,196 and is:extended 4,240 printings, each giving nothing with
    // -frame: of its effect; is:extendedart gives what is:extended does, and
    // is:futureshifted what frame:future does (249) (Oct 30, 2026).
    for (const [word, cards] of FRAME_WORDS.slice(3, 8)) {
      expect(await names(`is:${word}`), word).toEqual(cards);
    }
    expect(await names("is:extendedart")).toEqual(await names("is:extended"));
  });

  it("match the 1997-frame printings of special rarity, and Time Spiral Remastered's, for is:timeshifted", async () => {
    // Scryfall, with --extras -is:digital: is:timeshifted gives 247 printings: tsb's
    // 121, tsr's 122 in the 1997 frame, and 4 special-rarity ones on The List;
    // r:special frame:1997 -is:timeshifted finds nothing, and is:timeshifted -r:special
    // only Lotus Bloom, tsr 411 (Oct 30, 2026).
    expect(await names("is:timeshifted")).toEqual(["Coalition Victory", "Lotus Bloom"]);
  });

  it("read the border colour for is:borderless", async () => {
    // Scryfall: is:borderless -border:borderless finds nothing (Oct 30, 2026).
    expect(await names("is:borderless")).toEqual(["Anger"]);
  });

  it("ignore is:inverted, as Scryfall does", async () => {
    // Scryfall: is:inverted, has:inverted and not:inverted are each ignored with
    // "Checking if cards are “inverted” is not supported" (Oct 30, 2026).
    for (const text of ["is:inverted", "has:inverted", "not:inverted"]) {
      const result = await find(`!"Island" ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Island"]);
      expect(result.warnings, text).toEqual([
        { text, kind: "no-data", reason: expect.stringContaining("Scryfall") },
      ]);
    }
  });

  it("leave out each word's printings when negated, and read has: as is:", async () => {
    // Scryfall, with --extras -is:digital: not:old gives 94,144, what is:new does;
    // has:new 94,144, has:timeshifted 247, has:futureshifted 249 and has:colorshifted
    // 62, as their is: words do; not:borderless is:borderless finds nothing (Oct 30,
    // 2026).
    const all = await everyCard();
    for (const [word, cards] of FRAME_WORDS) {
      const others = all.filter((card) => !cards.includes(card));
      expect(await names(`-is:${word}`), `-is:${word}`).toEqual(others);
      expect(await names(`not:${word}`), `not:${word}`).toEqual(others);
      expect(await names(`has:${word}`), `has:${word}`).toEqual(cards);
    }
    expect(await names("not:old")).toEqual(await names("is:new"));
    expect(await names("has:new")).toEqual(await names("is:new"));
  });
});

// Every fixture card, by name: none has a content warning.
async function everyCard(): Promise<string[]> {
  const all = await names("-is:contentwarning");
  expect(all).toHaveLength(28);
  return all;
}
