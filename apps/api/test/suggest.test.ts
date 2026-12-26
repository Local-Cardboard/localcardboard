import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { nameLettersAsRead } from "@/db/fold";
import { rows } from "@/db/query";
import { foldName, markedWords, nameAsSpaced } from "@/db/search/daemon-ops";
import { search } from "@/db/search/engine";
import { suggest } from "@/db/search/suggest";
import { suggestCandidates } from "@/db/search/suggest-candidates";
import { planOf } from "@/lib/search/suggest-plan";
import { rank } from "@/lib/search/suggest-rank";
import type { Suggestion, SuggestResponse } from "@/lib/search/suggest-types";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "./db";
import { importSnapshot, suggestCardLines, suggestSetLines } from "./search-fixtures";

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

const noNames = (text: string) => ({ mode: "name", query: text, names: [], confident: false });

describe("a name or search syntax", () => {
  it("reads syntax terms as search syntax, with no names", async () => {
    for (const text of [
      "t:goblin",
      "-bolt",
      '"bolt"',
      "!bolt",
      "bolt or shock",
      "(bolt)",
      "/bolt/",
      "mv<=2",
      "order:cmc bolt",
      "or",
      "-o>rnithopter",
    ]) {
      expect(await suggested(text), text).toEqual({ mode: "syntax", query: text });
    }
  });

  it("reads card names with colons, slashes, punctuation, or embedded 'or' as names", async () => {
    for (const [text, expected] of [
      ["circle of protection: red", "Circle of Protection: Red"],
      ["fire/ice", "Fire // Ice"],
      ["smuggler's copter", "Smuggler's Copter"],
      ["show and tell", "Show and Tell"],
      ["fact or fiction", "Fact or Fiction"],
      ["fact or", "Fact or Fiction"],
      ["o>rnithopter", "Ornithopter"],
      ["lightning bølt", "Lightning Bolt"],
    ] as const) {
      expect(await firstName(text), text).toBe(expected);
    }
  });

  it("matches a name holding a mark name search keeps only with the mark as a typo", async () => {
    expect((await names("aether+vial"))[0]).toMatchObject({ name: "Aether Vial", tier: "fuzzy" });
  });

  it("reads a zero-width space as a space between words, as search does", async () => {
    expect((await names("bolt\u200blightning"))[0]).toEqual((await names("bolt lightning"))[0]);
  });

  it("answers a text repeating its words consistently", async () => {
    const answer = await suggested("counter counter spell spell");
    expect(answer).toMatchObject({ mode: "name", confident: true });
    if (answer.mode === "name") expect(answer.names[0]?.name).toBe("Spell Counter");
  });

  it("gives no names under two letters or over 1,000 characters", async () => {
    for (const text of ["", "  ", "l", "&", "bolt ".repeat(201)]) {
      expect(await suggested(text), text.slice(0, 20)).toEqual(noNames(text));
    }
  });
});

describe("the order of names", () => {
  const TIER_ORDER: Suggestion["tier"][] = ["exact", "prefix", "word", "infix", "fuzzy"];

  it("never lifts a popular name above a better tier", async () => {
    for (const text of ["bolt", "lightn", "jace mind", "thrax", "lightnig bolt"]) {
      const tiers = (await names(text)).map(({ tier }) => TIER_ORDER.indexOf(tier));
      expect(tiers, text).toEqual([...tiers].sort((a, b) => a - b));
    }
  });

  it("orders names within a tier by popularity and caps results at 10", async () => {
    const bolt = await names("bolt");
    const boltIdx = bolt.findIndex(({ name }) => name === "Lightning Bolt");
    expect(bolt[boltIdx]?.tier).toBe("word");
    expect(bolt.slice(0, boltIdx).map(({ tier }) => tier)).toEqual(Array(boltIdx).fill("prefix"));
    expect((await names("lightn")).slice(0, 2).map(({ name }) => name)).toEqual([
      "Lightning Greaves",
      "Lightning Bolt",
    ]);
    expect((await names("dockside")).slice(0, 2).map(({ name }) => name)).toEqual([
      "Dockside Extortionist",
      "Dockside Chef",
    ]);
    expect(await names("li")).toHaveLength(10);
  });

  it("ranks typo matches by closeness and popularity", async () => {
    expect((await names("poner"))[0]?.name).toBe("Ponder");
    expect((await names("counterpell"))[0]?.name).toBe("Counterspell");
    expect((await names("counterpell")).map(({ name }) => name)).not.toContain("Spell Counter");
    expect((await names("tarmogyf")).slice(0, 2).map(({ name }) => name)).toEqual([
      "Tarmogoyf",
      "Tarmogoyf Nest",
    ]);
  });

  it("names a card by the matched face and deduplicates reversible and shared faces", async () => {
    expect((await names("insectile"))[0]).toMatchObject({
      name: "Delver of Secrets // Insectile Aberration",
      face: "Insectile Aberration",
      tier: "prefix",
    });
    const solRings = (await names("sol ring")).map(({ name }) => name);
    expect(solRings.filter((name) => name.startsWith("Sol Ring"))).toEqual(["Sol Ring"]);
    const bolts = (await names("lightning bolt")).map(({ name }) => name);
    expect(bolts).toContain("Lightning Bolt");
    expect(bolts).not.toContain("Emeritus of Conflict // Lightning Bolt");
  });
});

