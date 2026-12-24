import { afterAll, beforeAll, expect, it } from "vitest";
import { suggest } from "@/db/search/suggest";
import { suggestCandidates } from "@/db/search/suggest-candidates";
import { planOf, type SuggestPlan } from "@/lib/search/suggest-plan";
import type { Candidates } from "@/lib/search/suggest-rank";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { importNamedCards, type NamedCard } from "./proofs/name-catalog";
import { ownCode } from "./proofs/own-code";

// Made-up cards beside real ones, each group crowding the names one misspelled text may mean.
let database: TestDatabase;

const cards = (count: number, name: (n: number) => string, rank: number): NamedCard[] =>
  Array.from({ length: count }, (_, n) => ({ name: name(n), rank: rank + n }));

const WORDS = ["Burn", "Dawn", "Loss", "Mist", "Rain", "Song"];
const PLACES = ["Marsh", "Brook", "Cliff", "Dunes", "Field", "Grove", "Haven"];

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await importNamedCards(database, [
    ...cards(150, (n) => `Ancient Dire Realm ${n + 100}`, 100),
    { name: "Ancient Tomb", rank: 2 },
    { name: "Anoint", rank: 9000 },
    ...cards(17, (n) => `Anoint with ${"Aeiouy"[n % 6]}b${"abcdefghijklmnopq"[n]}`, 9001),

    ...cards(6, (n) => `Warden and ${WORDS[n]} of the Crimson Gloamtide`, 1),
    ...cards(
      7,
      (n) => `Crimson Gloamtide ${PLACES[n]} Warden // Crimson Gloamtide Warden ${PLACES[n]}`,
      100,
    ),
    ...cards(6, (n) => `Crimson Gloamtide Warden of the Old ${WORDS[n]}`, 9000),

    { name: "Solrin Gale", rank: 10, otherNames: ["The Sol Rin"] },
    { name: "Sul Rin", rank: 20 },

    { name: "Gandalf the Grey", rank: 1000 },
    { name: "Gandalf the White", rank: 1100 },
    { name: "Gandalf of the Secret Fire", rank: 1200 },
    { name: "Gandalf, Friend of the Shire", rank: 1300 },
    { name: "Oath of the Grey Host", rank: 1400 },
  ]);
});

afterAll(async () => {
  await resetScryfall(database);
  await database.close();
});

async function suggested(text: string) {
  const answer = await suggest(database.db, text);
  if (answer.mode !== "name") throw new Error(`${text} was read as search syntax`);
  return { names: answer.names.map(({ name }) => name), confident: answer.confident };
}

const { fuzzyFits } = await ownCode<{
  fuzzyFits(ranking: { plan: SuggestPlan; candidates: Candidates; every: boolean }): {
    row: { name: string };
    meta: { foldedLikeness: number };
  }[];
}>("src/lib/search/suggest-rank.ts", { names: ["fuzzyFits"] });

// The best of the names a misspelled text may mean, and how like the whole name the text is.
async function bestFit(text: string) {
  const plan = planOf({
    typedFolded: text.replaceAll(" ", ""),
    typedSpaced: text,
    readWords: text.split(" "),
    markedWords: [],
    joinedByOr: false,
  });
  const candidates = await suggestCandidates(database.db, plan, "once");
  const [best] = fuzzyFits({ plan, candidates, every: false });
  return { name: best!.row.name, likeness: best!.meta.foldedLikeness };
}

// Eighteen names share more keys with the typed text than the closest one does.
it("lists the closest name however many names it looks at first", async () => {
  const { names, confident } = await suggested("anient");
  expect(names[0]).toBe("Ancient Tomb");
  expect(confident).toBe(false);
});

// Seven cards have two faces each, all closer than the last three cards.
it("fills the list with the best cards when some have two faces", async () => {
  expect((await suggested("crimson gloamtdie warden")).names.slice(7)).toEqual([
    "Crimson Gloamtide Warden of the Old Burn",
    "Crimson Gloamtide Warden of the Old Dawn",
    "Crimson Gloamtide Warden of the Old Loss",
  ]);
});

// "The Sol Rin" is the typed text without "The". That card is listed by its own name instead,
// which only starts with the typed text.
it("lists a misspelled name beside a card that starts with the typed text", async () => {
  expect((await suggested("sol rin")).names.slice(0, 2)).toEqual(["Solrin Gale", "Sul Rin"]);
});

it("is closest to a British name typed as printed, and sure of it", async () => {
  const printed = await bestFit("gandalf te grey");
  const american = await bestFit("gandalf te gray");
  expect([printed.name, american.name]).toEqual(["Gandalf the Grey", "Gandalf the Grey"]);
  expect(printed.likeness).toBeGreaterThan(american.likeness);
  expect((await suggested("gandalf te grey")).confident).toBe(true);
});

it("finds a British name typed as printed, without its spaces and one letter short", async () => {
  expect((await suggested("oatofthegreyhost")).names).toEqual(["Oath of the Grey Host"]);
});
