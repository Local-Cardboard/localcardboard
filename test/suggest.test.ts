import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "@/db/query";
import { search } from "@/db/search/engine";
import { suggest } from "@/db/search/suggest";
import type { Suggestion, SuggestResponse } from "@/lib/search/suggest-types";
import { loadGoldenList } from "@/tools/suggest-eval";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "./db";
import { importSnapshot, suggestCardLines, suggestSetLines } from "./search-fixtures";

const goldenNames = (await loadGoldenList()).filter(({ mode }) => mode === "name");

// Card-name autocomplete on the golden list's test cards: real printings of every card
// its answers name. Each test only reads them, so they load once.
let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await importSnapshot(database, { sets: suggestSetLines, printings: suggestCardLines });
});

afterAll(async () => {
  await database.close();
});

const suggested = (text: string) => suggest(database.db, text);

async function names(text: string): Promise<Suggestion[]> {
  const answer = await suggested(text);
  if (answer.mode !== "name") throw new Error(`${text} reads as search syntax`);
  return answer.names;
}

const firstName = async (text: string) => (await names(text))[0]?.name;
const confident = async (text: string) => {
  const answer: SuggestResponse = await suggested(text);
  return answer.mode === "name" && answer.confident;
};

const readsAsName = async (text: string, name: string) => {
  expect(await firstName(text)).toBe(name);
};

const noNames = (text: string) => ({ mode: "name", query: text, names: [], confident: false });

