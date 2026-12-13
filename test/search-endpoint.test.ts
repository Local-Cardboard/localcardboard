import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/query";
import { search, type SearchRequest } from "@/db/search/engine";
import { answerSearch } from "@/db/search/search-endpoint";
import { loadShops } from "@/db/shops";
import { logged } from "@/lib/request-log";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import {
  idIn,
  importSnapshot,
  loadStock,
  suggestCardLines,
  suggestSetLines,
  testShops,
  tulsaArea,
} from "./search-fixtures";

const sol = idIn(suggestCardLines, "Sol Ring");
const bolt = idIn(suggestCardLines, "Lightning Bolt");
const downtownSol = { shop: "test-downtown", scryfallId: sol, shopPrice: "2.50" };
const TULSA = { place: "36.154,-95.9928", miles: "10" };

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await loadShops(database.db, testShops);
  await resetScryfall(database);
  await importSnapshot(database, { sets: suggestSetLines, printings: suggestCardLines });
  await loadStock(database, [
    downtownSol,
    { shop: "test-midtown", scryfallId: sol, quantity: 2, shopPrice: "1.75" },
    { shop: "test-oklahoma-city", scryfallId: bolt },
  ]);
});

afterAll(async () => {
  await database.close();
});

type Params = Record<string, string>;

const searchRequest = (params: Params | string) =>
  new Request(`http://127.0.0.1/api/search?${new URLSearchParams(params)}`);

async function get(params: Params | string, db: Db = database.db, timeLimitMs?: number) {
  const { response, late } = await answerSearch(db, searchRequest(params), timeLimitMs);
  return {
    status: response.status,
    caching: response.headers.get("Cache-Control"),
    late,
    body: await response.json(),
  };
}

const sent = async (request: SearchRequest) =>
  JSON.parse(JSON.stringify(await search(database.db, request)));

const answered = (body: unknown) => ({ status: 200, caching: "no-store", late: false, body });

describe("GET /api/search", () => {
  it("answers a card name with its cards, the shops that have each, and their lowest shop prices", async () => {
    const { body, ...response } = await get({ q: "sol ring" });
    expect(response).toEqual({ status: 200, caching: "no-store", late: false });
    expect(body).toMatchObject({ ok: true, total: 1, leftOut: 0, page: 1, pageSize: 175 });
    expect(body.cards).toEqual([
      expect.objectContaining({
        name: "Sol Ring",
        inStock: true,
        shops: [
          { slug: "test-downtown", name: "Test Downtown Games", lowestShopPrice: "2.50" },
          { slug: "test-midtown", name: "Test Midtown Cards", lowestShopPrice: "1.75" },
        ],
      }),
    ]);
  });

  it("adds each shop's distance for a search area, nearest first", async () => {
    const { body } = await get({ q: "sol ring", ...TULSA });
    expect(body.cards[0].shops).toEqual([
      expect.objectContaining({ slug: "test-downtown", distanceMiles: expect.closeTo(0.7, 1) }),
      expect.objectContaining({ slug: "test-midtown", distanceMiles: expect.closeTo(5.5, 1) }),
    ]);
  });

  it("uses the first place and miles when either is repeated", async () => {
    const { body } = await get(`q=sol+ring&place=${TULSA.place}&miles=1&place=nope&miles=0`);
    expect(body.cards[0].shops).toEqual([
      expect.objectContaining({ slug: "test-downtown", distanceMiles: expect.closeTo(0.7, 1) }),
    ]);
  });

  it.each(["-90,180", "90,-180"])("accepts the boundary at %s", async (place) => {
    expect(await get({ q: "sol ring", place, miles: "0.5" })).toMatchObject({
      status: 200,
      body: { ok: true, cards: [] },
    });
  });

  it("answers page 2 with the cards that follow page 1", async () => {
    const every = { q: "mv<=9 order:name include:unstocked" };
    const names = async (params: Params) =>
      (await get({ ...every, ...params })).body.cards.map((card: { name: string }) => card.name);
    const firstFour = await names({ pageSize: "4" });
    expect(firstFour).toHaveLength(4);
    expect(await names({ page: "1", pageSize: "2" })).toEqual(firstFour.slice(0, 2));
    expect(await names({ page: "2", pageSize: "2" })).toEqual(firstFour.slice(2));
  });

  it("reports the new last page when a shop runs out and the old page is empty", async () => {
    const link = { q: "lightning order:name direction:desc", ...TULSA, page: "3", pageSize: "2" };
    const remaining = [
      "Lightning Strike",
      "Lightning Helix",
      "Lightning Greaves",
      "Chain Lightning",
    ].map((name) => ({ shop: "test-downtown", scryfallId: idIn(suggestCardLines, name) }));
    try {
      await loadStock(database, [
        downtownSol,
        ...remaining,
        { shop: "test-downtown", scryfallId: bolt },
      ]);
      const { body: before } = await get(link);
      expect(before).toMatchObject({
        total: 5,
        page: 3,
        lastPage: 3,
        cards: [{ name: "Chain Lightning" }],
      });

      await loadStock(database, [downtownSol, ...remaining]);
      const stale = await get(link);
      expect(stale).toEqual(
        answered({
          ok: true,
          page: 3,
          pageSize: 2,
          lastPage: 2,
          total: 4,
          leftOut: before.leftOut + 1,
          cards: [],
          warnings: [],
        }),
      );

      const { body } = await get({ ...link, page: String(stale.body.lastPage) });
      expect(body).toMatchObject({
        page: 2,
        lastPage: 2,
        total: 4,
        cards: [{ name: "Lightning Greaves" }, { name: "Chain Lightning" }],
      });
    } finally {
      await loadStock(database, [downtownSol]);
    }
  });

  it("reports page 1 as the last page for zero matches at the largest valid page number", async () => {
    const page = Number.MAX_SAFE_INTEGER;
    expect(await get({ q: "lightnig bolt", page: String(page) })).toEqual(
      answered({
        ok: true,
        page,
        pageSize: 175,
        lastPage: 1,
        total: 0,
        leftOut: 0,
        cards: [],
        warnings: [],
        didYouMean: { name: "Lightning Bolt", search: "lightning bolt" },
      }),
    );
  });

  it.each([
    [
      { q: "sol ring", ...TULSA },
      { text: "sol ring", area: tulsaArea },
    ],
    [{ q: "lightnig bolt" }, { text: "lightnig bolt" }],
    [{ q: "cube:vintage sol ring" }, { text: "cube:vintage sol ring" }],
    [{ q: "(t:elf" }, { text: "(t:elf" }],
    [
      { q: "mv<=9 include:unstocked", page: "2", pageSize: "3" },
      { text: "mv<=9 include:unstocked", page: 2, pageSize: 3 },
    ],
  ])("adds only the last page to successful answers for %j", async (params, request) => {
    const result = await sent(request);
    expect(await get(params)).toEqual(
      answered(result.ok ? { ...result, lastPage: expect.any(Number) } : result),
    );
  });

  it("answers the engine's timed-out refusal, never no cards, when the time runs out", async () => {
    expect(await get({ q: "sol ring" }, database.db, 0)).toEqual({
      status: 200,
      caching: "no-store",
      late: true,
      body: {
        ok: false,
        refusal: "timed-out",
        message: "This search took too long. Narrow your search and try again.",
        warnings: [],
      },
    });
  });

  it("writes one log line per request, with no typed text and no place", async () => {
    const written: string[] = [];
    const write = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    try {
      const GET = logged("/api/search", (request) => answerSearch(database.db, request));
      const late = logged("/api/search", (request) => answerSearch(database.db, request, 0));
      await GET(searchRequest({ q: "lightning bolt", place: "36.154,-95.9928", miles: "30" }));
      await GET(searchRequest({ q: "lightning bolt", pageSize: "5000" }));
      await late(searchRequest({ q: "lightning bolt" }));
    } finally {
      write.mockRestore();
    }
    const line = (status: number, late: boolean) => ({
      time: expect.any(String),
      route: "/api/search",
      status,
      ms: expect.any(Number),
      late,
    });
    const lines = written.join("").split("\n").filter(Boolean);
    expect(lines.map((each) => JSON.parse(each))).toEqual([
      line(200, false),
      line(400, false),
      line(200, true),
    ]);
    for (const part of ["q=", "lightning", "bolt", "36.154", "95.9928", "miles", "5000"])
      expect(written.join("")).not.toContain(part);
  });
});

