import { describe, expect, it } from "vitest";
import { database, everyPrinting, names, searchData } from "./search-data";
import { firstPrintLines, historyId, historyLines, markMissing } from "./search-fixtures";

// is:reprint, is:firstprint, is:unique and is:paperart (#125), as Scryfall answers them
// (research note §2, "Reprints and first prints"). The fixtures are the history test
// card's (historyLines) and firstPrintLines; has:x is is:x, and not:x is -is:x.

const lines = [...historyLines, ...firstPrintLines];
searchData({ printings: lines, control: "Brine Hag" });

const SHIVAN = "Shivan Dragon";
const LANDING = "Legion's Landing // Adanto, the First Fort";
const WHITEOUT = "Whiteout";
const HAG = "Brine Hag";
const AANG = "Aang, Airbending Master";
const OVERLORD = "Abhorrent Overlord";
const TROPHY = "Trophy Mage";
const EVERY_CARD = [AANG, OVERLORD, HAG, LANDING, SHIVAN, TROPHY, WHITEOUT];

const shown = (line: string) => {
  const printing = JSON.parse(line) as { name: string; set: string; collector_number: string };
  return `${printing.name} ${printing.set} ${printing.collector_number}`;
};
const EVERY_PRINTING = lines.map(shown).sort();

// The printings Scryfall marks new in their set (`reprint` false).
const FIRST_PRINTS = [
  `${AANG} tle 171`,
  `${AANG} tle 74`,
  `${OVERLORD} ths 75`,
  `${HAG} leg 49`,
  `${LANDING} xln 22`,
  `${SHIVAN} lea 174`,
  `${TROPHY} aer 48`,
  `${WHITEOUT} ice 275`,
];
const REPRINTS = EVERY_PRINTING.filter((printing) => !FIRST_PRINTS.includes(printing));

describe("is:reprint and is:firstprint", () => {
  it("find the printings Scryfall marks as reprints, and the others", async () => {
    // Scryfall: is:reprint and has:reprint give 56,834 paper printings, not:reprint,
    // -is:reprint and is:firstprint 43,078, and is:firstprint is:reprint none (Nov 2,
    // 2026). !"Shivan Dragon" is:firstprint finds lea 174 alone.
    for (const search of ["is:reprint", "has:reprint", "not:firstprint", "-is:firstprint"]) {
      expect(await everyPrinting(search), search).toEqual(REPRINTS);
    }
    for (const search of ["is:firstprint", "has:firstprint", "not:reprint", "-is:reprint"]) {
      expect(await everyPrinting(search), search).toEqual(FIRST_PRINTS);
    }
  });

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
      expect(await names(search), search).toEqual([AANG, HAG]);
    }
    for (const search of ["not:unique", "-is:unique", "-is:onlyprint"]) {
      expect(await names(search), search).toEqual([OVERLORD, LANDING, SHIVAN, TROPHY, WHITEOUT]);
    }
  });

  it("reads every printing of the card, whatever else the search matches", async () => {
    expect(await names("is:unique s:leg")).toEqual([HAG]);
    expect(await names("is:unique s:ice")).toEqual([]);
  });

  it("leaves out missing printings", async () => {
    await markMissing(database, [historyId("mb2", "77")]);
    expect(await names("is:unique")).toEqual([AANG, HAG, WHITEOUT]);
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
