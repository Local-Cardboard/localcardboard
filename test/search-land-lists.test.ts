import { describe, expect, it } from "vitest";
import { landNamesMatchingNoCard } from "@/db/search/is-words";
import { database, everyPrinting, expectNames, names, searchData } from "./search-data";
import {
  editedLine,
  landListLines,
  loadPrintings,
  searchLine,
  twoCardReversibleLine,
} from "./search-fixtures";

// The land nicknames (#127): lists of card names in data/land-lists.json (decision 64),
// as Scryfall answers them (research note §2, "Land nicknames"). has:x is is:x, and
// not:x is -is:x.

const WOLVES = "Tundra Wolves";
searchData({ printings: landListLines, control: WOLVES });

const REEF = "Shivan Reef";
const SEA = "Underground Sea";
const FALLS = "Sulfur Falls";
const TARN = "Scalding Tarn";
const VENTS = "Steam Vents";
const SLOUGH = "Canyon Slough";
const CANOPY = "Horizon Canopy";
const KAROO = "Karoo";
const SUITE = "Luxury Suite";
const SANCTUM = "Arcane Sanctum";
const SNARL = "Frostboil Snarl";
const TRIOME = "Ketria Triome";
const STREAM = "Prairie Stream";
const VAULT = "Mutavault";
const EVERY_CARD = [
  ...[SANCTUM, SLOUGH, SNARL, CANOPY, KAROO, TRIOME, SUITE, VAULT, STREAM, TARN, REEF],
  ...[VENTS, FALLS, WOLVES, SEA],
];

describe("the land nicknames", () => {
  it("each find the cards on their list", async () => {
    // Scryfall: is:fetchland, is:dual, is:shockland, is:checkland and is:painland give 10 cards
    // each, the cycle tags' cards.
    const lands = {
      fetchland: TARN,
      dual: SEA,
      shockland: VENTS,
      checkland: FALLS,
      painland: REEF,
    };
    for (const [word, card] of Object.entries(lands)) {
      expect(await names(`is:${word}`), word).toEqual([card]);
    }
  });

  it("find a card through every one of its printings, its reversible one too", async () => {
    // Scryfall: is:shockland s:ecl finds both Steam Vents ecl 267 and the reversible Steam
    // Vents // Steam Vents ecl 348.
    expect(await everyPrinting("is:fetchland")).toEqual([`${TARN} mh2 254`, `${TARN} zen 223`]);
    expect(await everyPrinting("is:shockland")).toEqual([
      `${VENTS} // ${VENTS} ecl 348`,
      `${VENTS} gpt 164`,
    ]);
  });

  it("requires the listed spelling even when an exact-name search finds both cards", async () => {
    const other = "Scalding tarn";
    await loadPrintings(database, [editedLine(searchLine("Shock"), 990, { name: other })]);
    expect(await names(`!"${TARN}"`)).toEqual(expect.arrayContaining([TARN, other]));
    expect(await names("is:fetchland")).toEqual([TARN]);
  });

  it("keeps a reversible printing with no shared oracle ID when the player excludes fetch lands", async () => {
    await loadPrintings(database, [twoCardReversibleLine()]);
    expect(await names("-is:fetchland is:reversible include:extras")).toContain(
      "Mechtitan // Mechtitan",
    );
  });

  it("each find the cards on their list by every one of their aliases", async () => {
    // Scryfall: is:bikeland, is:cycleland and is:bicycleland give 10 cards; is:bondland,
    // is:crowdland, is:bbdland and is:battlebondland 10; is:bounceland and is:karoo 17;
    // is:canopyland and is:canland 6, and is:canopy 6, nothing with -is:canopyland.
    await expectNames(["is:bikeland", "is:cycleland", "is:bicycleland"], [SLOUGH]);
    await expectNames(["is:bondland", "is:crowdland", "is:bbdland", "is:battlebondland"], [SUITE]);
    await expectNames(["is:bounceland", "is:karoo"], [KAROO]);
    await expectNames(["is:canopyland", "is:canland", "is:canopy", "is:canopy_land"], [CANOPY]);
    // Scryfall: is:manland gives is:creatureland's 50 cards, and each without the other
    // none (#131).
    await expectNames(["is:creatureland", "is:manland"], [VAULT]);
  });

  it("find the last nine lists' cards by every one of their aliases", async () => {
    // Scryfall: is:shadowland and is:snarl give 10 cards; is:tangoland and is:battleland 10;
    // is:tricycleland, is:trikeland and is:triome 10; is:triland 10, the Shards and Khans
    // three-colour taplands, not the triomes.
    await expectNames(["is:shadowland", "is:snarl"], [SNARL]);
    await expectNames(["is:tangoland", "is:battleland"], [STREAM]);
    await expectNames(["is:tricycleland", "is:trikeland", "is:triome"], [TRIOME]);
    expect(await names("is:triland")).toEqual([SANCTUM]);
  });

  it("take has: and not: as is: words do", async () => {
    // Scryfall: has:fetchland gives is:fetchland's 10 cards, and not:fetchland and
    // -is:fetchland every other card.
    expect(await names("has:dual")).toEqual([SEA]);
    const others = EVERY_CARD.filter((card) => card !== SEA);
    await expectNames(["not:dual", "-is:dual"], others);
  });
});

describe("landNamesMatchingNoCard", () => {
  it("names each listed card the database doesn't have, by its full name", async () => {
    const lists = [
      { nickname: "dual", names: [SEA, "Tundra"] },
      { nickname: "shockland", names: [VENTS, "Steam Vent"] },
    ];
    expect(await landNamesMatchingNoCard(database.db, lists)).toEqual([
      { nickname: "dual", name: "Tundra" },
      { nickname: "shockland", name: "Steam Vent" },
    ]);
  });

  it("finds every name a list holds", async () => {
    const lists = [{ nickname: "checkland", names: [FALLS] }];
    expect(await landNamesMatchingNoCard(database.db, lists)).toEqual([]);
  });
});
