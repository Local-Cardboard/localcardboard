import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { suggest } from "@/db/search/suggest";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { editedLine, importSnapshot, suggestCardLines, suggestSetLines } from "./search-fixtures";
import { syntheticId } from "./scryfall-fixtures";

// Texts with the word or in them, which search reads as a join (LOC-100), on cards named
// so that the or could be part of a name: the word or itself, the start of a word (Orzhov,
// Orchard), the end of one (Generator), or two words run together (Kor, Fork, Manor).
let database: TestDatabase;

const bolt = suggestCardLines.find((line) => JSON.parse(line).name === "Lightning Bolt")!;
const NAMES: [string, number][] = [
  ["Fact or Fiction", 700],
  ["More or Less", 30000],
  ["Death or Glory", 17600],
  ["Stand or Fall", 25541],
  ["Exotic Orchard", 300],
  ["Teysa, Orzhov Scion", 5000],
  ["Generator Servant", 4000],
  ["Kor Firewalker", 9000],
  ["Fork", 8000],
  ["Manor Gargoyle", 12000],
  ["Torsten, Founder of Benalia", 6000],
];
const cards = NAMES.map(([name, rank], n) =>
  editedLine(bolt, 400 + n, { oracle_id: syntheticId(4000 + n), name, edhrec_rank: rank }),
);

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await importSnapshot(database, { sets: suggestSetLines, printings: cards });
});

afterAll(async () => {
  await database.close();
});

const suggested = (text: string) => suggest(database.db, text);

describe("a text with or in it", () => {
  it.each([
    ["the text is the name", "fact or fiction", "Fact or Fiction"],
    ["the name starts with it", "fact or f", "Fact or Fiction"],
    ["the name starts with it, which ends at an or", "exotic or", "Exotic Orchard"],
    ["the name starts with it, the or a word's start", "teysa or", "Teysa, Orzhov Scion"],
  ])("reads as a name, surely meant, when %s: %s", async (_, text, name) => {
    const answer = await suggested(text);
    expect(answer).toMatchObject({ mode: "name", confident: true });
    expect(answer.mode === "name" && answer.names[0]?.name).toBe(name);
  });

  it.each([["each typed word starts one of its words", "or fiction", "Fact or Fiction"]])(
    "reads as a name, not surely meant, when %s: %s",
    async (_, text, name) => {
      const answer = await suggested(text);
      expect(answer).toMatchObject({ mode: "name", confident: false });
      expect(answer.mode === "name" && answer.names[0]?.name).toBe(name);
    },
  );

  it.each([
    ["or starts a word of the one name each word starts", "teysa or scion"],
    ["the one name holds it, or ending a word", "rat or servant"],
    ["the one name starts with it, or ending a word", "k or fire"],
    ["the one name is it, or inside a word", "f or k"],
    ["the one name is it, two words run together", "man or gargoyle"],
    ["names start with it, or starting a word", "t or s"],
    ["it is or and a mark", ", or"],
    ["it has two ors in a row", "fact or or fiction"],
    ["the name holds the word or, though not where the text has it", "m or e"],
    ["the name is it, a second or inside a word", "death or gl or y"],
    ["each typed word starts one of the name's words, or among them", "s or f"],
    ["no name holds it", "bolt or shock"],
  ])("reads as search syntax when %s: %s", async (_, text) => {
    expect(await suggested(text)).toEqual({ mode: "syntax", query: text });
  });
});
