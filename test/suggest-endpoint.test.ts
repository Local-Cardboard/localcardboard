import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/query";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import type { SuggestResponse } from "@/lib/search/suggest-types";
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

async function get(search: string, db: Db = database.db) {
  const request = new Request(`http://127.0.0.1/api/suggest${search}`);
  const { response, late } = await answerSuggest(db, request);
  return {
    late,
    status: response.status,
    type: response.headers.get("Content-Type"),
    caching: response.headers.get("Cache-Control"),
    body: (await response.json()) as SuggestResponse,
  };
}

const typed = (text: string) => `?q=${encodeURIComponent(text)}`;

const first = (body: SuggestResponse) => (body.mode === "name" ? body.names[0] : undefined);

const noNames = (text: string): SuggestResponse => ({
  mode: "name",
  query: text,
  names: [],
  confident: false,
});

const CACHED = "public, max-age=3600";

describe("GET /api/suggest", () => {
  it("answers a typed name with the names it could be, best first, the first confident", async () => {
    const { body, ...response } = await get(typed("lightnig bolt"));
    expect(response).toEqual({
      late: false,
      status: 200,
      type: "application/json",
      caching: CACHED,
    });
    expect(body).toMatchObject({ mode: "name", query: "lightnig bolt", confident: true });
    expect(first(body)).toMatchObject({
      name: "Lightning Bolt",
      face: "Lightning Bolt",
      tier: "fuzzy",
    });
  });

  it("lists at most 10 names, though more fit", async () => {
    const { body } = await get(typed("lightning"));
    expect(body).toMatchObject({ mode: "name", query: "lightning", confident: false });
    expect(body.mode === "name" && body.names.length).toBe(10);
  });

  it("answers search syntax with no names, and the text it answers (LOC-120)", async () => {
    expect(await get(typed("t:goblin"))).toEqual({
      late: false,
      status: 200,
      type: "application/json",
      caching: CACHED,
      body: { mode: "syntax", query: "t:goblin" },
    });
  });

  it.each(["b", " b ", "b."])("answers %j, under 2 letters, with no names", async (text) => {
    expect(await get(typed(text))).toMatchObject({ status: 200, body: noNames(text) });
  });

  it.each(["", "?q="])("answers %j, no typed text, with no names", async (search) => {
    expect(await get(search)).toMatchObject({ status: 200, caching: CACHED, body: noNames("") });
  });

  it("refuses a text over 1,000 characters, as search does (decision 71)", async () => {
    const longest = "lightning bolt".padEnd(1_000);
    expect(first((await get(typed(longest))).body)?.name).toBe("Lightning Bolt");
    const tooLong = `${longest} `;
    expect(await get(typed(tooLong))).toMatchObject({ status: 200, body: noNames(tooLong) });
  });

  it("answers a text holding a NUL character, which search refuses, with no names", async () => {
    expect(await get(typed("bolt\0"))).toMatchObject({ status: 200, body: noNames("bolt\0") });
  });

  it.each([
    ["over 1,000 characters", "a".repeat(1_001)],
    ["holding a NUL character", "bolt\0"],
  ])("answers a text %s with no names without the database", async (_, text) => {
    const client = postgres("postgresql:///nowhere?host=/nonexistent", { max: 1 });
    const nowhere = drizzle({ client });
    try {
      await expect(get(typed("lightnig bolt"), nowhere)).rejects.toThrow();
      expect(await get(typed(text), nowhere)).toMatchObject({ status: 200, body: noNames(text) });
    } finally {
      await client.end();
    }
  });
});

// PGlite doesn't enforce statement timeouts.
describe.runIf(hasRealPostgres)("GET /api/suggest's time limit", () => {
  async function whileHeld<T>(statement: string, work: () => Promise<T>): Promise<T> {
    const other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      return await other.begin(async (tx) => {
        await tx.unsafe(statement);
        return work();
      });
    } finally {
      await other.end();
    }
  }

  // The suggester reads the card name index, so a lock on it holds every suggestion.
  it("answers late with no names, and asks that the answer not be kept, after 200 ms", async () => {
    const lock = "LOCK TABLE card_name_index IN ACCESS EXCLUSIVE MODE";
    const { answer, elapsed } = await whileHeld(lock, async () => {
      const start = performance.now();
      const answer = await get(typed("lightnig bolt"));
      return { answer, elapsed: performance.now() - start };
    });
    expect(answer).toEqual({
      late: true,
      status: 200,
      type: "application/json",
      caching: "no-store",
      body: noNames("lightnig bolt"),
    });
    expect(elapsed).toBeGreaterThanOrEqual(190);
    expect(elapsed).toBeLessThan(1_000);
  });

  it("answers while card_printing is held, as it never runs a search", async () => {
    const answer = await whileHeld("LOCK TABLE card_printing IN ACCESS EXCLUSIVE MODE", () =>
      get(typed("lightnig bolt")),
    );
    expect(first(answer.body)?.name).toBe("Lightning Bolt");
  });
});