describe("a name or search syntax", () => {
  it.each([
    "t:goblin",
    "-bolt",
    '"bolt"',
    "!bolt",
    "bolt or shock",
    "(bolt)",
    "/bolt/",
    "/bolt",
    "bolt /shock/",
    "bolt\u200b/shock/",
    '"lightning bo',
    "sol ring s:lea",
    "order:cmc bolt",
    "lightning -bolt",
    "mv<=2",
    "sol ring ++",
    "sol ring @@",
    "sol ring t:",
    "goblin is:",
    "or",
    "and",
    "show or",
    "counterspell or negate",
    "truth or dare",
    "fact or fiction t:instant",
    "-fact or fiction",
    '"fact" or fiction',
    "(fact or fiction)",
    "fact or -fiction",
    "-o>rnithopter",
    'o:"rnithopter"',
  ])("reads %s as search syntax, with no names", async (text) => {
    expect(await suggested(text)).toEqual({ mode: "syntax", query: text });
  });

  it.each([
    ["circle of protection: red", "Circle of Protection: Red"],
    ["circle of protection:red", "Circle of Protection: Red"],
    ["fire // ice", "Fire // Ice"],
    ["fire//ice", "Fire // Ice"],
    ["fire/ice", "Fire // Ice"],
    ["smuggler's copter", "Smuggler's Copter"],
    ["show and tell", "Show and Tell"],
    ["show and", "Show and Tell"],
    ["jin-gitaxias tyrant", "Jin-Gitaxias, Progress Tyrant"],
  ])(
    "reads %s as a name, a word before a colon that is no search word, an and and a slash in it",
    readsAsName,
  );

  // Scryfall's autocomplete answers cn>ish with Arctic Nishoba and pow>er with names
  // starting Power (Nov 27, 2026; LOC-169).
  it.each([
    ["o>rnithopter", "Ornithopter"],
    ["t>armogoyf", "Tarmogoyf"],
    ["pow>erbalance", "Powerbalance"],
  ])(
    "reads %s as a name, as search reads a term with a comparison or value its word doesn't take (LOC-169)",
    readsAsName,
  );

  it("suggests both Ornithopters for a quoted value after an unsupported comparison", async () => {
    expect((await names('o>"rnithopter"')).map(({ name }) => name)).toEqual([
      "Ornithopter",
      "Ornithopter of Paradise",
    ]);
  });

  it("ranks such a term as its name word without the comparison, as name search reads it", async () => {
    expect(await suggested("o>rnithopterr")).toEqual({
      ...(await suggested("ornithopterr")),
      query: "o>rnithopterr",
    });
  });

  it.each([
    ["o>/rnithopter/", /^Ornithopter$/],
    ["t>/armogoyf/", /^Tarmogoyf$/],
    ["pow>/er/", /^Power/],
  ])("suggests names for %s, as Scryfall autocomplete does", async (text, name) => {
    expect(await firstName(text)).toMatch(name);
  });

  it.each([
    ["fact or fiction", "Fact or Fiction"],
    ["Fact OR Fiction", "Fact or Fiction"],
    ["fact or f", "Fact or Fiction"],
    ["fact or", "Fact or Fiction"],
    ["or fiction", "Fact or Fiction"],
    ["truth or c", "Truth or Consequences"],
    ["bend or break", "Bend or Break"],
    ["death or glory", "Death or Glory"],
    ["do or die", "Do or Die"],
    ["feast or famine", "Feast or Famine"],
    ["fight or flight", "Fight or Flight"],
    ["live or die", "Live or Die"],
    ["more or less", "More or Less"],
    ["stand or fall", "Stand or Fall"],
    ["truth or consequences", "Truth or Consequences"],
    ["truth or tale", "Truth or Tale"],
  ])(
    "reads %s as a name, though search reads its or as a join, as a card's name matches it (LOC-100)",
    readsAsName,
  );

  it("reads a letter as name search reads it: bølt is bolt", async () => {
    expect(await firstName("lightning bølt")).toBe("Lightning Bolt");
    expect(await confident("lightning bølt")).toBe(true);
  });

  it("matches a name holding a mark name search keeps only with the mark: aether+vial is a typo", async () => {
    expect((await names("aether+vial"))[0]).toMatchObject({ name: "Aether Vial", tier: "fuzzy" });
  });

  // A typed word is read once for the word lists, so a word typed again changes no word
  // match or its order (LOC-181).
  it("answers a text repeating its words as it reads them", async () => {
    const answer = async (text: string) => {
      const found = await suggested(text);
      return found.mode === "name" ? [found.confident, ...found.names.map(({ name }) => name)] : [];
    };
    expect(await answer(Array(50).fill("of").join(" "))).toEqual([
      false,
      "Library of Alexandria",
      "Path of Ancestry",
      "Birds of Paradise",
      "Vault of Champions",
      "Force of Will",
      "Ornithopter of Paradise",
      "Sword of the Animist",
      "Force of Negation",
      "Loran of the Third Path",
      "Bident of Thassa",
    ]);
    expect(await answer("counter counter spell spell")).toEqual([true, "Spell Counter"]);
  });

  it("answers the text it was given", async () => {
    expect(await suggested("Sol Ring")).toMatchObject({ mode: "name", query: "Sol Ring" });
  });

  it.each(["", "  ", "l", "&", "a//"])("gives no names for %j, under two letters", async (text) => {
    expect(await suggested(text)).toEqual(noNames(text));
  });

  it("gives no names for a text the reader refuses, over 1,000 characters", async () => {
    const text = "bolt ".repeat(201);
    expect(await suggested(text)).toEqual(noNames(text));
  });
});

