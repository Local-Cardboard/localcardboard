import { afterAll, beforeAll, expect, it } from "vitest";
import { suggest } from "@/db/search/suggest";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { editedLine, importSnapshot, suggestCardLines, suggestSetLines } from "./search-fixtures";
import { syntheticId } from "./scryfall-fixtures";

// More names tie as typo matches than suggest looks at, all as near `dragon xyz`: the
// most popular still comes first. And more names are near `zarvok` by a word, Zarvox,
// than suggest looks at by word_similarity, while Zarvik, further by it, is nearer as a
// whole, so it comes first (LOC-108).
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

const zarvoxes = Array.from({ length: 60 }, (_, n) =>
  editedLine(bolt, 200 + n, {
    oracle_id: syntheticId(2000 + n),
    name: `Wanderer of Zarvox Longnamed ${String(n).padStart(3, "0")}`,
    edhrec_rank: 30000 - n,
  }),
);
const zarvik = editedLine(bolt, 300, {
  oracle_id: syntheticId(3000),
  name: "Zarvik",
  edhrec_rank: 9000,
});

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await importSnapshot(database, {
    sets: suggestSetLines,
    printings: [...dragons, ...zarvoxes, zarvik],
  });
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

it("looks at the typo matches nearest by the order it lists them in, past those nearest by word_similarity (LOC-108)", async () => {
  const answer = await suggest(database.db, "zarvok");
  if (answer.mode !== "name") throw new Error("zarvok reads as search syntax");
  expect(answer.names[0]?.name).toBe("Zarvik");
});
