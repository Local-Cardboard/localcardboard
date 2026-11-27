import { afterAll, beforeAll, expect, it } from "vitest";
import { suggest } from "@/db/search/suggest";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { editedLine, importSnapshot, suggestCardLines, suggestSetLines } from "./search-fixtures";
import { syntheticId } from "./scryfall-fixtures";

// More names tie as typo matches than suggest looks at, all as near `dragon xyz`: the
// most popular still comes first.
let database: TestDatabase;

const bolt = suggestCardLines.find((line) => JSON.parse(line).name === "Lightning Bolt")!;
const TIED = 120;
const dragons = Array.from({ length: TIED }, (_, n) =>
  editedLine(bolt, 10 + n, {
    oracle_id: syntheticId(1000 + n),
    name: `Dragon ${String(n).padStart(3, "0")}`,
    edhrec_rank: TIED - n,
  }),
);

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await importSnapshot(database, { sets: suggestSetLines, printings: dragons });
});

afterAll(async () => {
  await database.close();
});

it("orders typo matches that tie by popularity, however many tie", async () => {
  const answer = await suggest(database.db, "dragon xyz");
  if (answer.mode !== "name") throw new Error("dragon xyz reads as search syntax");
  expect(answer.names.map(({ name, tier }) => `${name} ${tier}`).slice(0, 2)).toEqual([
    `Dragon ${TIED - 1} fuzzy`,
    `Dragon ${TIED - 2} fuzzy`,
  ]);
});