describe("the order of names", () => {
  const TIER_ORDER: Suggestion["tier"][] = ["exact", "prefix", "word", "infix", "fuzzy"];

  it.each(["bolt", "lightn", "jace mind", "thrax", "goblin", "dockside", "li", "lightnig bolt"])(
    "never lifts a popular name above a better tier: %s",
    async (text) => {
      const tiers = (await names(text)).map(({ tier }) => TIER_ORDER.indexOf(tier));
      expect(tiers).toEqual([...tiers].sort((a, b) => a - b));
    },
  );

  it("puts Lightning Bolt, the most popular card bolt fits, after every name starting with bolt", async () => {
    const found = await names("bolt");
    const bolt = found.findIndex(({ name }) => name === "Lightning Bolt");
    expect(found[bolt]?.tier).toBe("word");
    expect(found.slice(0, bolt).map(({ tier }) => tier)).toEqual(Array(bolt).fill("prefix"));
  });

  it("orders names in a tier by popularity: Lightning Greaves before Lightning Bolt", async () => {
    expect((await names("lightn")).slice(0, 2).map(({ name }) => name)).toEqual([
      "Lightning Greaves",
      "Lightning Bolt",
    ]);
  });

  // The first name the text gives, and whether it lists another name after that one.
  const firstThen = (listsOther: boolean) => async (text: string, first: string, other: string) => {
    const found = (await names(text)).map(({ name }) => name);
    expect(found[0]).toBe(first);
    expect(found.includes(other)).toBe(listsOther);
  };

  it.each([["poner", "Ponder", "Weed-Pruner Poplar"]])(
    "lets popularity decide between typo matches as close to the text, by a word and as a whole: %s gives %s, and lists %s after it (LOC-108)",
    firstThen(true),
  );

  it.each([
    ["counterpell", "Counterspell", "Spell Counter"],
    ["counterpsell", "Counterspell", "Spell Counter"],
  ])(
    "lets popularity decide between typo matches as close to the text, by a word and as a whole: %s gives %s, and leaves out %s (LOC-108)",
    firstThen(false),
  );

  it.each([
    ["scaldng", "Scalding Tarn", "Scald"],
    ["firy intervention", "Fiery Intervention", "Integrity // Intervention"],
  ])(
    "lets a far more popular typo match before one a little nearer the whole text: %s gives %s, and leaves out %s (LOC-108)",
    firstThen(false),
  );

  it.each([
    ["tarmogyf", "Tarmogoyf", "Tarmogoyf Nest"],
    ["tarmogoyd", "Tarmogoyf", "Tarmogoyf Nest"],
  ])(
    "puts a typo match far nearer the whole text before a more popular one near a word of it: %s gives %s before %s",
    async (text, first, popular) => {
      expect((await names(text)).map(({ name }) => name).slice(0, 2)).toEqual([first, popular]);
    },
  );

  it("ranks a card Commander bans, which EDHREC leaves unranked, as the most popular: dockside", async () => {
    expect((await names("dockside")).slice(0, 2).map(({ name }) => name)).toEqual([
      "Dockside Extortionist",
      "Dockside Chef",
    ]);
  });

  it("names a card by the face that matched", async () => {
    expect((await names("insectile"))[0]).toMatchObject({
      name: "Delver of Secrets // Insectile Aberration",
      face: "Insectile Aberration",
      tier: "prefix",
    });
  });

  it("lists a reversible card, Sol Ring // Sol Ring, as its card, once (LOC-80)", async () => {
    const found = (await names("sol ring")).map(({ name }) => name);
    expect(found.filter((name) => name.startsWith("Sol Ring"))).toEqual(["Sol Ring"]);
  });

  it("lists a face shared with a classic card once, as the classic card: Lightning Bolt (LOC-82)", async () => {
    for (const text of ["lightning bolt", "lightnig bolt", "lightning bo"]) {
      const found = (await names(text)).map(({ name }) => name);
      expect(found, text).toContain("Lightning Bolt");
      expect(found, text).not.toContain("Emeritus of Conflict // Lightning Bolt");
    }
  });

  it("lists at most 10 names", async () => {
    expect(await names("li")).toHaveLength(10);
  });
});

