import { describe, expect, it } from "vitest";
import { expectFinds } from "./search-data";
import {
  editedLine,
  loadPrintings,
  loadSets,
  setIdOf,
  setListLines,
  setsLines,
} from "./search-fixtures";
import {
  database,
  everyPrinting,
  expectIgnored,
  expectNameSearch,
  names,
  searchSetData,
} from "./search-set-data";

// Blocks and set groups (#71), as Scryfall matches them (research note §1.6 and
// §2). Each expected list is worked out by hand from the fixture printings' and
// sets' Scryfall data.

searchSetData();

const ZENDIKAR_CARDS = ["Jace, the Mind Sculptor", "Pestilence Demon", "Plains"];

describe("b (block)", () => {
  it("takes the code of any set in the block and finds printings from every set in it", async () => {
    const zendikar = [
      ...["Jace, the Mind Sculptor wwk 31", "Pestilence Demon proe 124★"],
      ...["Pestilence Demon roe 124", "Plains zen 233a"],
    ];
    for (const text of ["b:wwk", "block:ZEN", "b=proe", "b:pzen"]) {
      expect((await everyPrinting(text)).sort(), text).toEqual(zendikar);
    }
    expect(await names("b:10e")).toEqual(["Cloud Sprite"]);
    expect(await names("b:ecc")).toEqual(["Sol Ring"]);
  });

  it("takes a set's name too, but not the block's", async () => {
    expect(await names('b:"Rise of the Eldrazi"')).toEqual(ZENDIKAR_CARDS);
    expect(await names('b:"core set"')).toEqual([]);
  });

  it("takes Scryfall's set nicknames and a set's squashed name, as s: does (#167)", async () => {
    expect(await names("b:tenth")).toEqual(["Cloud Sprite"]);
    expect(await names("b:riseoftheeldrazi")).toEqual(ZENDIKAR_CARDS);
  });

  // As on Scryfall, where b:"secret lair drop" shows sld's extras too.
  it("shows a set's extras by its name, as by its code (#167)", async () => {
    expect(await names('b:"Lorwyn Eclipsed Commander Tokens"')).toEqual(await names("b:tecc"));
    expect(await names("b:tecc")).toContain("Elemental");
  });

  // As on Scryfall: b:tecc is tecc and ecc, not the rest of ecc's Commander block.
  it("finds a set in no block, with its parent but not its children", async () => {
    expect(await everyPrinting("b:ecl")).toEqual(["Bloom Tender ecl 166"]);
    expect((await everyPrinting("b:pecl")).sort()).toEqual([
      ...["Bloom Tender ecl 166", "Bloom Tender pecl 166p"],
    ]);
    expect(await names("b:tecc")).toEqual(["Elemental", "Sol Ring"]);
  });

  // As on Scryfall, with no warning.
  it("finds nothing for a set the set list doesn't have", async () => {
    await expectFinds("b:zzz", []);
  });

  // As on Scryfall.
  it("keeps a set code's underscores and hyphens, unlike s:, but not the word's", async () => {
    await expectFinds("b:e_cc", []);
    expect(await names("g:e-cc")).toEqual([]);
    expect(await names("bl_ock:ecc")).toEqual(await names("b:ecc"));
    expect(await names("gr-oup:ecc")).toEqual(await names("g:ecc"));
  });

  it("searches a name for another comparison and warns on a pattern", async () => {
    await expectNameSearch("b>wwk", "bwwk");
    await expectIgnored("b:/wwk/", "b: takes no pattern");
  });

  // As on Scryfall, with no warning.
  it("keeps a comma, finding nothing with one, where s: reads sets between commas (#635)", async () => {
    for (const text of ["b:tenth,", 'b:"rise of the eldrazi,"', "g:tenth,", "g:10e,roe"]) {
      await expectFinds(text, []);
    }
  });
});

describe("b: and g: with a set's name", () => {
  // As on Scryfall.
  it("match it squashed, not as typed with a colon, comma, slash or ampersand (#635)", async () => {
    await loadSets(database, [
      JSON.stringify({
        ...(JSON.parse(setListLines[0]!) as Record<string, unknown>),
        id: setIdOf("tdd"),
        code: "tdd",
        name: "Duel Decks: Elves vs. Goblins",
        block_code: null,
      }),
    ]);
    const [cloudSprite] = setsLines.filter((line) => line.includes('"name": "Cloud Sprite"'));
    await loadPrintings(database, [editedLine(cloudSprite!, 1, { set: "tdd" })]);
    for (const word of ["b", "g"]) {
      expect(await names(`${word}:"Duel Decks: Elves vs. Goblins"`), word).toEqual([]);
      const squashed = await everyPrinting(`${word}:"Duel Decks Elves vs Goblins"`);
      expect(squashed, word).toEqual(["Cloud Sprite tdd s1"]);
    }
  });
});

describe("g (set group)", () => {
  // As on Scryfall. aecl is in the set list with no fixture printing.
  it("finds the set, its parent, its siblings and its children", async () => {
    expect((await everyPrinting("g:ecc")).sort()).toEqual([
      ...["Bloom Tender ecl 166", "Bloom Tender pecl 166p", "Elemental tecc 2", "Elk tecl 2"],
      ...["Sol Ring ecc 57"],
    ]);
    expect(await names("group=ECC")).toEqual(await names("g:ecc"));
  });

  // As on Scryfall.
  it("leaves out a grandchild and a grandparent", async () => {
    expect(await names("g:ecl")).toEqual(["Bloom Tender", "Elk", "Sol Ring"]);
    expect(await names("g:tecc")).toEqual(["Elemental", "Sol Ring"]);
    expect(await names("g:wwk")).toEqual(["Jace, the Mind Sculptor"]);
  });

  // As on Scryfall (#167).
  it("takes a set's name too, showing its extras as the code does", async () => {
    const byName = await names('g:"Lorwyn Eclipsed Commander"');
    expect(byName).toEqual(await names("g:ecc"));
    expect(byName).toContain("Elemental");
  });

  it("takes Scryfall's set nicknames too (#167)", async () => {
    expect(await names("g:tenth")).toEqual(["Cloud Sprite"]);
  });

  // As on Scryfall, with no warning.
  it("finds nothing for a set the set list doesn't have", async () => {
    await expectFinds("g:zzz", []);
  });

  it("searches a name for another comparison and warns on a pattern", async () => {
    await expectNameSearch("g!=ecc", "g=ecc");
    await expectIgnored("g:/ecc/", "g: takes no pattern");
  });
});
