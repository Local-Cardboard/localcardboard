import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import { editedLine, importSnapshot, setListLines, setsLines, textLines } from "./search-fixtures";

// The search fixtures' printings and sets go in through the Scryfall import, as one
// snapshot of the fake Scryfall (#426).

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetScryfall(database);
});

afterAll(async () => {
  await database.close();
});

const names = async (text: string) => {
  const result = await search(database.db, { text: `${text} include:unstocked` });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result.cards.map((card) => card.name);
};

describe("importSnapshot", () => {
  it("stores the printings, sets, keywords and types as the Scryfall import does", async () => {
    await importSnapshot(database, { sets: setListLines, printings: [...setsLines, ...textLines] });
    const [run] = await database.rows<{ source: string; status: string; kept: number }>(
      sql`SELECT source, status, (counts->>'kept')::int AS kept FROM import_run`,
    );
    expect(run).toEqual({ source: "scryfall", status: "succeeded", kept: 20 });
    // A set from the set list, a keyword a printing lists and a type from Scryfall's
    // catalogs, each found as after a real import.
    expect(await names("e:wwk")).toEqual(["Jace, the Mind Sculptor"]);
    expect(await names("kw:modular")).toEqual(["Arcbound Ravager"]);
    expect(await names("t:vampire")).toEqual([
      "Edgar Markov",
      "Voldaren Bloodcaster // Bloodbat Summoner",
    ]);
  });

  it("fails on a printing the import would skip as an odd record, naming it", async () => {
    const odd = editedLine(textLines[0]!, 426, { name: undefined });
    await expect(importSnapshot(database, { printings: [textLines[1]!, odd] })).rejects.toThrow(
      /fixture printings the Scryfall import skipped:.*"line":2/,
    );
  });

  it("fails on a printing the import skips as not in paper", async () => {
    const digital = editedLine(textLines[0]!, 427, { digital: true });
    await expect(importSnapshot(database, { printings: [textLines[1]!, digital] })).rejects.toThrow(
      "fixture printings the Scryfall import skipped: 1 not in paper",
    );
  });
});