describe("a confident first name", () => {
  it.each([
    ["the text is its whole name", "sol ring", "Sol Ring"],
    ["the text is its whole name, an or in it", "fact or fiction", "Fact or Fiction"],
    [
      "the text is a face's name",
      "insectile aberration",
      "Delver of Secrets // Insectile Aberration",
    ],
    ["it alone fits by more than a typo", "insectile", "Delver of Secrets // Insectile Aberration"],
    ["it alone holds the text", "crusher giant", "Bonecrusher Giant // Stomp"],
    ["a typo match well ahead of the next", "lightnig bolt", "Lightning Bolt"],
    ["a typo match well ahead, a face shared", "bonecrusher gaint", "Bonecrusher Giant // Stomp"],
    [
      "a typo match well ahead, a face of the next as near",
      "firy intervention",
      "Fiery Intervention",
    ],
    [
      "a typo match well ahead, though a far more popular one is near",
      "sacred gound",
      "Sacred Ground",
    ],
    ["a typo match far nearer its whole name", "thoughtsize", "Thoughtseize"],
    [
      "a typo match of one swapped pair, far more popular than the rest",
      "brainstrom",
      "Brainstorm",
    ],
    ["the one name holding the text, a letter left out", "blance", "Balance"],
  ])("is confident when %s: %s", async (_, text, name) => {
    expect(await firstName(text)).toBe(name);
    expect(await confident(text)).toBe(true);
  });

  it.each([
    ["many names start with it", "lightn"],
    ["many names hold it", "bolt"],
    ["it is as near several names", "thrax"],
    ["a more popular name goes on from the whole name typed", "elesh norn"],
    ["a more popular name goes on from a whole name, _____ Goblin", "goblin"],
    ["a typed word is in no part of the name", "ajani steadfast emblem"],
    ["it has two letters, though one name holds them", "zq"],
    ["three cards share it as a back face, none named by it alone", "omit variables"],
    ["six cards have that whole name, Unstable's variants", "very cryptic command"],
    ["popularity put the typo match first, ahead of one nearer a word: Ponder", "poner"],
    [
      "popularity put the typo match first, ahead of one nearer two words: Counterspell",
      "counterpell",
    ],
    [
      "the typo match first is nearest as a whole, but word_similarity puts another first",
      "sheoldredd",
    ],
    ["the one name holding three letters holds them across two words", "kci"],
    ["a name not listed, Genesis, is nearer the whole text", "geness"],
    ["a typed word is no slip of a word of the name: the emblem's", "sorin, solemn visitor emblem"],
  ])("is not confident when %s: %s", async (_, text) => {
    expect(await confident(text)).toBe(false);
  });
});

describe("names that fit by more than a typo", () => {
  it.each(goldenNames)(
    "are each a card the name search of the same text finds for $text",
    async ({ text }) => {
      const fits = (await names(text)).filter(({ tier }) => tier !== "fuzzy");
      if (fits.length === 0) return;
      const result = await search(database.db, {
        text: `${text} include:unstocked`,
        pageSize: 1000,
      });
      if (!result.ok) throw new Error(`${text}: refused`);
      const found = new Set(result.cards.map(({ cardKey }) => cardKey));
      const missing = fits.filter(({ cardKey }) => !found.has(cardKey)).map(({ name }) => name);
      expect(missing).toEqual([]);
    },
  );
});

// Postgres compiles a statement with LLVM when it guesses the statement costs more than
// jit_above_cost, 100,000 by default. CI's Postgres has LLVM, and compiling took about a
// second for each suggestion. On these cards that statement's guess was over 500,000; on
// the full catalog the guess now stays under 22,000 (Dec 9, 2026). PGlite has no LLVM.
describe.runIf(hasRealPostgres)("the suggest statement's guessed cost", () => {
  type Explained = { "QUERY PLAN": [{ Plan: { "Total Cost": number } }] };

  it.each(["lightning", "lightnig bolt", "briansotrm", "not a real magic card", "ol"])(
    "stays under jit_above_cost for %j",
    async (text) => {
      const costs: number[] = [];
      const explaining = new Proxy(database.db, {
        get(target, key, receiver) {
          if (key !== "execute") return Reflect.get(target, key, receiver);
          return async (query: SQL) => {
            const [explained] = await rows<Explained>(target, sql`EXPLAIN (FORMAT JSON) ${query}`);
            costs.push(explained!["QUERY PLAN"][0].Plan["Total Cost"]);
            return target.execute(query);
          };
        },
      });
      await suggest(explaining, text);
      expect(costs).toHaveLength(1);
      expect(costs[0]).toBeLessThan(100_000);
    },
  );
});
