import { describe, expect, it } from "vitest";
import { names, searchData } from "./search-data";
import { criteriaLines } from "./search-fixtures";

// The has: words for ID numbers and pictures (#96, part of #43), as Scryfall matches
// them (research note §2, "ID numbers and pictures"). Each expected list is worked out
// by hand from the fixture printings' Scryfall data (criteriaLines; the fields each
// printing has are listed in test/schema.test.ts).

searchData({ printings: criteriaLines, control: "Gaea's Cradle" });

const BRISELA = "Brisela, Voice of Nightmares";
const BRUNA = "Bruna, the Fading Light";
const CRYSTALLINE_GIANT = "Crystalline Giant";
const CONVINCING_GENERAL = "The Convincing General";
const DELVER = "Delver of Secrets // Insectile Aberration";
const DISENCHANT = "Disenchant";
const EOMER = "Éomer, Marshal of Rohan";
const CRADLE = "Gaea's Cradle";
const REALITY_RIPPLE = "Reality Ripple";
const SETTLE = "Settle the Score";
const SUPERLATORIUM = "The Superlatorium";
const FLORAHEDRON = "Tangled Florahedron // Tangled Vale";
const TAZEEM = "Tazeem";

// The printings with TCGplayer and Cardmarket IDs, but for The Convincing General
// (TCGplayer only) and Reality Ripple (Cardmarket only).
const BOTH_IDS = [BRUNA, CRYSTALLINE_GIANT, DELVER, DISENCHANT, EOMER, CRADLE, SETTLE];
const MORE_BOTH_IDS = [SUPERLATORIUM, FLORAHEDRON, TAZEEM];

// What each is: word finds among the fixture cards, by its listed value.
const FOUND: [string, string[]][] = [
  // Delver of Secrets' colour indicator is on its back face.
  ["indicator", [DELVER]],
  // Tangled Florahedron's watermark is on its front face.
  ["watermark", [SETTLE, FLORAHEDRON]],
  ["multiverseid", [BRISELA, BRUNA, DELVER, CRADLE, SETTLE, SUPERLATORIUM, TAZEEM]],
  ["arenaid", [CRYSTALLINE_GIANT, DELVER, SETTLE]],
  ["mtgoid", [BRUNA, DELVER, CRADLE, SETTLE]],
  ["tcgplayer", [...BOTH_IDS, ...MORE_BOTH_IDS, CONVINCING_GENERAL]],
  ["cardmarket", [...BOTH_IDS, ...MORE_BOTH_IDS, REALITY_RIPPLE]],
  ["resource", [DELVER]],
];

describe("the has: words for ID numbers and pictures", () => {
  it("match a printing that has the field, on the card or on a face", async () => {
    // Scryfall, with game:paper, --unique prints --extras: is:indicator 934 printings,
    // is:watermark 7,324, is:multiverseid 66,092, is:arenaid 16,763, is:mtgoid 57,592,
    // is:tcgplayer 103,343, is:cardmarket 101,264, is:resource 15,283 (Oct 30, 2026).
    const all = await everyCard();
    for (const [word, cards] of FOUND) {
      expect(await names(`is:${word}`), word).toEqual(all.filter((card) => cards.includes(card)));
    }
  });

  it("match an illustration, which every fixture card but The Convincing General has", async () => {
    // Scryfall: is:illustration game:paper gives 109,815 printings, not:illustration
    // game:paper 764 (Oct 30, 2026).
    const all = await everyCard();
    expect(await names("is:illustration")).toEqual(
      all.filter((card) => card !== CONVINCING_GENERAL),
    );
  });

  it("take Scryfall's other names for them", async () => {
    // Scryfall: is:ci and has:indicator give is:indicator's 362 cards, is:multiverse
    // is:multiverseid's 29,644 (Oct 30, 2026).
    expect(await names("is:ci")).toEqual(await names("is:indicator"));
    expect(await names("is:multiverse")).toEqual(await names("is:multiverseid"));
  });

  it("leave out each field's printings when negated, and read has: as is:", async () => {
    // Scryfall: is:watermark and has:watermark both give 4,701 cards, is:cardmarket
    // and has:cardmarket 34,732 (Oct 30, 2026).
    const all = await everyCard();
    const illustrated = all.filter((card) => card !== CONVINCING_GENERAL);
    for (const [word, cards] of [...FOUND, ["illustration", illustrated] as [string, string[]]]) {
      // A card matches when one of its printings does: Brisela has a printing without
      // multiverse IDs.
      const others = all.filter(
        (card) => !cards.includes(card) || (word === "multiverseid" && card === BRISELA),
      );
      expect(await names(`-is:${word}`), `-is:${word}`).toEqual(others);
      expect(await names(`not:${word}`), `not:${word}`).toEqual(others);
      expect(await names(`has:${word}`), `has:${word}`).toEqual(await names(`is:${word}`));
    }
  });
});

// Every fixture card, in search's order: none has a content warning.
async function everyCard(): Promise<string[]> {
  const all = await names("-is:contentwarning");
  expect(all).toHaveLength(16);
  return all;
}
