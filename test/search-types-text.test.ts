import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { loadPrintings, searchLines, textLines } from "./search-fixtures";

// The type line and text words (#39, built in parts: #63 onward), as Scryfall matches
// them (research note §1.3, §2 and §6). Each expected list is worked out by hand from
// the fixture printings' Scryfall data.

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadPrintings(database, [...searchLines, ...textLines]);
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

const WESTVALE = "Westvale Abbey // Ormendahl, Profane Prince";

describe("t: patterns", () => {
  it("runs over the whole type line across faces", async () => {
    expect(await names('!"Westvale Abbey" t:/land.*creature/')).toEqual([WESTVALE]);
    expect(await names("t:/land \\/\\/ legendary/")).toEqual([WESTVALE]);
  });

  it("ignores capitals", async () => {
    expect(await names("t:/LEGENDARY/")).toEqual(await names("t:legendary"));
  });

  it("anchors at the start and end of the type line", async () => {
    // In Scryfall's name order, which ignores spaces.
    expect(await names("type:/^instant$/")).toEqual([
      "Abrupt Decay",
      "A Good Day to Die",
      "Lightning Bolt",
      "Shock",
    ]);
  });

  it("reads \\b as a word boundary", async () => {
    expect(await names("t:/\\bspy\\b/")).toEqual(["Agents of HYDRA"]);
    expect(await names("t:/\\bsp\\b/")).toEqual([]);
    expect(await names("t:/\\yspy\\y/")).toEqual(["Agents of HYDRA"]);
  });

  // Type lines hold no symbols, so these only show PostgreSQL takes each expansion.
  it("takes Scryfall's shorthands", async () => {
    for (const shorthand of ["sm", "sc", "ss", "smr", "smh", "smp", "spt", "spp", "smm"]) {
      const result = await find(`t:/\\${shorthand}/ or t:lizard`);
      expect(result.warnings, shorthand).toEqual([]);
      expect(result.cards.map((card) => card.name)).toEqual(["Sprouting Thrinax"]);
    }
  });

  it("rejects a card when negated if any face matches", async () => {
    expect(await names('!"Westvale Abbey" -t:/creature/')).toEqual([]);
    expect(await names('!"Westvale Abbey" -t:/instant/')).toEqual([WESTVALE]);
  });
});

describe("t: (type line)", () => {
  it("matches a word in the type line, whatever its capitals", async () => {
    expect(await names("t:legendary")).toEqual([
      "Agent Venom",
      "Alirios, Enraptured",
      "Edgar Markov",
      "Lim-Dûl the Necromancer",
      WESTVALE,
    ]);
    expect(await names("type:LEGENDARY")).toEqual(await names("t:legendary"));
  });

  it("takes part of a word", async () => {
    expect(await names("t:legend")).toEqual(await names("t:legendary"));
    expect(await names("t:goyf")).toEqual([]);
    expect(await names("t:ephil")).toEqual(["Glint-Eye Nephilim"]);
  });

  it("takes a quoted phrase, with the type line's own spaces and dash", async () => {
    expect(await names('t:"legendary creature — human"')).toEqual([
      "Alirios, Enraptured",
      "Lim-Dûl the Necromancer",
    ]);
    expect(await names('t:"creature human"')).toEqual([]);
    expect(await names('t:"artifact creature"')).toEqual(["Arcbound Ravager"]);
  });

  it("matches the whole type line across both faces", async () => {
    expect(await names('!"Westvale Abbey" t:legendary')).toEqual([WESTVALE]);
    expect(await names('!"Westvale Abbey" t:land')).toEqual([WESTVALE]);
    expect(await names('t:"land // legendary"')).toEqual([WESTVALE]);
    expect(await names('t:"siege // creature"')).toEqual([
      "Invasion of Zendikar // Awakened Skyclave",
    ]);
  });

  it("rejects a card when negated if any face matches", async () => {
    expect(await names('!"Westvale Abbey" -t:creature')).toEqual([]);
    expect(await names('!"Westvale Abbey" -t:land')).toEqual([]);
    expect(await names('!"Westvale Abbey" -t:instant')).toEqual([WESTVALE]);
    expect(await names("bolt -t:instant")).toEqual(["Boltwing Marauder", "Firebolt"]);
  });

  it("takes = as :, as Scryfall does", async () => {
    expect(await names("t=legendary")).toEqual(await names("t:legendary"));
  });

  it("takes % and _ as written", async () => {
    expect(await names("t:%")).toEqual([]);
    expect(await names("t:_and")).toEqual([]);
  });

  it("ignores what it can't search, with a warning, and searches the rest", async () => {
    for (const [text, kind, reason] of [
      ["t>land", "unknown", 't: takes only ":", "="'],
      // PostgreSQL's own words for what's wrong, as on Scryfall (Oct 30, 2026).
      ["t:/(/", "invalid", "invalid pattern: parentheses () not balanced"],
      ["type:/[a/", "invalid", "invalid pattern: brackets [] not balanced"],
    ]) {
      const result = await find(`${text} t:lizard`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Sprouting Thrinax"]);
      expect(result.warnings, text).toEqual([{ text, kind, reason }]);
    }
  });
});
