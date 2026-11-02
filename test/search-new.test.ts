import { describe, expect, it } from "vitest";
import { everyPrinting, expectIgnored, find, names, others, searchData } from "./search-data";
import { firstPrintLines, historyLines, newPrintingLines } from "./search-fixtures";

// The new: words (#126): the printings that were a card's first at a rarity, with an
// artwork, by an artist, with a flavour text or in a frame, as Scryfall answers them
// (research note §2, "New printings"). The fixtures are the history test card's
// (historyLines: 14 of Shivan Dragon's printings, Legion's Landing, Whiteout and Brine
// Hag), and for printings out the same day, firstPrintLines and newPrintingLines.

searchData({
  printings: [...historyLines, ...firstPrintLines, ...newPrintingLines],
  control: "Brine Hag",
});

const SHIVAN = "Shivan Dragon";
const LANDING = "Legion's Landing // Adanto, the First Fort";
const WHITEOUT = "Whiteout";
const HAG = "Brine Hag";
const SHELOB = "Shelob, Child of Ungoliant";

const shown = (line: string) => {
  const printing = JSON.parse(line) as { name: string; set: string; collector_number: string };
  return `${printing.name} ${printing.set} ${printing.collector_number}`;
};
const EVERY_PRINTING = historyLines.map(shown).sort();

// The history fixture printings the search finds, as "name set number", sorted.
const historyPrintings = async (text: string) =>
  (await everyPrinting(text)).filter((printing) => EVERY_PRINTING.includes(printing));

describe("new:rarity", () => {
  it("finds each card's first printing at each rarity", async () => {
    // Scryfall: !"Shivan Dragon" new:rarity finds lea 174 (rare) and fdn 206, its first
    // uncommon (Nov 2, 2026).
    expect(await historyPrintings("new:rarity")).toEqual([
      `${HAG} leg 49`,
      `${LANDING} xln 22`,
      `${SHIVAN} fdn 206`,
      `${SHIVAN} lea 174`,
      `${WHITEOUT} ice 275`,
      `${WHITEOUT} mb2 77`,
    ]);
  });
});

describe("new:art", () => {
  it("finds each card's first printing with each artwork", async () => {
    // Scryfall: !"Shivan Dragon" new:art finds lea 174, 7ed 218 (not 218★, out the same
    // day), drb 13, slc 1993, and both sld 2759 and 7180, the same day with different
    // art; !Whiteout new:art finds ice 275, not mb2 77, which has no art (Nov 2, 2026).
    expect(await historyPrintings("new:art")).toEqual([
      `${HAG} leg 49`,
      `${LANDING} xln 22`,
      `${SHIVAN} 7ed 218`,
      `${SHIVAN} drb 13`,
      `${SHIVAN} lea 174`,
      `${SHIVAN} slc 1993`,
      `${SHIVAN} sld 2759`,
      `${SHIVAN} sld 7180`,
      `${WHITEOUT} ice 275`,
    ]);
  });
});

describe("new:frame", () => {
  it("finds each card's first printing in each frame", async () => {
    // Scryfall: !"Shivan Dragon" new:frame finds lea 174 (1993), 5ed 267 (1997, not its
    // variation 267†), 8ed 221★ (2003, not in these fixtures) and m15 281 (2015); an
    // inverted frame (slc 1993) is a frame effect, not a frame. !Whiteout new:frame finds
    // every printing (Nov 2, 2026).
    expect(await historyPrintings("new:frame")).toEqual([
      `${HAG} leg 49`,
      `${LANDING} xln 22`,
      `${SHIVAN} 5ed 267`,
      `${SHIVAN} 8ed 221`,
      `${SHIVAN} lea 174`,
      `${SHIVAN} m15 281`,
      `${WHITEOUT} ice 275`,
      `${WHITEOUT} mb2 77`,
    ]);
  });
});

describe("new:flavor", () => {
  it("finds each card's first printing with each flavour text, whatever its case", async () => {
    // Scryfall: !"Shivan Dragon" new:flavor finds lea 174, 7ed 218 and sld 2759 among
    // these, not 5ed 267, whose "most dragons" differs from lea's "most Dragons" only in
    // case; a printing with no flavour text is never new (!Whiteout new:flavor finds
    // nothing). !"Legion's Landing" new:flavor finds xln 22, its front face's (Nov 2,
    // 2026).
    expect(await historyPrintings("new:flavor")).toEqual([
      `${LANDING} xln 22`,
      `${SHIVAN} 7ed 218`,
      `${SHIVAN} lea 174`,
      `${SHIVAN} sld 2759`,
    ]);
  });
});