describe("a confident first name", () => {
  it("is confident for clear exact, unique, and dominant typo matches", async () => {
    for (const [text, expected] of [
      ["sol ring", "Sol Ring"],
      ["fact or fiction", "Fact or Fiction"],
      ["insectile aberration", "Delver of Secrets // Insectile Aberration"],
      ["lightnig bolt", "Lightning Bolt"],
      ["thoughtsize", "Thoughtseize"],
      ["brainstrom", "Brainstorm"],
    ] as const) {
      expect(await firstName(text), text).toBe(expected);
      expect(await confident(text), text).toBe(true);
    }
  });

  it("is not confident for ambiguous, short, or multi-card matches", async () => {
    for (const text of [
      "lightn",
      "bolt",
      "elesh norn",
      "zq",
      "very cryptic command",
      "poner",
      "sheoldredd",
      "kci",
    ]) {
      expect(await confident(text), text).toBe(false);
    }
  });
});

describe("non-fuzzy suggestions match name search", () => {
  it("every non-fuzzy suggestion is found by name search", async () => {
    for (const text of [
      "sol ring",
      "bolt",
      "fire/ice",
      "insectile",
      "circle of protection: red",
      "smugglers copter",
      "fact or fiction",
      "jin-gitaxias",
    ]) {
      const fits = (await names(text)).filter(({ tier }) => tier !== "fuzzy");
      if (fits.length === 0) continue;
      const result = await search(database.db, {
        text: `${text} include:unstocked`,
        pageSize: 1000,
      });
      if (!result.ok) throw new Error(`${text}: refused`);
      const found = new Set(result.cards.map(({ cardKey }) => cardKey));
      const missing = fits.filter(({ cardKey }) => !found.has(cardKey)).map(({ name }) => name);
      expect(missing, text).toEqual([]);
    }
  });
});

describe.runIf(hasRealPostgres)("the suggest statement's guessed cost", () => {
  type Explained = { "QUERY PLAN": [{ Plan: { "Total Cost": number } }] };

  it("stays under jit_above_cost across exact, fuzzy, and short queries", async () => {
    for (const text of [
      "lightning",
      "lightnig bolt",
      "briansotrm",
      "not a real magic card",
      "ol",
    ]) {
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
      expect(costs, text).toHaveLength(1);
      expect(costs[0], text).toBeLessThan(100_000);
    }
  });
});

describe("prefix early-stop and multi-word candidate parity", () => {
  it("matches full ranking across prefix hits, acronyms and multi-word queries", async () => {
    for (const text of [
      "th",
      "bo",
      "sol",
      "jtm",
      "lightnig bolt",
      "birds of paradise",
      "birds of par",
      "the ring",
    ]) {
      const typed = nameLettersAsRead(text);
      const plan = planOf({
        typedFolded: foldName(typed),
        typedSpaced: nameAsSpaced(typed),
        readWords: typed
          .split(/\s+/)
          .map(foldName)
          .filter((word) => word !== ""),
        markedWords: markedWords(text),
        joinedByOr: false,
      });
      const full = rank(plan, await suggestCandidates(database.db, plan, "once", false), false);
      const fast = rank(plan, await suggestCandidates(database.db, plan, "once", true), false);
      expect(fast, text).toEqual(full);
    }
  });
});
