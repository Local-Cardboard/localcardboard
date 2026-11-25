import { describe, expect, it } from "vitest";
import { editedLine, loadPrintings, setsLines } from "./search-fixtures";
import {
  EMERITUS,
  database,
  expectIgnored,
  find,
  names,
  printings,
  searchSetData,
} from "./search-set-data";

// Rarity and EDHREC rank (#72), as Scryfall matches them (research note §1.7 and
// §2). Each expected list is worked out by hand from the fixture printings'
// Scryfall data.

searchSetData();

describe("r (rarity)", () => {
  it("takes a rarity's name or letter, whatever its capitals", async () => {
    expect(await names("r:mythic")).toEqual(["Bloom Tender", EMERITUS, "Jace, the Mind Sculptor"]);
    expect(await names("rarity=M")).toEqual(["Bloom Tender", EMERITUS, "Jace, the Mind Sculptor"]);
    expect(await names("r:u")).toEqual(["Sol Ring"]);
    expect(await names("r:rare")).toEqual(["Pestilence Demon"]);
    expect(await names("r:c -t:token")).toEqual(["Cloud Sprite", "Plains"]);
    expect(await names("r:special")).toEqual([]);
  });

  it("compares in Scryfall's order: common, uncommon, rare, special, mythic, bonus", async () => {
    // Scryfall: r>rare r<mythic finds the 358 special printings, and r>mythic the 9
    // bonus ones (Oct 30, 2026).
    const sprite = setsLines.find((line) => line.includes('"name": "Cloud Sprite"'));
    const plains = setsLines.find((line) => line.includes('"name": "Plains"'));
    await loadPrintings(database, [
      editedLine(sprite!, 1, { rarity: "special" }),
      editedLine(plains!, 2, { rarity: "bonus" }),
    ]);
    expect(await printings("r>rare r<mythic")).toEqual(["Cloud Sprite 10e s1"]);
    expect(await printings("r:s")).toEqual(["Cloud Sprite 10e s1"]);
    expect(await printings("r>mythic")).toEqual(["Plains zen s2"]);
    expect(await printings("r=b")).toEqual(["Plains zen s2"]);
    expect(await names("r>=r -t:token")).toEqual([
      "Bloom Tender",
      "Cloud Sprite",
      EMERITUS,
      "Jace, the Mind Sculptor",
      "Pestilence Demon",
      "Plains",
    ]);
    expect(await names("r<=u -t:token")).toEqual(["Cloud Sprite", "Plains", "Sol Ring"]);
    expect(await names("r!=common -t:token")).toEqual([
      "Bloom Tender",
      "Cloud Sprite",
      EMERITUS,
      "Jace, the Mind Sculptor",
      "Pestilence Demon",
      "Plains",
      "Sol Ring",
    ]);
  });

  it("ignores a rarity Scryfall doesn't have, or a pattern, with a warning", async () => {
    // Scryfall: `r:zzz` warns "Unknown rarity “zzz.”", and `r:/rare/` "Unknown regular
    // expression keyword “r”" (Oct 30, 2026).
    await expectIgnored("r:zzz", 'unknown value "zzz" for r:');
    await expectIgnored("r:/rare/", "r: takes no pattern");
  });
});

describe("edhrec (EDHREC rank)", () => {
  // The fixtures' ranks: Sol Ring 1, Bloom Tender 249, Jace 3262, Emeritus 6645,
  // Pestilence Demon 10457, Cloud Sprite 21442; Plains and the tokens have none.
  it("works with every comparison", async () => {
    expect(await names("edhrec<100")).toEqual(["Sol Ring"]);
    expect(await names("edhrec:1")).toEqual(["Sol Ring"]);
    expect(await names("edhrecrank=249")).toEqual(["Bloom Tender"]);
    expect(await names("edhrec<=249")).toEqual(["Bloom Tender", "Sol Ring"]);
    expect(await names("edhrec>10457")).toEqual(["Cloud Sprite"]);
    expect(await names("edhrec>=10457")).toEqual(["Cloud Sprite", "Pestilence Demon"]);
    expect(await names("edhrec>249 edhrec<10000")).toEqual([EMERITUS, "Jace, the Mind Sculptor"]);
    // Scryfall: edhrec<1.5 finds Sol Ring (Oct 30, 2026).
    expect(await names("edhrec<1.5")).toEqual(["Sol Ring"]);
  });

  it("never matches a card without a rank, as a basic land", async () => {
    // Scryfall: !"Plains" edhrec>=0 finds nothing, and edhrec!=1 t:pest finds the
    // Pests it ranks (Oct 30, 2026).
    expect(await names("edhrec!=1")).toEqual([
      "Bloom Tender",
      "Cloud Sprite",
      EMERITUS,
      "Jace, the Mind Sculptor",
      "Pestilence Demon",
    ]);
    expect(await names("edhrec>=0 or edhrec<0")).not.toContain("Plains");
    // A minus sign means "not", as Scryfall's syntax guide says (research note §2).
    // The tokens are extras, shown when the search names them (#98).
    expect(await names("-edhrec>0")).toEqual(["Plains"]);
    expect(await names("-edhrec>0 or t:token")).toEqual(["Elemental", "Elk", "Plains"]);
  });

  it("ignores a value that isn't a number, or a pattern, with a warning", async () => {
    // Scryfall: `edhrec:abc` and `edhrec:/1/` are ignored with a warning (Oct 30, 2026).
    await expectIgnored("edhrec:abc", 'edhrec: "abc" isn\'t a number or a stat');
    await expectIgnored("edhrec:/1/", "edhrec: takes no pattern");
  });

  it("ignores a plus sign with : or =, and finds nothing with it otherwise", async () => {
    // Scryfall: !"Sol Ring" edhrec=+1 is ignored ("Unknown keyword “edhrec”"), and
    // edhrec<+2 finds nothing, with no warning (Oct 30, 2026; research note §2).
    await expectIgnored("edhrec=+1", 'edhrec: "+1" has a plus sign');
    const result = await find('!"Sol Ring" edhrec<+2');
    expect(result.cards).toEqual([]);
    expect(result.warnings).toEqual([]);
  });
});