describe("new:flavor's text", () => {
  it("reads only letters and digits, and only the front face", async () => {
    // Scryfall: !"Diabolic Machine" new:flavor finds drk 101 alone, though 4ed 314
    // breaks its line before the speaker's name where drk 101 has a space, and !"Jade
    // Seedstones" new:flavor finds nothing, its flavour text being on its back face
    // (Nov 2, 2026).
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
  it("leaves out new art by an artist the card already had", async () => {
    // Scryfall's guide: "new:art -new:artist" finds new art by the same artist. Its
    // !"Shivan Dragon" new:artist finds 52 of the 54 printings, all but sld 7180 (Ian
    // Miller's second artwork, out the same day as sld 2759) and prm 62535 (Donato
    // Giancola's second, a digital printing); !Whiteout new:artist finds all three,
    // mb2 77 with no art or artist among them (Nov 2, 2026).
    expect(await historyPrintings("new:artist")).toEqual(
      EVERY_PRINTING.filter((printing) => printing !== `${SHIVAN} sld 7180`),
    );
    expect(await historyPrintings("new:art -new:artist")).toEqual([`${SHIVAN} sld 7180`]);
  });
});

describe("the new: words together", () => {
  it("mean not with a minus sign", async () => {
    // Scryfall: !"Shivan Dragon" -new:art finds the card through its other printings
    // (Nov 2, 2026).
    const newArt = await historyPrintings("new:art");
    expect(await historyPrintings("-new:art")).toEqual(others(EVERY_PRINTING, ...newArt));
    expect(await historyPrintings("-new:flavor -new:art s:mb2")).toEqual([`${WHITEOUT} mb2 77`]);
  });

  it("take the value in any case, and only : and =", async () => {
    // Scryfall: new=art and new:ART as new:art; new!=art and new>art find nothing, and
    // new:abc, new:flavour and new:/art/ are ignored with a warning (Nov 2, 2026).
    const newArt = await historyPrintings("new:art");
    expect(await historyPrintings("new=art")).toEqual(newArt);
    expect(await historyPrintings("new:ART")).toEqual(newArt);
    await expectIgnored("new!=art", 'new: takes only ":", "="');
    await expectIgnored("new>art", 'new: takes only ":", "="');
    await expectIgnored("new:abc", 'unknown value "abc" for new:');
    await expectIgnored("new:flavour", 'unknown value "flavour" for new:');
    await expectIgnored("new:/art/", "new: takes no pattern");
  });

  it("leave new:language ignored, for lack of every language's printings", async () => {
    const result = await find(`!"${HAG}" new:language`);
    expect(result.cards.map((card) => card.name)).toEqual([HAG]);
    expect(result.warnings).toEqual([
      {
        text: "new:language",
        kind: "no-data",
        reason: "it needs Scryfall's card file in every language, which we don't load",
      },
    ]);
  });
});

describe("art-series cards", () => {
  it("are never new", async () => {
    // Scryfall: layout:art_series new:art, new:frame, new:rarity and new:flavor find
    // nothing, nor layout:front_card new:art; layout:art_series -new:artist finds
    // nothing either (Nov 2, 2026).
    const nissa = "Nissa, Worldsoul Speaker // Nissa, Worldsoul Speaker";
    expect(await names(`!"${nissa}" include:extras`)).toEqual([nissa]);
    for (const value of ["art", "frame", "rarity", "flavor"]) {
      expect(await names(`!"${nissa}" new:${value} include:extras`), value).toEqual([]);
    }
    expect(await names(`!"${nissa}" new:artist include:extras`)).toEqual([nissa]);
  });
});

describe("printings out the same day", () => {
  it("count the older printing first, whatever Scryfall's reprint flag says", async () => {
    // Scryfall: !"Abhorrent Overlord" new:frame finds pths 75★, a reprint six days
    // older than ths 75, the new printing (Nov 2, 2026).
    expect(await everyPrinting('!"Abhorrent Overlord" new:frame')).toEqual([
      "Abhorrent Overlord pths 75★",
    ]);
  });

  it("go by Scryfall's reprint flag, then the collector number, then not a variation", async () => {
    // Scryfall: !"Spellbook Vendor" new:art finds woe 31, new, not the reprints pwoe 31p
    // and 31s; !"Trophy Mage" new:art finds aer 48, not paer 48; !"Nissa, Worldsoul
    // Speaker" new:art finds drc 13, not drc 29; and !"Storm Crow" new:art s:por finds
    // por 69, not its variation por 69d. Each pair came out the same day with the same
    // art (Nov 2, 2026).
    expect(await everyPrinting('!"Spellbook Vendor" new:art')).toEqual(["Spellbook Vendor woe 31"]);
    expect(await everyPrinting('!"Trophy Mage" new:art')).toEqual(["Trophy Mage aer 48"]);
    expect(await everyPrinting('!"Nissa, Worldsoul Speaker" new:art')).toEqual([
      "Nissa, Worldsoul Speaker drc 13",
    ]);
    expect(await everyPrinting('!"Storm Crow" new:art')).toEqual(["Storm Crow por 69"]);
    // !"Shelob, Child of Ungoliant" new:art and new:frame find pltr 230s, out the same
    // day as ltr 230 and 374, all three new.
    for (const value of ["art", "frame"]) {
      expect(await everyPrinting(`!"${SHELOB}" new:${value}`), value).toEqual([
        `${SHELOB} pltr 230s`,
      ]);
    }
  });

  it("put the new printing first for new:rarity, whatever its date, then not a promo", async () => {
    // Scryfall: !"Abhorrent Overlord" new:rarity finds ths 75, its new printing, not
    // pths 75★, a rare six days older; !"Diregraf Ghoul" new:rarity finds isd 97, not
    // pisd 97, and !"Silver Drake" new:rarity pls 125, not pmei 2000-2, a year older.
    // Its ties go by promo: !"Shelob, Child of Ungoliant" new:rarity finds ltr 230, not
    // pltr 230s (Nov 2, 2026).
    expect(await everyPrinting('!"Abhorrent Overlord" new:rarity')).toEqual([
      "Abhorrent Overlord ths 75",
    ]);
    expect(await everyPrinting(`!"${SHELOB}" new:rarity`)).toEqual([`${SHELOB} ltr 230`]);
  });
});
