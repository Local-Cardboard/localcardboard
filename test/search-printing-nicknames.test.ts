import { describe, expect, it } from "vitest";
import {
  everyCard,
  everyPrinting,
  placeAfter,
  find,
  names,
  namesWithExtras,
  others,
  searchData,
} from "./search-data";
import { printingNicknameLines } from "./search-fixtures";

// The printing nicknames (#132, part of #44): rules written from card fields (decision
// 64), as Scryfall was measured to apply them (research note §2, "Printing nicknames").
// Each expected list is worked out by hand from the fixture printings' preview, promo
// types, sets and layouts (printingNicknameLines).

searchData({ printings: printingNicknameLines, control: "Grizzly Bears" });

const EVERY_CARD = [
  "Abomination",
  "Abu Ja'far",
  "Aerith Rescue Mission",
  "Archmage's Charm",
  "Baleful Strix",
  "Cloud, Midgar Mercenary",
  "Dungeon of the Mad Mage",
  "El-Hajjâj",
  "Grizzly Bears",
  "Kraul Stinger",
  "Lightning Bolt",
  "Rules Lawyer",
  "Snarespinner",
];
// The one fixture card every printing of which is an extra, hidden by default.
const BIRD = "Bird";

// Each word, with the cards it finds.
const SCRYFALL_PREVIEW = ["Archmage's Charm", "Kraul Stinger"];
const FINAL_FANTASY = ["Aerith Rescue Mission", "Lightning Bolt"];
const FOREIGN_BLACK_BORDER = ["Abomination", "Abu Ja'far"];

it("searches every fixture card", async () => {
  expect(await everyCard(EVERY_CARD.length)).toEqual(EVERY_CARD);
});

describe("is:scryfallpreview", () => {
  it("finds the printings Scryfall previewed on a card page of its own", async () => {
    // Scryfall: is:scryfallpreview gives 6 cards, Kraul Stinger (war 165) and Archmage's
    // Charm (h1r 7) among them, and is:scryfallpreview s:slz none, though Scryfall's card
    // data names it the source of Secret Lair's slz previews (Baleful Strix); not
    // Snarespinner's dmu printing, which TheGamer previewed (Nov 2, 2026).
    expect(await names("is:scryfallpreview")).toEqual(SCRYFALL_PREVIEW);
    expect(await everyPrinting("is:scryfallpreview")).toEqual([
      "Archmage's Charm h1r 7",
      "Kraul Stinger war 165",
    ]);
  });
});

describe("is:ff", () => {
  it("finds the printings with a Final Fantasy promo type", async () => {
    // Scryfall: is:ff gives 741 cards (1,194 printings): every printing of fin, fic and
    // fca, and Secret Lair's and the promos' Final Fantasy printings (Lightning Bolt sld
    // 1871), but not the fin prerelease promos without one (is:ff s:pfin cn:10s finds
    // nothing) (Nov 2, 2026).
    expect(await names("is:ff")).toEqual(FINAL_FANTASY);
  });

  it("leaves its tokens hidden, as an extra", async () => {
    // Scryfall: is:extra is:ff gives 26 cards, the Final Fantasy tokens among them (Nov 2,
    // 2026); is:ff alone doesn't show them.
    expect(await namesWithExtras("is:ff")).toEqual([...FINAL_FANTASY, BIRD].toSorted());
  });
});

describe("is:fbb", () => {
  it("finds the printings of the foreign black-bordered sets", async () => {
    // Scryfall: is:fbb gives 534 cards, 1,001 printings: every printing of fbb, 4bb,
    // ren, rin and bchr and no other; not El-Hajjâj's German Fourth Edition printing,
    // black-bordered too (Nov 2, 2026).
    expect(await names("is:fbb")).toEqual(FOREIGN_BLACK_BORDER);
  });

  it("shows the extras when negated", async () => {
    // Scryfall: -is:fbb and not:fbb give 38,402 cards, every card with extras; -is:fbb
    // t:dragon 467, as t:dragon with extras (Nov 2, 2026).
    const every = [...EVERY_CARD, BIRD].toSorted();
    expect(await names("-is:fbb")).toEqual(others(every, ...FOREIGN_BLACK_BORDER));
    expect(await names("not:fbb")).toEqual(others(every, ...FOREIGN_BLACK_BORDER));
  });
});

describe("is:fwb", () => {
  it("is ignored with a warning, as it needs every language's printings", async () => {
    // Scryfall: is:fwb gives 295 cards, Revised's 917 printings in German, French and
    // Italian, which Scryfall's English card file doesn't hold (Nov 2, 2026).
    for (const text of ["is:fwb", "has:fwb", "not:fwb"]) {
      const result = await find(`!"Grizzly Bears" ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Grizzly Bears"]);
      expect(result.warnings, text).toEqual([
        {
          text,
          kind: "no-data",
          reason: expect.stringMatching(/every language/),
          span: placeAfter('!"Grizzly Bears" ', text),
        },
      ]);
    }
  });
});

describe("is:extra", () => {
  it("finds the extras, and shows them", async () => {
    // Scryfall: is:extra gives 6,030 cards with or without extras, Rules Lawyer by its
    // judge promo (j17 9) and its Unfinity List printing, not its Unstable one; it finds
    // no Dungeon (Dungeon of the Mad Mage) (Nov 2, 2026).
    expect(await names("is:extra")).toEqual([BIRD, "Rules Lawyer"]);
    expect(await everyPrinting("is:extra")).toEqual(["Bird tfin 16", "Rules Lawyer j17 9"]);
  });

  it("finds the rest negated, with the extras still hidden", async () => {
    // Scryfall: not:extra and -is:extra give 33,357 cards, with or without extras, as a
    // search with no words does (Nov 2, 2026).
    expect(await names("not:extra")).toEqual(EVERY_CARD);
    expect(await namesWithExtras("-is:extra")).toEqual(EVERY_CARD);
    expect(await everyPrinting("not:extra rules")).toEqual(["Rules Lawyer ust 20"]);
  });
});

describe("has: and not:", () => {
  it("follow is:", async () => {
    // Scryfall: has:scryfallpreview gives is:scryfallpreview's 6 cards, has:ff is:ff's
    // 741, has:fbb is:fbb's 534 and has:extra is:extra's 6,030 (Nov 2, 2026).
    expect(await names("has:scryfallpreview")).toEqual(SCRYFALL_PREVIEW);
    expect(await names("not:scryfallpreview")).toEqual(others(EVERY_CARD, ...SCRYFALL_PREVIEW));
    expect(await names("has:ff")).toEqual(FINAL_FANTASY);
    expect(await names("not:ff")).toEqual(others(EVERY_CARD, ...FINAL_FANTASY));
    expect(await names("has:fbb")).toEqual(FOREIGN_BLACK_BORDER);
    expect(await names("has:extra")).toEqual([BIRD, "Rules Lawyer"]);
  });
});
