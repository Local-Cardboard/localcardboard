import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { findWrittenCards } from "@/db/written-cards";
import type { DeckEntry } from "@/lib/deck/deck-list";
import { openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import { syntheticId } from "./scryfall-fixtures";
import {
  criteriaLines,
  digitalKeywordLines,
  editedLine,
  extrasLines,
  loadPrintings,
  markMissing,
  printingId,
  searchLine,
  searchLines,
} from "./search-fixtures";

// How a deck list's entries are found (decision 127): by Scryfall ID, by a digital-only
// printing's ID, by set code and collector number, or by name.

let database: TestDatabase;

const oracleIdOf = (line: string) => (JSON.parse(line) as { oracle_id: string }).oracle_id;
const idOf = (line: string) => (JSON.parse(line) as { id: string }).id;

const shock = searchLine("Shock");
const superlatorium = criteriaLines.find((line) => line.includes('"The Superlatorium"'))!;
// A digital-only printing of Shock, which has a paper one.
const digitalShock = editedLine(shock, 301, { digital: true, games: ["arena"], set: "ana" });
// Another attraction named The Superlatorium, as Unfinity prints six.
const otherSuperlatorium = editedLine(superlatorium, 302, {
  oracle_id: syntheticId(303),
  set: "zzz",
});
// Shock printed with a collector number in capitals.
const shockInCapitals = editedLine(shock, 304, { set: "zzz", collector_number: "S304" });

const NOT_OURS = syntheticId(999);

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetScryfall(database);
  await loadPrintings(
    database,
    [...searchLines, ...extrasLines, superlatorium, otherSuperlatorium, shockInCapitals],
    { digital: [digitalShock, ...digitalKeywordLines] },
  );
});

afterAll(async () => {
  await database.close();
});

const entry = (written: Partial<DeckEntry> & { name: string }): DeckEntry => ({
  section: "main",
  quantity: 1,
  ...written,
});

async function found(written: Partial<DeckEntry> & { name: string }) {
  const [card] = await findWrittenCards(database.db, [entry(written)]);
  return card;
}

const card = (
  name: string,
  by: string,
  line: string,
  printing: { setCode: string; collectorNumber: string } | null,
) => ({
  found: "card",
  by,
  cardKey: oracleIdOf(line),
  name,
  printing: printing && { scryfallId: idOf(line), ...printing },
});

describe("an entry's Scryfall ID", () => {
  it("finds its shown printing, which it names", async () => {
    expect(await found({ name: "Shock", scryfallId: printingId("Shock") })).toEqual(
      card("Shock", "id", shock, { setCode: "m21", collectorNumber: "159" }),
    );
  });

  it("finds a printing with a content warning as not shown, never by its name", async () => {
    const id = printingId("Invoke Prejudice");
    expect(await found({ name: "Shock", scryfallId: id })).toEqual({ found: "not-shown" });
    expect(await found({ name: "Invoke Prejudice" })).toEqual({ found: "none" });
  });

  it("finds a missing printing's card by its shown printings, naming no printing", async () => {
    const lea = printingId("Lightning Bolt", "lea");
    await markMissing(database, [lea]);
    expect(await found({ name: "Lightning Bolt", scryfallId: lea })).toEqual(
      card("Lightning Bolt", "id", searchLine("Lightning Bolt", "lea"), null),
    );
    await markMissing(database, [printingId("Lightning Bolt", "m11")]);
    expect(await found({ name: "Lightning Bolt", scryfallId: lea })).toEqual({
      found: "not-shown",
    });
  });

  it("finds a digital-only printing's card by its paper printings", async () => {
    expect(await found({ name: "Shock", scryfallId: idOf(digitalShock) })).toEqual(
      card("Shock", "digital-id", shock, null),
    );
    const klement = digitalKeywordLines[0]!;
    expect(await found({ name: "Klement, Novice Acolyte", scryfallId: idOf(klement) })).toEqual({
      found: "digital-only",
    });
  });
});

describe("an entry's set code and collector number", () => {
  it("find the shown printing with them and the entry's name when its ID isn't ours", async () => {
    const written = { scryfallId: NOT_OURS, setCode: "M21", collectorNumber: "159" };
    expect(await found({ name: "Shock", ...written })).toEqual(
      card("Shock", "set-and-number", shock, { setCode: "m21", collectorNumber: "159" }),
    );
    expect(await found({ name: "Lightning Bolt", ...written })).toMatchObject({ by: "name" });
  });

  it("find a collector number written in other capitals", async () => {
    expect(await found({ name: "Shock", setCode: "zzz", collectorNumber: "s304" })).toEqual(
      card("Shock", "set-and-number", shockInCapitals, { setCode: "zzz", collectorNumber: "S304" }),
    );
  });
});

describe("an entry's name", () => {
  it("finds a card by its whole name before one with a face of that name", async () => {
    expect(await found({ name: "Lightning Bolt" })).toEqual(
      card("Lightning Bolt", "name", searchLine("Lightning Bolt", "m11"), null),
    );
    expect(await found({ name: "Ice" })).toEqual(
      card("Fire // Ice", "name", searchLine("Fire // Ice"), null),
    );
  });

  it("is folded as a typed exact name is", async () => {
    expect(await found({ name: "lim-dul’s HEX" })).toEqual(
      card("Lim-Dûl's Hex", "name", searchLine("Lim-Dûl's Hex"), null),
    );
  });

  it("finds an extra only in the tokens, planes and schemes sections", async () => {
    expect(await found({ name: "All in Good Time" })).toEqual({ found: "none" });
    expect(await found({ name: "All in Good Time", section: "schemes" })).toMatchObject({
      found: "card",
      by: "name",
    });
  });

  it("names several cards when none comes first, unless the entry's set picks one", async () => {
    const cards = [superlatorium, otherSuperlatorium].map((line) => ({
      cardKey: oracleIdOf(line),
      name: "The Superlatorium",
    }));
    const attraction = { name: "The Superlatorium", section: "attractions" as const };
    expect(await found(attraction)).toEqual({
      found: "several",
      cards: cards.sort((a, b) => a.cardKey.localeCompare(b.cardKey)),
    });
    expect(await found({ ...attraction, setCode: "zzz" })).toEqual(
      card("The Superlatorium", "name", otherSuperlatorium, null),
    );
  });

  it("finds nothing for a name no shown printing has", async () => {
    expect(await found({ name: "Not A Card" })).toEqual({ found: "none" });
    expect(await found({ name: "…" })).toEqual({ found: "none" });
  });
});

describe("a deck list's entries", () => {
  it("are found in their order, each its own way", async () => {
    const entries = [
      entry({ name: "Not A Card" }),
      entry({ name: "Shock", scryfallId: printingId("Shock") }),
      entry({ name: "Lightning Bolt" }),
    ];
    const cards = await findWrittenCards(database.db, entries);
    expect(cards.map((card) => (card.found === "card" ? card.by : card.found))).toEqual([
      "none",
      "id",
      "name",
    ]);
    expect(await findWrittenCards(database.db, [])).toEqual([]);
  });
});
