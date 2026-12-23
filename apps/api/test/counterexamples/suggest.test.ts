import { afterAll, beforeAll, expect, it } from "vitest";
import { suggest } from "@/db/search/suggest";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import { importNamedCards, type NamedCard } from "../proofs/name-catalog";

// Each test states what the suggester should do and fails today. When a fix lands, its test
// goes red, so turn `it.fails` into `it` and keep it.

let database: TestDatabase;

const cards = (count: number, name: (n: number) => string, rank: number): NamedCard[] =>
  Array.from({ length: count }, (_, n) => ({ name: name(n), rank: rank + n }));

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await importNamedCards(database, [
    ...cards(150, (n) => `Ancient Dire Realm ${n + 100}`, 100),
    ...cards(250, (n) => `Dire Realm ${n + 250}`, 250),
    { name: "Sword of Fire and Ice", rank: 5000 },

    { name: "Might of the Meek", rank: 3904 },
    { name: "Might of the Masses", rank: 7788 },
  ]);
});

afterAll(async () => {
  await resetScryfall(database);
  await database.close();
});

async function names(text: string): Promise<string[]> {
  const answer = await suggest(database.db, text);
  if (answer.mode !== "name") throw new Error(`${text} was read as search syntax`);
  return answer.names.map(({ name }) => name);
}

// Every run of three typed letters is in over 400 names, and only the 400 most popular
// names with the rarest run are looked at.
it.fails("lists a name holding the typed letters before names that don't", async () => {
  expect((await names("irea"))[0]).toBe("Sword of Fire and Ice");
});

// At a likeness of 0.7 the whole name starts to count for more, which lowers the score
// when the words fit better than the whole name does. No guide says which of these two
// comes first, so ask before changing the weight.
it.fails("lists the closer and more popular of two names first", async () => {
  expect((await names("might of thq")).slice(0, 2)).toEqual([
    "Might of the Meek",
    "Might of the Masses",
  ]);
});