describe("GET /api/search without the database", () => {
  const client = postgres("postgresql:///nowhere?host=/nonexistent", { max: 1 });
  const nowhere = drizzle({ client });

  afterAll(async () => {
    await client.end();
  });

  it("can't search", async () => {
    await expect(get({ q: "sol ring" }, nowhere)).rejects.toThrow();
  });

  it.each([
    [{ pageSize: "176" }, "pageSize takes a whole number from 1 to 175, not 176"],
    [{ pageSize: "5000" }, "pageSize takes a whole number from 1 to 175, not 5000"],
    [{ pageSize: "0" }, "pageSize takes a whole number from 1 to 175, not 0"],
    [{ page: "0" }, "page takes a whole number from 1, not 0"],
    [{ page: "1.5" }, "page takes a whole number from 1, not 1.5"],
    [{ page: "" }, "page takes a whole number from 1, not "],
    [{ page: "0", place: "bad" }, "page takes a whole number from 1, not 0"],
    [{ place: TULSA.place }, "place needs miles"],
    [{ miles: "10" }, "miles needs place"],
  ])("refuses %j with 400, kept by no one, and sends no query", async (params, error) => {
    await expectRefused(params, error);
  });

  const badPlace =
    "place takes a latitude from -90 to 90 and a longitude from -180 to 180, such as 36.154,-95.9928";

  it.each(["", " ,0", "999,999", "0,181", "NaN,0", "0,Infinity"])(
    "refuses place %j",
    async (place) => {
      await expectRefused({ place, miles: "10" }, `${badPlace}, not ${place}`);
    },
  );

  it("reports a bad place before missing miles", async () => {
    await expectRefused({ place: "bad" }, `${badPlace}, not bad`);
  });

  it.each(["", "0", "-1", "NaN", "Infinity", "1e308"])("refuses %j miles", async (miles) => {
    await expectRefused({ ...TULSA, miles }, `miles takes a distance above 0, not ${miles}`);
  });

  it("refuses a bad first value even when a valid one follows", async () => {
    await expectRefused(
      `place=${TULSA.place}&miles=0&miles=10`,
      "miles takes a distance above 0, not 0",
    );
  });

  async function expectRefused(params: Params | string, error: string) {
    const query = new URLSearchParams(params);
    query.set("q", "sol ring");
    expect(await get(query.toString(), nowhere)).toEqual({
      status: 400,
      caching: "no-store",
      late: false,
      body: { error },
    });
  }

  it("answers a text over 1,000 characters with the engine's refusal", async () => {
    const text = "sol ring".padEnd(1_001);
    const refused = await search(nowhere, { text });
    expect(refused).toMatchObject({ ok: false, refusal: "too-long" });
    expect(await get({ q: text }, nowhere)).toEqual(answered(refused));
  });
});
