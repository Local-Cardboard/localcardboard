import { describe, expect, it } from "vitest";
import {
  database,
  everyCard,
  find,
  placeAfter,
  namesWithExtras as names,
  searchData,
} from "./search-data";
import { criteriaLines, loadPrintings, relatedLines } from "./search-fixtures";

// The has: words for ID numbers and pictures (#96, part of #43), as Scryfall matches
// them (research note §2, "ID numbers and pictures"). Each expected list is worked out
// by hand from the fixture printings' Scryfall data (criteriaLines; the fields each
// printing has are listed in test/schema.test.ts).

searchData({ printings: criteriaLines, control: "Gaea's Cradle" });
// Each search here shows the extras too (#98): the expected lists count tokens and the like.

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
];

describe("the has: words for ID numbers and pictures", () => {
  it("match a printing that has the field, on the card or on a face", async () => {
    // Scryfall, with game:paper, --unique prints --extras: is:indicator 934 printings,
    // is:watermark 7,324, is:multiverseid 66,092, is:arenaid 16,763, is:mtgoid 57,592,
    // is:tcgplayer 103,343, is:cardmarket 101,264 (Oct 30, 2026).
    const all = await everyCard(16, names);
    for (const [word, cards] of FOUND) {
      expect(await names(`is:${word}`), word).toEqual(all.filter((card) => cards.includes(card)));
    }
  });

  it("match an illustration, which every fixture card but The Convincing General has", async () => {
    // Scryfall: is:illustration game:paper gives 109,815 printings, not:illustration
    // game:paper 764 (Oct 30, 2026).
    const all = await everyCard(16, names);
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
    const all = await everyCard(16, names);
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

describe("has:resource", () => {
  it("is ignored with a warning that we can't answer it (Ronny, Oct 31)", async () => {
    // Scryfall's search knows about twice the resource IDs its card data publishes:
    // is:resource game:paper 15,283 printings, ours 8,283 (Oct 30, 2026; research note
    // §2, "ID numbers and pictures"). So we can't match it.
    for (const text of ["is:resource", "has:resource", "not:resource", "-has:resource"]) {
      const result = await find(`!"Gaea's Cradle" ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual([CRADLE]);
      expect(result.warnings, text).toEqual([
        {
          text,
          kind: "no-data",
          reason: expect.stringMatching(/^we can't answer it/),
          span: placeAfter('!"Gaea\'s Cradle" ', text),
        },
      ]);
    }
  });
});

// The has: words for text and parts (#97, part of #43), as Scryfall matches them
// (research note §2, "Text and parts"). Each expected list is worked out by hand from
// the fixture printings' Scryfall data, as for the ID numbers above.

const AJANI_EMBLEM = "Ajani Resolute Emblem";
const SOLDIER = "Soldier";
// Both Japanese: Crystalline Giant's printed name and text are on the card, Tangled
// Florahedron's on its faces.
const PRINTED_IN_JAPANESE = [CRYSTALLINE_GIANT, FLORAHEDRON];

// What each is: word finds among the fixture cards, by its listed value.
const TEXT_FOUND: [string, string[]][] = [
  // Delver of Secrets' flavour text is on its faces.
  ["flavor", [CONVINCING_GENERAL, SETTLE, BRISELA, BRUNA, DELVER, EOMER, CRADLE, FLORAHEDRON]],
  // Crystalline Giant's Godzilla name.
  ["flavorname", [CRYSTALLINE_GIANT]],
  ["localizedname", PRINTED_IN_JAPANESE],
  ["printedtext", PRINTED_IN_JAPANESE],
  ["related", [AJANI_EMBLEM, BRISELA, BRUNA, DELVER, SOLDIER, SUPERLATORIUM]],
  // Non-standard backs: Bruna's meld back, Tazeem's planar one and The Superlatorium's
  // Attraction one. Delver of Secrets and Tangled Florahedron are two-faced, with no
  // card back of their own.
  ["back", [BRUNA, TAZEEM, SUPERLATORIUM]],
  ["lights", [SUPERLATORIUM]],
  ["stamp", [BRUNA, CRYSTALLINE_GIANT, EOMER, FLORAHEDRON, SUPERLATORIUM]],
];

describe("the has: words for text and parts", () => {
  it("match a printing that has the field, on the card or on a face", async () => {
    // Scryfall, with game:paper, --unique prints --extras: is:flavor 55,331 printings,
    // is:flavorname 709, is:back 3,330, is:lights 135, is:stamp 40,855; English
    // printings only, is:localizedname 122 and is:printedtext 461 (Oct 30, 2026).
    const all = await everyCard(16, names);
    for (const [word, cards] of TEXT_FOUND) {
      expect(await names(`is:${word}`), word).toEqual(all.filter((card) => cards.includes(card)));
    }
  });

  it("match an artist, which every fixture card but The Convincing General has", async () => {
    // Scryfall: is:artist game:paper gives 109,814 printings, not:artist game:paper 765
    // (Oct 30, 2026).
    const all = await everyCard(16, names);
    expect(await names("is:artist")).toEqual(all.filter((card) => card !== CONVINCING_GENERAL));
  });

  it("find every printing of a card with related cards, for has:related", async () => {
    // Scryfall: is:related finds Dragon Fodder's ps11 98, whose card data lists no
    // related cards, and not:related doesn't (Oct 30, 2026).
    await loadPrintings(database, relatedLines);
    expect(await names('!"Dragon Fodder" cn:98 is:related')).toEqual(["Dragon Fodder"]);
    expect(await names('!"Dragon Fodder" cn:98 not:related')).toEqual([]);
  });

  it("leave out each field's printings when negated, and read has: as is:", async () => {
    // Scryfall: not:back game:paper gives 107,249 printings, two-faced ones among them;
    // has:back and is:back 3,330 (Oct 30, 2026).
    const all = await everyCard(16, names);
    const withArtist = all.filter((card) => card !== CONVINCING_GENERAL);
    for (const [word, cards] of [...TEXT_FOUND, ["artist", withArtist] as [string, string[]]]) {
      const others = all.filter((card) => !cards.includes(card));
      expect(await names(`-is:${word}`), `-is:${word}`).toEqual(others);
      expect(await names(`not:${word}`), `not:${word}`).toEqual(others);
      expect(await names(`has:${word}`), `has:${word}`).toEqual(await names(`is:${word}`));
    }
  });
});
