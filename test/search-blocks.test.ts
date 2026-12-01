import { describe, expect, it } from "vitest";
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
  find,
  names,
  searchSetData,
} from "./search-set-data";

// Blocks and set groups (#71), as Scryfall matches them (research note §1.6 and
// §2). Each expected list is worked out by hand from the fixture printings' and
// sets' Scryfall data.

searchSetData();

describe("b (block)", () => {
  it("takes the code of any set in the block and finds printings from every set in it", async () => {
    // Scryfall: b:wwk, b:zen, b:pzen and b:proe each give the Zendikar block's 701
    // printings (Oct 30, 2026).
    const zendikar = [
      "Jace, the Mind Sculptor wwk 31",
      "Pestilence Demon proe 124★",
      "Pestilence Demon roe 124",
      "Plains zen 233a",
    ];
    for (const text of ["b:wwk", "block:ZEN", "b=proe", "b:pzen"]) {
      expect((await everyPrinting(text)).sort(), text).toEqual(zendikar);
    }
    expect(await names("b:10e")).toEqual(["Cloud Sprite"]);
    expect(await names("b:ecc")).toEqual(["Sol Ring"]);
  });

  it("takes a set's name too, but not the block's", async () => {
    // Scryfall: b:"rise of the eldrazi" gives the Zendikar block's 701 printings, and
    // b:"core set" nothing (Oct 30, 2026).
    expect(await names('b:"Rise of the Eldrazi"')).toEqual([
      "Jace, the Mind Sculptor",
      "Pestilence Demon",
      "Plains",
    ]);
    expect(await names('b:"core set"')).toEqual([]);
  });

  it("takes Scryfall's set nicknames and a set's squashed name, as s: does (#167)", async () => {
    // Scryfall: b:alpha and b:limitededitionalpha give b:lea's 3,579 cards, and
    // b:"urzas saga" b:usg's 621 (Nov 3, 2026).
    expect(await names("b:tenth")).toEqual(["Cloud Sprite"]);
    expect(await names("b:riseoftheeldrazi")).toEqual([
      "Jace, the Mind Sculptor",
      "Pestilence Demon",
      "Plains",
    ]);
  });

  it("shows a set's extras by its name, as by its code (#167)", async () => {
    // Scryfall: b:"secret lair drop" and b:secretlair give b:sld's 1,827 cards, extras
    // among them, where s:"secret lair drop" gives 1,793 (Nov 3, 2026). b:tecc finds
    // the Elemental token.
    expect(await names('b:"Lorwyn Eclipsed Commander Tokens"')).toEqual(await names("b:tecc"));
    expect(await names("b:tecc")).toContain("Elemental");
  });

  it("finds a set in no block, with its parent but not its children", async () => {
    // Scryfall: b:ecl gives ecl's 408 printings alone, b:pecl 488 (pecl and ecl), and
    // b:tecc 189 (tecc and ecc, not the rest of ecc's Commander block) (Oct 30, 2026).
    expect(await everyPrinting("b:ecl")).toEqual(["Bloom Tender ecl 166"]);
    expect((await everyPrinting("b:pecl")).sort()).toEqual([
      "Bloom Tender ecl 166",
      "Bloom Tender pecl 166p",
    ]);
    expect(await names("b:tecc")).toEqual(["Elemental", "Sol Ring"]);
  });

  it("finds nothing for a set the set list doesn't have", async () => {
    // Scryfall: `b:zzz` finds nothing, with no warning (Oct 30, 2026).
    expect(await names("b:zzz")).toEqual([]);
    expect((await find("b:zzz")).warnings).toEqual([]);
  });

  it("keeps a set code's underscores and hyphens, unlike s:, but not the word's", async () => {
    // Scryfall: t:dragon b:kt_k and g:ec_c find nothing, with no warning; t:dragon
    // bl_ock:ktk gives t:dragon b:ktk's 38 cards, and gr_oup:ecc alone g:ecc's 502 (Nov
    // 23, 2026).
    expect(await names("b:e_cc")).toEqual([]);
    expect((await find("b:e_cc")).warnings).toEqual([]);
    expect(await names("g:e-cc")).toEqual([]);
    expect(await names("bl_ock:ecc")).toEqual(await names("b:ecc"));
    expect(await names("gr-oup:ecc")).toEqual(await names("g:ecc"));
  });

  it("searches a name for another comparison and warns on a pattern", async () => {
    await expectNameSearch("b>wwk", "bwwk");
    await expectIgnored("b:/wwk/", "b: takes no pattern");
  });

  it("keeps a comma, finding nothing with one, where s: reads sets between commas (#635)", async () => {
    // Scryfall: t:dragon b:dtk,m19, b:dtk,, b:alpha,, g:dtk, and g:dtk,m19 find nothing,
    // with no warning, and b:"Warhammer 40,000 Commander" and g: too, where t:dragon
    // s:dtk,m19 gives 39 cards (Nov 24, 2026).
    for (const text of ["b:tenth,", 'b:"rise of the eldrazi,"', "g:tenth,", "g:10e,roe"]) {
      expect(await names(text), text).toEqual([]);
      expect((await find(text)).warnings, text).toEqual([]);
    }
  });
});

