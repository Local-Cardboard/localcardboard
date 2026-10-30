import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { loadPrintings, lookLines } from "./search-fixtures";

// Who drew a printing and how it looks (#41, built in parts from #78), as Scryfall
// matches them (research note §1.9 and §2). Each expected list is worked out by hand
// from the fixture printings' Scryfall data (lookLines).

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadPrintings(database, lookLines);
});

afterAll(async () => {
  await database.close();
});

// These tests load no stock, so they search every card (decision 60).
async function find(text: string) {
  const result = await search(database.db, { text: `${text} include:unstocked` });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result;
}

const names = async (text: string) => (await find(text)).cards.map((card) => card.name);

// Ignored with the warning, while the rest of the search (`!Island`) runs.
async function expectIgnored(text: string, reason: string) {
  const result = await find(`!Island ${text}`);
  expect(
    result.cards.map((card) => card.name),
    text,
  ).toEqual(["Island"]);
  expect(result.warnings, text).toEqual([{ text, kind: "unknown", reason }]);
}

const OJER = "Ojer Kaslem, Deepest Growth // Temple of Cultivation";
const DELVER = "Delver of Secrets // Insectile Aberration";
const ILLUSION = "Illusion // Reality";
const EVERY_CARD = [
  "Abattoir Ghoul",
  "Anger",
  "Craterhoof Behemoth",
  DELVER,
  "Dungeon of the Mad Mage",
  ILLUSION,
  "Island",
  "Mountain",
  OJER,
];

describe("a (artist)", () => {
  it("matches inside the artist, ignoring capitals, accents, spaces and punctuation", async () => {
    // Scryfall: a:avon, a:"john avon", a:johnavon and a:AVON give the same 1,455
    // printings; a:baga finds Volkan Baǵa, a:grantwest and a:"age 52" Lars Grant-West,
    // age 52 (Oct 30, 2026).
    for (const text of ["a:avon", 'a:"john avon"', "a:johnavon", "a:AVON", 'artist="John Avon"']) {
      expect(await names(text), text).toEqual([ILLUSION, "Island"]);
    }
    expect(await names('a:"avon john"')).toEqual([]);
    expect(await names("a:baga")).toEqual(["Abattoir Ghoul"]);
    expect(await names('a:"volkan baǵa"')).toEqual(["Abattoir Ghoul"]);
    for (const text of ["a:grantwest", 'a:"grant-west"', 'a:"age 52"']) {
      expect(await names(text), text).toEqual(["Craterhoof Behemoth"]);
    }
  });

  it("matches any of a printing's artists, on either face", async () => {
    // Scryfall: !"Ojer Kaslem, Deepest Growth" a:mendoza and a:lockwood find lci 318,
    // whose faces have different artists; a:"avon & david" finds Illusion // Reality,
    // by John Avon & David Martin (Oct 30, 2026).
    expect(await names("a:mendoza")).toEqual([OJER]);
    expect(await names('a:"clint lockwood"')).toEqual([OJER]);
    expect(await names("a:okumura")).toEqual(["Anger"]);
    expect(await names("a:shimizu")).toEqual(["Anger"]);
    expect(await names('a:"david martin"')).toEqual([ILLUSION]);
    expect(await names('a:"avon & david"')).toEqual([ILLUSION]);
    expect(await names('a:"hari deepti"')).toEqual(["Mountain"]);
    expect(await names("a:hamm")).toEqual([DELVER]);
  });

  it("rejects a printing with the artist on any face when negated", async () => {
    // Scryfall: !"Ojer Kaslem, Deepest Growth" -a:mendoza leaves out the printings by
    // Lockwood & Mendoza, and !Anger s:sld cn:2375 -a:okumura finds nothing (Oct 30,
    // 2026).
    const others = (...left: string[]) => EVERY_CARD.filter((name) => !left.includes(name));
    expect(await names('-a:"john avon"')).toEqual(others(ILLUSION, "Island"));
    expect(await names("-a:mendoza")).toEqual(others(OJER));
    expect(await names("-a:okumura")).toEqual(others("Anger"));
    expect(await names('a:"john avon" -a:"david martin"')).toEqual(["Island"]);
  });

  it("matches every printing with a value of no letter or digit", async () => {
    // Scryfall: t:pest a:"&" gives every Pest printing (Oct 30, 2026).
    expect(await names('a:"&"')).toEqual(EVERY_CARD);
  });

  it("ignores a pattern, and any comparison but : and =", async () => {
    // Scryfall: t:pest a:/avon/ gives the Pests and "Unknown regular expression keyword
    // “a”"; t:pest or a>avon gives the Pests alone (Oct 30, 2026).
    await expectIgnored("a:/avon/", "a: takes no pattern");
    await expectIgnored("artist:/avon/", "a: takes no pattern");
    await expectIgnored("a>avon", 'a: takes only ":", "="');
    await expectIgnored("a!=avon", 'a: takes only ":", "="');
  });
});

describe("artists", () => {
  it("counts the printing's artists, with every comparison", async () => {
    // Scryfall: different artists on two faces count 2 (Ojer Kaslem, lci 318), one
    // artist on both faces 1 (Delver of Secrets, isd 51), two on one face 2 (Anger, sld
    // 2375), Hari & Deepti 1, and a printing with no artist 0 (Dungeon of the Mad Mage);
    // artists<1.5 and artists>=1.5 compare decimals (Oct 30, 2026).
    const TWO = ["Anger", ILLUSION, OJER];
    expect(await names("artists>1")).toEqual(TWO);
    expect(await names("artists=2")).toEqual(TWO);
    expect(await names("artists:2")).toEqual(TWO);
    expect(await names("artists>=1.5")).toEqual(TWO);
    expect(await names("artists>2")).toEqual([]);
    expect(await names("artists=0")).toEqual(["Dungeon of the Mad Mage"]);
    expect(await names("artists<1")).toEqual(["Dungeon of the Mad Mage"]);
    expect(await names("artists=1")).toEqual([
      "Abattoir Ghoul",
      "Craterhoof Behemoth",
      DELVER,
      "Island",
      "Mountain",
    ]);
    expect(await names("artists!=1")).toEqual(["Anger", "Dungeon of the Mad Mage", ILLUSION, OJER]);
    expect(await names("artists<=1 artists>0")).toEqual(await names("artists=1"));
    expect(await names("-artists>1")).toEqual(await names("artists<=1"));
  });

  it("ignores a value that isn't a number, a plus sign, and a pattern", async () => {
    // Scryfall: t:pest artists:abc is ignored ("Unknown keyword “artists”"), and so is
    // !"Sol Ring" artists=+1 (Oct 30, 2026).
    await expectIgnored("artists:abc", 'artists: "abc" isn\'t a number');
    await expectIgnored("artists=+1", 'artists: "+1" has a plus sign');
    await expectIgnored("artists:/1/", "artists: takes no pattern");
  });
});
