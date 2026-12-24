import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DeadlineExceeded } from "@/db/query";
import { suggest } from "@/db/search/suggest";
import { suggestCandidates } from "@/db/search/suggest-candidates";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import { planOf, type SuggestPlan } from "@/lib/search/suggest-plan";
import type { Candidates } from "@/lib/search/suggest-rank";
import type { SuggestResponse } from "@/lib/search/suggest-types";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import { importNamedCards, type NamedCard } from "../proofs/name-catalog";
import { ownCode } from "../proofs/own-code";

// Each test states what the suggester should do and fails today. When a fix lands, its test
// goes red, so turn `it.fails` into `it` and keep it.

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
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

const cards = (count: number, name: (n: number) => string, rank: number): NamedCard[] =>
  Array.from({ length: count }, (_, n) => ({ name: name(n), rank: rank + n }));

const WORDS = ["Burn", "Dawn", "Loss", "Mist", "Rain", "Song"];
const PLACES = ["Marsh", "Brook", "Cliff", "Dunes", "Field", "Grove", "Haven"];

describe("name suggestions", () => {
  beforeAll(() =>
    importNamedCards(database, [
      ...cards(150, (n) => `Ancient Dire Realm ${n + 100}`, 100),
      ...cards(250, (n) => `Dire Realm ${n + 250}`, 250),
      { name: "Sword of Fire and Ice", rank: 5000 },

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

      { name: "Might of the Meek", rank: 3904 },
      { name: "Might of the Masses", rank: 7788 },

      { name: "Gandalf the Grey", rank: 1000 },
      { name: "Gandalf the White", rank: 1100 },
      { name: "Gandalf of the Secret Fire", rank: 1200 },
      { name: "Gandalf, Friend of the Shire", rank: 1300 },

      { name: "Lightning Bolt", rank: 1 },
    ]),
  );

  // Every run of three typed letters is in over 400 names, and only the 400 most popular
  // names with the rarest run are looked at.
  it.fails("lists a name holding the typed letters before names that don't", async () => {
    expect((await suggested("irea")).names[0]).toBe("Sword of Fire and Ice");
  });

  // The ranker stops after 16 names once the pool's rough scores fall, and here the closer
  // name comes later. The answer is even marked confident.
  it.fails("lists the closest name however many names it looked at first", async () => {
    const { names, confident } = await suggested("anient");
    expect(names[0]).toBe("Ancient Tomb");
    expect(confident).toBe(false);
  });

  // Fourteen faces fill the kept places, but seven cards give only seven suggestions.
  it.fails("fills the list with the best cards when some have two faces", async () => {
    expect((await suggested("crimson gloamtdie warden")).names.slice(7)).toEqual([
      "Crimson Gloamtide Warden of the Old Burn",
      "Crimson Gloamtide Warden of the Old Dawn",
      "Crimson Gloamtide Warden of the Old Loss",
    ]);
  });

  // "The Sol Rin" is the typed text without "The", so no misspellings are looked up. That
  // card is then listed by its own name instead, which only starts with the typed text.
  it.fails("lists a misspelled name beside a card that starts with the typed text", async () => {
    expect((await suggested("sol rin")).names.slice(0, 2)).toEqual(["Solrin Gale", "Sul Rin"]);
  });

  // At a likeness of 0.7 the whole name starts to count for more, which lowers the score
  // when the words fit better than the whole name does. No guide says which of these two
  // comes first, so ask before changing the weight.
  it.fails("lists the closer and more popular of two names first", async () => {
    expect((await suggested("might of thq")).names.slice(0, 2)).toEqual([
      "Might of the Meek",
      "Might of the Masses",
    ]);
  });

  // "grey" is read as "gray" in the typed text but not in the card's name, so the name typed
  // as printed looks further from the card than its American spelling does.
  it.fails("is closest to a British name typed as printed, and sure of it", async () => {
    const printed = await bestFit("gandalf te grey");
    const american = await bestFit("gandalf te gray");
    expect([printed.name, american.name]).toEqual(["Gandalf the Grey", "Gandalf the Grey"]);
    expect(printed.likeness).toBeGreaterThan(american.likeness);
    expect((await suggested("gandalf te grey")).confident).toBe(true);
  });

  describe("for players waiting for the same text", () => {
    // Hold the clock still, so the endpoint's 200 ms pass only when a test says so.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    // The third player joins the first's read, then the second's, and doesn't try again.
    it.fails("give each player their own 200 ms", async () => {
      const clock = vi.spyOn(performance, "now").mockReturnValue(0);
      const runOutAt = (now: number) => () => {
        clock.mockReturnValue(now);
        return Promise.reject(new DeadlineExceeded());
      };
      const reads = vi
        .spyOn(database.db, "transaction")
        .mockImplementationOnce(runOutAt(200))
        .mockImplementationOnce(runOutAt(220));
      const ask = async (at: number) => {
        clock.mockReturnValue(at);
        const request = new Request("http://127.0.0.1/api/suggest?q=lightnig%20bolt");
        const { response } = await answerSuggest(database.db, request);
        return (await response.json()) as SuggestResponse;
      };
      try {
        const [, , third] = await Promise.all([ask(0), ask(20), ask(60)]);
        expect(performance.now()).toBeLessThan(260);
        expect(third).toMatchObject({ names: [{ name: "Lightning Bolt" }] });
      } finally {
        clock.mockRestore();
        reads.mockRestore();
      }
    });
  });
});

describe("an EDHREC rank below zero", () => {
  beforeAll(() => importNamedCards(database, [{ name: "Storm Crow", rank: -50 }]));

  // The ranker takes the logarithm of the rank plus 50. For a rank of -50 or less that loop
  // never ends, so mistyping such a card's name would stop the API. Scryfall sends no rank
  // below zero today, and the daemon reads one as no rank.
  it.fails("is read as no rank", async () => {
    // Checked first, as the suggestion would hang.
    expect(await database.rows(sql`SELECT prior FROM card_name_index`)).toEqual([{ prior: null }]);
    expect((await suggested("strom crow")).names).toEqual(["Storm Crow"]);
  });
});