describe("b: and g: with a set's name", () => {
  it("match it squashed, not as typed with a colon, comma, slash or ampersand (#635)", async () => {
    // Scryfall: t:elf b:"Duel Decks: Elves vs. Goblins" and g: find nothing, and t:elf
    // b:"Duel Decks Elves vs Goblins" gives dd1's 19 cards; g:"Warhammer 40,000 Commander",
    // b:"URL/Convention Promos" and b:"Global Series Jiang Yanggu & Mu Yanling" find
    // nothing, and g:"Warhammer 40000 Commander" gives 307, b:urlconventionpromos 18 and
    // b:"Global Series Jiang Yanggu Mu Yanling" 41 (Nov 24, 2026).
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
      expect(await everyPrinting(`${word}:"Duel Decks Elves vs Goblins"`), word).toEqual([
        "Cloud Sprite tdd s1",
      ]);
    }
  });
});

describe("g (set group)", () => {
  it("finds the set, its parent, its siblings and its children", async () => {
    // Scryfall: g:ecc gives 777 printings, from ecl, pecl, aecl, tecl, tecc and ecc
    // (Oct 30, 2026). aecl is in the set list with no fixture printing.
    expect((await everyPrinting("g:ecc")).sort()).toEqual([
      "Bloom Tender ecl 166",
      "Bloom Tender pecl 166p",
      "Elemental tecc 2",
      "Elk tecl 2",
      "Sol Ring ecc 57",
    ]);
    expect(await names("group=ECC")).toEqual(await names("g:ecc"));
  });

  it("leaves out a grandchild and a grandparent", async () => {
    // Scryfall: g:ecl s:tecc and g:tecc s:pecl find nothing; g:tecc gives tecc and
    // ecc's 189 printings (Oct 30, 2026).
    expect(await names("g:ecl")).toEqual(["Bloom Tender", "Elk", "Sol Ring"]);
    expect(await names("g:tecc")).toEqual(["Elemental", "Sol Ring"]);
    expect(await names("g:wwk")).toEqual(["Jace, the Mind Sculptor"]);
  });

  it("takes a set's name too, showing its extras as the code does", async () => {
    // Scryfall: g:"lorwyn eclipsed commander" gives g:ecc's 777 (Oct 30, 2026), and
    // g:"secret lair drop" and g:secretlair g:sld's 1,941, extras among them (Nov 3,
    // 2026; #167).
    expect(await names('g:"Lorwyn Eclipsed Commander"')).toEqual(await names("g:ecc"));
    expect(await names('g:"Lorwyn Eclipsed Commander"')).toContain("Elemental");
  });

  it("takes Scryfall's set nicknames too (#167)", async () => {
    // Scryfall: g:alpha gives g:lea's 290 cards, g:dar g:dom's 278 (Nov 3, 2026).
    expect(await names("g:tenth")).toEqual(["Cloud Sprite"]);
  });

  it("finds nothing for a set the set list doesn't have", async () => {
    // Scryfall: `t:pest or g:zzz` gives the Pests alone, with no warning (Oct 30, 2026).
    expect(await names("g:zzz")).toEqual([]);
    expect((await find("g:zzz")).warnings).toEqual([]);
  });

  it("searches a name for another comparison and warns on a pattern", async () => {
    await expectNameSearch("g!=ecc", "g=ecc");
    await expectIgnored("g:/ecc/", "g: takes no pattern");
  });
});
