import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { suggest } from "@/db/search/suggest";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { editedLine, importSnapshot, suggestCardLines, suggestSetLines } from "./search-fixtures";
import { syntheticId } from "./scryfall-fixtures";

// Made-up cards at the edges of how suggest finds names (LOC-127): ten names starting a
// text, and nine; ten starting a text but for a mark only another name holds; and a typo
// match between suggest's bar, 0.5, and pg_trgm's own, 0.6.
let database: TestDatabase;

const bolt = suggestCardLines.find((line) => JSON.parse(line).name === "Lightning Bolt")!;
let made = 0;
const card = (name: string, rank: number) => {
  made++;
  return editedLine(bolt, 10 + made, {
    oracle_id: syntheticId(2000 + made),
    name,
    edhrec_rank: rank,
  });
};
const named = (start: string, count: number) =>
  Array.from({ length: count }, (_, n) => card(`${start} ${n}`, 100 + n));

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await importSnapshot(database, {
    sets: suggestSetLines,
    printings: [
      ...named("Qx", 10),
      card("Aqx Favourite", 1),
      ...named("Zv", 9),
      card("Azv Favourite", 1),
      ...named("Plusher", 10),
      card("Plus+Card", 200),
      card("Dragon 000", 300),
    ],
  });
});

afterAll(async () => {
  await database.close();
});

async function listed(text: string): Promise<string[]> {
  const answer = await suggest(database.db, text);
  if (answer.mode !== "name") throw new Error(`${text} reads as search syntax`);
  return answer.names.map(({ name, tier }) => `${name} ${tier}`);
}

it("lists ten names starting the text, before a more popular one holding it", async () => {
  expect(await listed("qx")).toEqual(Array.from({ length: 10 }, (_, n) => `Qx ${n} prefix`));
});

it("lists a name holding the text after nine starting it", async () => {
  expect(await listed("zv")).toEqual([
    ...Array.from({ length: 9 }, (_, n) => `Zv ${n} prefix`),
    "Azv Favourite infix",
  ]);
});

it("lists names starting the text without its mark as typos only", async () => {
  expect(await listed("plus+")).toEqual([
    "Plus+Card prefix",
    ...Array.from({ length: 9 }, (_, n) => `Plusher ${n} fuzzy`),
  ]);
});

it("lists a typo match under pg_trgm's own bar of 0.6: dragon wxyz is 0.58 from Dragon 000", async () => {
  expect(await listed("dragon wxyz")).toEqual(["Dragon 000 fuzzy"]);
});

it("leaves pg_trgm's bar as it was for the connection's next statement", async () => {
  await listed("dragon wxyz");
  const [setting] = await database.rows<{ bar: string }>(
    sql`SELECT current_setting('pg_trgm.word_similarity_threshold') AS bar`,
  );
  expect(setting?.bar).toBe("0.6");
});
