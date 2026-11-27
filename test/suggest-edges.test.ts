import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { suggest } from "@/db/search/suggest";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { editedLine, importSnapshot, suggestCardLines, suggestSetLines } from "./search-fixtures";
import { syntheticId } from "./scryfall-fixtures";

// Made-up cards at the edges of how suggest finds names (LOC-127): ten names starting a
// text, and nine; more than ten, one of them exact and one a back face; ten starting a
// text but for a mark only another name holds; a typo match between suggest's bar, 0.5,
// and pg_trgm's own, 0.6; and cards whose two faces match as well as each other.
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
      card("Zyxal", 1),
      card("Front Card // Zyxal Back", 50),
      ...named("Zyxal", 10),
      ...named("Plusher", 10),
      card("Plus+Card", 200),
      card("Dragon 000", 300),
      ...Array.from({ length: 6 }, (_, n) => card(`Twin Zeta ${n} // Twin Beta ${n}`, 400 + n)),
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

it("marks an exact first name confident, and lists a card by its back face, among names starting the text", async () => {
  const answer = await suggest(database.db, "zyxal");
  if (answer.mode !== "name") throw new Error("zyxal reads as search syntax");
  expect(answer.confident).toBe(true);
  expect(answer.names.map(({ name, face, tier }) => `${name}, by ${face}, ${tier}`)).toEqual([
    "Zyxal, by Zyxal, exact",
    "Front Card // Zyxal Back, by Zyxal Back, prefix",
    ...Array.from({ length: 8 }, (_, n) => `Zyxal ${n}, by Zyxal ${n}, prefix`),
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

// The endpoint's time limit is a statement timeout, which Postgres starts again for each
// statement (TimedRead in src/db/query.ts): a second one would get the whole limit again.
it("reads each answer in one statement, whether ten names start the text or not", async () => {
  let statements = 0;
  const counted = new Proxy(database.db, {
    get(target, key, receiver) {
      if (key !== "execute") return Reflect.get(target, key, receiver);
      return (...args: Parameters<typeof target.execute>) => {
        statements++;
        return target.execute(...args);
      };
    },
  });
  for (const text of ["qx", "zv", "plus+", "dragon wxyz"]) {
    statements = 0;
    await suggest(counted, text);
    expect(statements, text).toBe(1);
  }
});

// Twin Zeta 0 and Twin Beta 0 are as long, and twin starts both and twim is as near both.
it.each(["twin", "twim"])(
  "lists a card whose two faces match %s as well as each other by its front face (LOC-140)",
  async (text) => {
    const answer = await suggest(database.db, text);
    if (answer.mode !== "name") throw new Error(`${text} reads as search syntax`);
    expect(answer.names.map(({ face }) => face)).toEqual(
      Array.from({ length: 6 }, (_, n) => `Twin Zeta ${n}`),
    );
  },
);
