import { describe, expect, it } from "vitest";
import {
  everyPrinting,
  expectIgnored,
  expectNameSearch,
  names,
  others,
  searchData,
} from "./search-data";
import {
  firstPrintLines,
  HAG,
  historyLines,
  LANDING,
  newPrintingLines,
  SHIVAN,
  shown,
  WHITEOUT,
} from "./search-fixtures";

// The new: words (#126): the printings that were a card's first at a rarity, with an
// artwork, by an artist, with a flavour text or in a frame, as Scryfall answers them
// (research note §2, "New printings"). The fixtures are the history test card's
// (historyLines: 14 of Shivan Dragon's printings, Legion's Landing, Whiteout and Brine
// Hag), and for printings out the same day, firstPrintLines and newPrintingLines.

searchData({
  printings: [...historyLines, ...firstPrintLines, ...newPrintingLines],
  control: HAG,
});

const SHELOB = "Shelob, Child of Ungoliant";

const EVERY_PRINTING = historyLines.map(shown).sort();

// The history fixture printings the search finds, as "name set number", sorted.
const historyPrintings = async (text: string) =>
  (await everyPrinting(text)).filter((printing) => EVERY_PRINTING.includes(printing));

// Each worked out on Scryfall.
describe("new: with each value", () => {
  it.each([
    // lea 174 is Shivan Dragon's first rare, and fdn 206 its first uncommon.
    [
      "rarity",
      [
        ...[`${HAG} leg 49`, `${LANDING} xln 22`, `${SHIVAN} fdn 206`, `${SHIVAN} lea 174`],
        ...[`${WHITEOUT} ice 275`, `${WHITEOUT} mb2 77`],
      ],
    ],
    // Not 7ed 218★, out the same day as 218; both sld printings, the same day with
    // different art; not Whiteout's mb2 77, which has no art.
    [
      "art",
      [
        ...[`${HAG} leg 49`, `${LANDING} xln 22`, `${SHIVAN} 7ed 218`, `${SHIVAN} drb 13`],
        ...[`${SHIVAN} lea 174`, `${SHIVAN} slc 1993`, `${SHIVAN} sld 2759`, `${SHIVAN} sld 7180`],
        ...[`${WHITEOUT} ice 275`],
      ],
    ],
    // Not 5ed's variation 267†; an inverted frame (slc 1993) is a frame effect, not a
    // frame.
    [
      "frame",
      [
        ...[`${HAG} leg 49`, `${LANDING} xln 22`, `${SHIVAN} 5ed 267`, `${SHIVAN} 8ed 221`],
        ...[`${SHIVAN} lea 174`, `${SHIVAN} m15 281`, `${WHITEOUT} ice 275`, `${WHITEOUT} mb2 77`],
      ],
    ],
    // Not 5ed 267, whose "most dragons" differs from lea's "most Dragons" only in case; a
    // printing with no flavour text is never new; Legion's Landing's is its front face's.
    [
      "flavor",
      [...[`${LANDING} xln 22`, `${SHIVAN} 7ed 218`, `${SHIVAN} lea 174`, `${SHIVAN} sld 2759`]],
    ],
  ])("new:%s finds each card's first printing with each", async (value, expected) => {
    expect(await historyPrintings(`new:${value}`)).toEqual(expected);
  });
});

describe("new:flavor's text", () => {
  // As on Scryfall: 4ed 314 breaks its line before the speaker's name where drk 101 has a
  // space, and Jade Seedstones's flavour text is on its back face.
  it("reads only letters and digits, and only the front face", async () => {
    expect(await everyPrinting('!"Diabolic Machine" new:flavor')).toEqual([
      "Diabolic Machine drk 101",
    ]);
    expect(await everyPrinting('!"Jade Seedstones" new:flavor')).toEqual([]);
    expect(await everyPrinting('!"Jade Seedstones" -new:flavor')).toEqual([
      "Jade Seedstones // Jadeheart Attendant lci 195",
    ]);
  });
});

describe("new:artist", () => {
  // Scryfall's guide: "new:art -new:artist" finds new art by the same artist. sld 7180 is
  // Ian Miller's second artwork, out the same day as sld 2759.
  it("leaves out new art by an artist the card already had", async () => {
    expect(await historyPrintings("new:artist")).toEqual(
      EVERY_PRINTING.filter((printing) => printing !== `${SHIVAN} sld 7180`),
    );
    expect(await historyPrintings("new:art -new:artist")).toEqual([`${SHIVAN} sld 7180`]);
  });
});

describe("the new: words together", () => {
  it("mean not with a minus sign", async () => {
    const newArt = await historyPrintings("new:art");
    expect(await historyPrintings("-new:art")).toEqual(others(EVERY_PRINTING, ...newArt));
    expect(await historyPrintings("-new:flavor -new:art s:mb2")).toEqual([`${WHITEOUT} mb2 77`]);
  });

  // As on Scryfall.
  it("take the value in any case, and only : and =", async () => {
    const newArt = await historyPrintings("new:art");
    expect(await historyPrintings("new=art")).toEqual(newArt);
    expect(await historyPrintings("new:ART")).toEqual(newArt);
    await expectNameSearch("new!=art", "new=art");
    await expectNameSearch("new>art", "newart");
    await expectIgnored("new:abc", 'unknown value "abc" for new:');
    await expectIgnored("new:flavour", 'unknown value "flavour" for new:');
    await expectIgnored("new:/art/", "new: takes no pattern");
  });

  it("leave new:language ignored, for lack of every language's printings", async () => {
    const reason = "it needs Scryfall's card file in every language, which we don't load";
    await expectIgnored("new:language", reason, "no-data");
  });
});

describe("art-series cards", () => {
  // As on Scryfall.
  it("are never new", async () => {
    const nissa = "Nissa, Worldsoul Speaker // Nissa, Worldsoul Speaker";
    expect(await names(`!"${nissa}" include:extras`)).toEqual([nissa]);
    for (const value of ["art", "frame", "rarity", "flavor"]) {
      expect(await names(`!"${nissa}" new:${value} include:extras`), value).toEqual([]);
    }
    expect(await names(`!"${nissa}" new:artist include:extras`)).toEqual([nissa]);
  });
});

// Each worked out on Scryfall.
describe("printings out the same day", () => {
  it.each([
    // pths 75★ is a reprint six days older than ths 75, the new printing.
    ['!"Abhorrent Overlord" new:frame', "Abhorrent Overlord pths 75★"],
    // By Scryfall's reprint flag, then the collector number, then not a variation: each
    // pair came out the same day with the same art.
    ['!"Spellbook Vendor" new:art', "Spellbook Vendor woe 31"],
    ['!"Trophy Mage" new:art', "Trophy Mage aer 48"],
    ['!"Nissa, Worldsoul Speaker" new:art', "Nissa, Worldsoul Speaker drc 13"],
    ['!"Storm Crow" new:art', "Storm Crow por 69"],
    // pltr 230s is out the same day as ltr 230 and 374, all three new.
    [`!"${SHELOB}" new:art`, `${SHELOB} pltr 230s`],
    [`!"${SHELOB}" new:frame`, `${SHELOB} pltr 230s`],
    // new:rarity puts the new printing first, whatever its date, then not a promo.
    ['!"Abhorrent Overlord" new:rarity', "Abhorrent Overlord ths 75"],
    [`!"${SHELOB}" new:rarity`, `${SHELOB} ltr 230`],
  ])("count the right one first: %s finds %s", async (text, printing) => {
    expect(await everyPrinting(text)).toEqual([printing]);
  });
});
