import { describe, expect, it } from "vitest";
import { landNamesMatchingNoCard } from "@/db/search/land-lists";
import { database, everyPrinting, names, searchData } from "./search-data";
import { landListLines } from "./search-fixtures";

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
  SANCTUM,
  SLOUGH,
  SNARL,
  CANOPY,
  KAROO,
  TRIOME,
  SUITE,
  VAULT,
  STREAM,
  TARN,
  REEF,
  VENTS,
  FALLS,
  WOLVES,
  SEA,
];

describe("the land nicknames", () => {
  it("each find the cards on their list", async () => {
    // Scryfall: is:fetchland, is:dual, is:shockland, is:checkland and is:painland give
    // 10 cards each, the cycle tags' cards (Nov 2, 2026).
    expect(await names("is:fetchland")).toEqual([TARN]);
    expect(await names("is:dual")).toEqual([SEA]);
    expect(await names("is:shockland")).toEqual([VENTS]);
    expect(await names("is:checkland")).toEqual([FALLS]);
    expect(await names("is:painland")).toEqual([REEF]);
  });

  it("find a card through every one of its printings, its reversible one too", async () => {
    // Scryfall: is:shockland s:ecl finds both Steam Vents ecl 267 and the reversible
    // Steam Vents // Steam Vents ecl 348 (Nov 2, 2026).
    expect(await everyPrinting("is:fetchland")).toEqual([`${TARN} mh2 254`, `${TARN} zen 223`]);
    expect(await everyPrinting("is:shockland")).toEqual([
      `${VENTS} // ${VENTS} ecl 348`,
      `${VENTS} gpt 164`,
    ]);
  });

  it("each find the cards on their list by every one of their aliases", async () => {
    // Scryfall: is:bikeland, is:cycleland and is:bicycleland give 10 cards; is:bondland,
    // is:crowdland, is:bbdland and is:battlebondland 10; is:bounceland and is:karoo 17;
    // is:canopyland and is:canland 6 (Nov 2, 2026), and is:canopy 6, nothing with
    // -is:canopyland (Nov 23, 2026).
    for (const word of ["bikeland", "cycleland", "bicycleland"]) {
      expect(await names(`is:${word}`)).toEqual([SLOUGH]);
    }
    for (const word of ["bondland", "crowdland", "bbdland", "battlebondland"]) {
      expect(await names(`is:${word}`)).toEqual([SUITE]);
    }
    for (const word of ["bounceland", "karoo"]) {
      expect(await names(`is:${word}`)).toEqual([KAROO]);
    }
    for (const word of ["canopyland", "canland", "canopy", "canopy_land"]) {
      expect(await names(`is:${word}`)).toEqual([CANOPY]);
    }
    // Scryfall: is:manland gives is:creatureland's 50 cards, and each without the other
    // none (Nov 2, 2026; #131).
    for (const word of ["creatureland", "manland"]) {
      expect(await names(`is:${word}`)).toEqual([VAULT]);
    }
  });

  it("find the last nine lists' cards by every one of their aliases", async () => {
    // Scryfall: is:shadowland and is:snarl give 10 cards; is:tangoland and is:battleland
    // 10; is:tricycleland, is:trikeland and is:triome 10; is:triland 10, the Shards and
    // Khans three-colour taplands, not the triomes (Nov 2, 2026).
    for (const word of ["shadowland", "snarl"]) {
      expect(await names(`is:${word}`)).toEqual([SNARL]);
    }
    for (const word of ["tangoland", "battleland"]) {
      expect(await names(`is:${word}`)).toEqual([STREAM]);
    }
    for (const word of ["tricycleland", "trikeland", "triome"]) {
      expect(await names(`is:${word}`)).toEqual([TRIOME]);
    }
    expect(await names("is:triland")).toEqual([SANCTUM]);
  });

  it("take has: and not: as is: words do", async () => {
    // Scryfall: has:fetchland gives is:fetchland's 10 cards, and not:fetchland and
    // -is:fetchland every other card (Nov 2, 2026).
    expect(await names("has:dual")).toEqual([SEA]);
    const others = EVERY_CARD.filter((card) => card !== SEA);
    expect(await names("not:dual")).toEqual(others);
    expect(await names("-is:dual")).toEqual(others);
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
