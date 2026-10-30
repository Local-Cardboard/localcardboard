import { describe, expect, it } from "vitest";
import { everyPrinting, expectIgnored, find, names, searchSetData } from "./search-set-data";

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

  it("takes only : and =, and no pattern", async () => {
    await expectIgnored("b>wwk", 'b: takes only ":", "="');
    await expectIgnored("b:/wwk/", "b: takes no pattern");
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

  it("takes a set's name too", async () => {
    // Scryfall: g:"lorwyn eclipsed commander" gives g:ecc's 777 (Oct 30, 2026). A set
    // named by its name doesn't show its extras, as a code does (#98), so the tokens
    // need t:token.
    expect(await names('g:"Lorwyn Eclipsed Commander"')).toEqual(await names("g:ecc -t:token"));
    expect(await names('g:"Lorwyn Eclipsed Commander" t:token')).toEqual(
      await names("g:ecc t:token"),
    );
  });

  it("finds nothing for a set the set list doesn't have", async () => {
    // Scryfall: `t:pest or g:zzz` gives the Pests alone, with no warning (Oct 30, 2026).
    expect(await names("g:zzz")).toEqual([]);
    expect((await find("g:zzz")).warnings).toEqual([]);
  });

  it("takes only : and =, and no pattern", async () => {
    await expectIgnored("g!=ecc", 'g: takes only ":", "="');
    await expectIgnored("g:/ecc/", "g: takes no pattern");
  });
});
