import { describe, expect, it } from "vitest";
import { database, everyPrinting, names, searchData } from "./search-data";
import {
  ACID_RAIN,
  digitalHistoryLines,
  firstPrintLines,
  HAG,
  HATEBLADE,
  historyDigitalPrintings,
  historyId,
  historyLines,
  LANDING,
  markMissing,
  SHIVAN,
  shown,
  WHITEOUT,
} from "./search-fixtures";

// is:reprint, is:firstprint, is:unique and is:paperart (#125), as Scryfall answers them
// (research note §2, "Reprints and first prints"). The fixtures are the history test
// card's (historyLines) and firstPrintLines, and for is:unique the digital-only printings
// and digitalHistoryLines (#166); has:x is is:x, and not:x is -is:x.

const lines = [...historyLines, ...firstPrintLines, ...digitalHistoryLines];
searchData({ printings: lines, digitalPrintings: historyDigitalPrintings, control: HAG });

const AANG = "Aang, Airbending Master";
const OVERLORD = "Abhorrent Overlord";
const TROPHY = "Trophy Mage";
const EVERY_CARD = [AANG, OVERLORD, ACID_RAIN, HAG, LANDING, HATEBLADE, SHIVAN, TROPHY, WHITEOUT];

const EVERY_PRINTING = lines.map(shown).sort();

// The printings Scryfall marks new in their set (`reprint` false).
const FIRST_PRINTS = [
  `${AANG} tle 171`,
  `${AANG} tle 74`,
  `${OVERLORD} ths 75`,
  `${ACID_RAIN} leg 44`,
  `${HAG} leg 49`,
  `${LANDING} xln 22`,
  `${HATEBLADE} ktk 16`,
  `${SHIVAN} lea 174`,
  `${TROPHY} aer 48`,
  `${WHITEOUT} ice 275`,
];
const REPRINTS = EVERY_PRINTING.filter((printing) => !FIRST_PRINTS.includes(printing));

describe("is:reprint and is:firstprint", () => {
  // Eight searches over every fixture printing, the file's first on a cold PGlite:
  // 1.3 seconds alone, and past vitest's 5 beside the other test files.
  it(
    "find the printings Scryfall marks as reprints, and the others",
    { timeout: 15_000 },
    async () => {
      // Scryfall: is:reprint and has:reprint give 56,834 paper printings, not:reprint,
      // -is:reprint and is:firstprint 43,078, and is:firstprint is:reprint none (Nov 2,
      // 2026). !"Shivan Dragon" is:firstprint finds lea 174 alone.
      for (const search of ["is:reprint", "has:reprint", "not:firstprint", "-is:firstprint"]) {
        expect(await everyPrinting(search), search).toEqual(REPRINTS);
      }
      for (const search of ["is:firstprint", "has:firstprint", "not:reprint", "-is:reprint"]) {
        expect(await everyPrinting(search), search).toEqual(FIRST_PRINTS);
      }
    },
  );

  it("go by Scryfall's flag, not by release date", async () => {
    // Scryfall: !"Trophy Mage" is:firstprint finds 1 printing, aer 48, though paer 48
    // came out the same day; !"Abhorrent Overlord" is:firstprint 1, ths 75, though pths
    // 75★ came out six days before it; !"Aang, Airbending Master" is:firstprint 2, both
    // its tle printings (Nov 2, 2026).
    expect(await everyPrinting(`!"${TROPHY}" is:firstprint`)).toEqual([`${TROPHY} aer 48`]);
    expect(await everyPrinting(`!"${OVERLORD}" is:firstprint`)).toEqual([`${OVERLORD} ths 75`]);
    expect(await everyPrinting(`!"${AANG}" is:firstprint`)).toEqual([
      `${AANG} tle 171`,
      `${AANG} tle 74`,
    ]);
  });
});

describe("is:unique", () => {
  it("finds the cards printed in one set alone, as sets=1 does", async () => {
    // Scryfall: is:unique and is:onlyprint give exactly sets=1's cards, Aang, Airbending
    // Master among them, printed twice in tle; !"Brine Hag" is:unique finds it, and
    // !Whiteout is:unique doesn't (Nov 2, 2026).
    for (const search of ["is:unique", "is:onlyprint", "has:unique"]) {
      expect(await names(search), search).toEqual([AANG, HAG, HATEBLADE]);
    }
    for (const search of ["not:unique", "-is:unique", "-is:onlyprint"]) {
      expect(await names(search), search).toEqual([
        OVERLORD,
        ACID_RAIN,
        LANDING,
        SHIVAN,
        TROPHY,
        WHITEOUT,
      ]);
    }
  });

  it("counts digital sets, as Scryfall's sets does", async () => {
    // Scryfall: !"Acid Rain" is:unique finds nothing, its leg 44 the one paper printing
    // and me4 36 on Magic Online; !"Mardu Hateblade" is:unique finds it, its ktk 16y on
    // Arena alone but in the same set (Nov 2, 2026).
    expect(await names(`!"${ACID_RAIN}" is:unique`)).toEqual([]);
    expect(await names(`!"${HATEBLADE}" is:unique`)).toEqual([HATEBLADE]);
  });

  it("reads every printing of the card, whatever else the search matches", async () => {
    expect(await names("is:unique s:leg")).toEqual([HAG]);
    expect(await names("is:unique s:ice")).toEqual([]);
  });

  it("leaves out missing printings", async () => {
    await markMissing(database, [historyId("pxtc", "22")]);
    expect(await names("is:unique")).toEqual([AANG, HAG, LANDING, HATEBLADE]);
  });
});

describe("is:paperart", () => {
  it("finds every printing, as all our printings are paper ones", async () => {
    // Scryfall: is:paperart finds every printing, digital ones too (108,778, extras
    // left out), and -is:paperart none; !Whiteout is:paperart finds mb2 77, which has no
    // art (Nov 2, 2026).
    for (const search of ["is:paperart", "has:paperart"]) {
      expect(await names(search), search).toEqual(EVERY_CARD);
    }
    expect(await everyPrinting(`!${WHITEOUT} is:paperart`)).toEqual([
      `${WHITEOUT} ice 275`,
      `${WHITEOUT} mb2 77`,
    ]);
    for (const search of ["not:paperart", "-is:paperart"]) {
      expect(await names(search), search).toEqual([]);
    }
  });
});
