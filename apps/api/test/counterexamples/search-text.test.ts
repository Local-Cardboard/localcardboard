import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { findWrittenCards } from "@/db/written-cards";
import { openTestDatabase, resetScryfall, type TestDatabase } from "../db";
import { syntheticId } from "../scryfall-fixtures";
import { editedLine, loadPrintings, searchLine, searchLines } from "../search-fixtures";

// Laws that reading a search or a deck list should keep and doesn't yet. Each test states
// the law and is expected to fail. When a fix turns one red, make it a plain `it` in the
// test file for the code it covers.

let database: TestDatabase;

const shock = searchLine("Shock");
const fireAndIce = searchLine("Fire // Ice");
const [fire, ice] = (JSON.parse(fireAndIce) as { card_faces: object[] }).card_faces;

// Two printings of Shock that share a set and collector number, as the glossary allows.
const TIED = [syntheticId(705), syntheticId(706)];
const tied = { set: "zzz", collector_number: "11" };

const madeUp = [
  editedLine(shock, 702, { flavor_name: "Big\u3000Blast" }),
  editedLine(shock, 704, { name: "Wide\u00a0Name", oracle_id: syntheticId(714) }),
  editedLine(fireAndIce, 703, {
    flavor_name: "Ash // Sleet // Smoke",
    card_faces: [
      { ...fire, flavor_name: "Bonfire" },
      { ...ice, flavor_name: "Glacier" },
    ],
  }),
  editedLine(shock, 705, tied),
  editedLine(shock, 706, tied),
];

beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  await loadPrintings(database, [...searchLines, ...madeUp]);
});

afterAll(async () => {
  await resetScryfall(database);
  await database.close();
});

async function find(text: string) {
  const result = await search(database.db, { text: `${text} include:unstocked` });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result;
}

async function written(name: string, more: { setCode?: string; collectorNumber?: string } = {}) {
  const [card] = await findWrittenCards(database.db, [{ section: "main", name, ...more }]);
  return card;
}

describe("a spelling suggestion", () => {
  // The rule in names.ts. The suggestion it leaves out here is a good one, so the fix may be
  // to change the rule.
  it.fails("is left out for name words in brackets, a phrase alone in them included", async () => {
    expect((await find("(lightening bolt) t:instant")).didYouMean).toBeUndefined();
    expect((await find('("lightening bolt") t:instant')).didYouMean).toBeUndefined();
  });
});

describe("a card written in a deck list", () => {
  it.fails("is found by a name with any kind of space in it, written the same", async () => {
    const names = ["Big\u3000Blast", "Wide\u00a0Name"];
    const found = [await written(names[0]!), await written(names[1]!)];
    expect(found).toMatchObject([
      { found: "card", name: "Shock" },
      { found: "card", name: "Wide\u00a0Name" },
    ]);
  });

  it.fails("is found by a face's flavour name the whole flavour name lacks", async () => {
    expect(await written("Sleet")).toMatchObject({ found: "card", name: "Fire // Ice" });
    expect(await written("Glacier")).toMatchObject({ found: "card", name: "Fire // Ice" });
  });

  it.fails("names the same printing each time when two share a set and number", async () => {
    const printing = async () => {
      const card = await written("Shock", { setCode: "zzz", collectorNumber: "11" });
      return card?.found === "card" ? card.printing?.scryfallId : undefined;
    };
    const first = await printing();
    expect(TIED).toContain(first);
    // Rewriting the row moves it behind the other in the table, as an import does.
    await database.rows(sql`UPDATE card_printing SET data = data || '{"edhrec_rank": 1}'
      WHERE scryfall_id = ${first!}`);
    expect(await printing()).toBe(first);
  });
});
