import { describe, expect, it } from "vitest";
import { everyCard, expectIgnored, expectNames, names, searchData } from "./search-data";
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
  ...["Abbey Gargoyles", "Birds of Paradise", "Call of the Herd", "Coalition Victory"],
  ...["Gemstone Mine", ILLUSION, "Lhurgoyf", "Lotus Bloom"],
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
  it("match every frame but the old ones for is:new, as frame:new does", async () => {
    // Scryfall, with --extras -is:digital: is:new gives 94,144 printings, is:new -frame:new and
    // frame:new -is:new none, and is:new -frame:2015 17,492: the 2003 and future frames, not
    // the 2015 frame alone.
    const all = await everyCard(28);
    expect(await names("is:new")).toEqual(all.filter((card) => !OLD.includes(card)));
    expect(await names("is:new -frame:2015")).toEqual([...MODERN, "Tarmogoyf"]);
  });

  it("read the frame effects, with is:extended for extendedart and is:futureshifted for the future frame", async () => {
    // Scryfall, with --extras -is:digital: is:colorshifted 62, is:tombstone 192, is:showcase
    // 3,196 and is:extended 4,240 printings, each giving nothing with -frame: of its effect;
    // is:extendedart gives what is:extended does, and is:futureshifted what frame:future does
    // (249).
    for (const [word, cards] of FRAME_WORDS.slice(3, 8)) {
      expect(await names(`is:${word}`), word).toEqual(cards);
    }
    expect(await names("is:extendedart")).toEqual(await names("is:extended"));
  });

  it("ignore is:inverted, as Scryfall does", async () => {
    // Scryfall: is:inverted, has:inverted and not:inverted are each ignored with "Checking if
    // cards are “inverted” is not supported".
    for (const word of ["is", "has", "not"]) {
      await expectIgnored(`${word}:inverted`, `unknown value "inverted" for is:`);
    }
  });

  it("leave out each word's printings when negated, and read has: as is:", async () => {
    // Scryfall, with --extras -is:digital: not:old gives 94,144, what is:new does; has:new
    // 94,144, has:timeshifted 247, has:futureshifted 249 and has:colorshifted 62, as their is:
    // words do; not:borderless is:borderless finds nothing.
    const all = await everyCard(28);
    for (const [word, cards] of FRAME_WORDS) {
      const others = all.filter((card) => !cards.includes(card));
      await expectNames([`-is:${word}`, `not:${word}`], others);
      expect(await names(`has:${word}`), `has:${word}`).toEqual(cards);
    }
    expect(await names("not:old")).toEqual(await names("is:new"));
    expect(await names("has:new")).toEqual(await names("is:new"));
  });
});
