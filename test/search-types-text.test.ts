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
      ["t:/land.*creature/", "not-built", "not built yet"],
      ["type:/legend/", "not-built", "not built yet"],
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
