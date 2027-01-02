import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { answerOrRefuse } from "@/app/api/daemon-failure";
import { AbortedError, type Db } from "@/db/query";
import * as responseCache from "@/db/response-cache";
import { DaemonUnavailable } from "@/db/search/daemon-client";
import * as engine from "@/db/search/engine";
import { timedOut } from "@/db/search/refusals";
import { answerSearch } from "@/db/search/search-endpoint";
import { loadShops } from "@/db/shops";
import { logged } from "@/lib/request-log";
import { inContract } from "./contract-check";
import { resetScryfall, resetShops } from "./db";
import { privateLatitude, privatePlace } from "./fixtures";
import { withTestDatabase } from "./import-helpers";
import {
  idIn,
  importSnapshot,
  loadStock,
  suggestCardLines,
  suggestSetLines,
  testShops,
  testArea,
} from "./search-fixtures";

const sol = idIn(suggestCardLines, "Sol Ring");
const bolt = idIn(suggestCardLines, "Lightning Bolt");
const downtownSol = { shop: "test-downtown", scryfallId: sol, shopPrice: "2.50" };
const AREA_PARAMS = { place: "36.154,-95.9928", miles: "10" };

const database = withTestDatabase();

beforeAll(async () => {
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

type Params = Record<string, string>;

const searchRequest = (params: Params | string, signal?: AbortSignal) =>
  new Request(`http://127.0.0.1/api/search?${new URLSearchParams(params)}`, { signal });

async function get(
  params: Params | string,
  db: Db = database.db,
  timeLimitMs?: number,
  signal?: AbortSignal,
) {
  const { response, late } = await answerSearch(db, searchRequest(params, signal), timeLimitMs);
  return {
    status: response.status,
    caching: response.headers.get("Cache-Control"),
    late,
    // No one receives the 499 for a player who left, so the contract leaves it out.
    body:
      response.status === 499
        ? await response.json()
        : inContract("GET /api/search", response.status, await response.json()),
  };
}

const sent = async (request: engine.SearchRequest) =>
  JSON.parse(JSON.stringify(await engine.search(database.db, request)));

const answered = (body: unknown) => ({ status: 200, caching: "no-store", late: false, body });

type Found = Extract<engine.SearchResult, { ok: true }>;
const linked = (result: Found) => ({
  ...result,
  lastPage: expect.any(Number),
  cards: result.cards.map((card) => ({
    ...card,
    shops: card.shops.map((shop) => ({
      ...shop,
      goPath: `/api/go?shop=${shop.slug}&from=search&printing=${card.printing.scryfallId}`,
    })),
  })),
});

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
          {
            slug: "test-downtown",
            name: "Test Downtown Games",
            lowestShopPrice: "2.50",
            goPath: `/api/go?shop=test-downtown&from=search&printing=${sol}`,
          },
          {
            slug: "test-midtown",
            name: "Test Midtown Cards",
            lowestShopPrice: "1.75",
            goPath: `/api/go?shop=test-midtown&from=search&printing=${sol}`,
          },
        ],
      }),
    ]);
  });

  it("adds each shop's distance for a search area, nearest first", async () => {
    const { body } = await get({ q: "sol ring", ...AREA_PARAMS });
    expect(body.cards[0].shops).toEqual([
      expect.objectContaining({ slug: "test-downtown", distanceMiles: expect.closeTo(0.7, 1) }),
      expect.objectContaining({ slug: "test-midtown", distanceMiles: expect.closeTo(5.5, 1) }),
    ]);
  });

  it("uses the first place and miles when either is repeated", async () => {
    const { body } = await get(`q=sol+ring&place=${AREA_PARAMS.place}&miles=1&place=nope&miles=0`);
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
    const link = {
      q: "lightning order:name direction:desc",
      ...AREA_PARAMS,
      page: "3",
      pageSize: "2",
    };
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
          coverage: { status: "all-reported", countedShops: 2, shopsWithArrivals: 2 },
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
        coverage: { status: "all-reported", countedShops: 3, shopsWithArrivals: 3 },
        cards: [],
        warnings: [],
        didYouMean: { name: "Lightning Bolt", search: "lightning bolt" },
      }),
    );
  });

  it.each([
    [
      { q: "sol ring", ...AREA_PARAMS },
      { text: "sol ring", area: testArea },
    ],
    [{ q: "lightnig bolt" }, { text: "lightnig bolt" }],
    [{ q: "cube:vintage sol ring" }, { text: "cube:vintage sol ring" }],
    [{ q: "(t:elf" }, { text: "(t:elf" }],
    [
      { q: "mv<=9 include:unstocked", page: "2", pageSize: "3" },
      { text: "mv<=9 include:unstocked", page: 2, pageSize: 3 },
    ],
  ])("adds only shop links and the last page to an answer for %j", async (params, request) => {
    const result = await sent(request);
    expect(await get(params)).toEqual(answered(result.ok ? linked(result) : result));
  });

  it("asks the player to narrow a search that runs out of time, never showing no cards", async () => {
    expect(await get({ q: "sol ring" }, database.db, 0)).toEqual({
      status: 200,
      caching: "no-store",
      late: true,
      body: {
        ok: false,
        refusal: "too-slow",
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
      await GET(searchRequest({ q: "lightning bolt", place: privatePlace, miles: "30" }));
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
    for (const part of ["q=", "lightning", "bolt", privateLatitude, "95.9928", "miles", "5000"])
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
    [{ pageSize: "0" }, "pageSize takes a whole number from 1 to 175, not 0"],
    [{ page: "0" }, "page takes a whole number from 1, not 0"],
    [{ page: "1.5" }, "page takes a whole number from 1, not 1.5"],
    [{ page: "" }, "page takes a whole number from 1, not "],
    [{ page: "0", place: "bad" }, "page takes a whole number from 1, not 0"],
    [{ place: AREA_PARAMS.place }, "place needs miles"],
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
    await expectRefused({ ...AREA_PARAMS, miles }, `miles takes a distance above 0, not ${miles}`);
  });

  it("refuses a bad first value even when a valid one follows", async () => {
    await expectRefused(
      `place=${AREA_PARAMS.place}&miles=0&miles=10`,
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
      body: { ok: false, refusal: "bad-request", message: error },
    });
  }

  it("answers a text over 1,000 characters with the engine's refusal", async () => {
    const text = "sol ring".padEnd(1_001);
    const refused = await engine.search(nowhere, { text });
    expect(refused).toMatchObject({
      ok: false,
      refusal: "too-long",
      message: expect.stringMatching(/1,000/),
    });
    expect(await get({ q: text }, nowhere)).toEqual(answered(refused));
  });
});

describe("a single search that loses its connection", () => {
  const lost = Object.assign(new Error("lost read"), { code: "ECONNRESET" });

  it("still gives the player the full page, including current shop prices", async () => {
    const asked = { q: "sol ring", ...AREA_PARAMS };
    const expected = await get(asked);
    const read = vi.spyOn(engine, "searchWithTimeLimit").mockRejectedValueOnce(lost);
    try {
      expect(await get(asked)).toEqual(expected);
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      read.mockRestore();
    }
  });

  it("stops after a second loss", async () => {
    const read = vi.spyOn(engine, "searchWithTimeLimit").mockRejectedValue(lost);
    try {
      await expect(get({ q: "sol ring" })).rejects.toBe(lost);
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      read.mockRestore();
    }
  });

  it("does not start another read for a player who left", async () => {
    const cancel = new AbortController();
    const request = searchRequest({ q: "sol ring" }, cancel.signal);
    const read = vi.spyOn(engine, "searchWithTimeLimit").mockImplementationOnce(async () => {
      cancel.abort();
      throw lost;
    });
    try {
      await expect(answerSearch(database.db, request)).rejects.toBe(lost);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      read.mockRestore();
    }
  });
});

describe("a player who leaves a search", () => {
  const LEFT = {
    status: 499,
    caching: "no-store",
    late: false,
    body: { ok: false, refusal: "left", message: expect.any(String) },
  };
  // Never answers, and stops as the real one does once nobody waits for it.
  const untilAborted: typeof engine.searchWithTimeLimit = (_db, _asked, _ms, _admit, signal) =>
    new Promise((_, reject) => {
      signal!.addEventListener("abort", () => reject(new AbortedError()), { once: true });
    });

  beforeEach(() => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "@main");
    vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", "@standby");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("is answered 499 before it starts, reading nothing", async () => {
    const read = vi.spyOn(engine, "searchWithTimeLimit");
    expect(await get({ q: "bolt" }, database.db, undefined, AbortSignal.abort())).toEqual(LEFT);
    expect(read).not.toHaveBeenCalled();
  });

  it("is answered 499 while it runs", async () => {
    const read = vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(untilAborted);
    const leaving = new AbortController();
    const left = get({ q: "bolt" }, database.db, undefined, leaving.signal);
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    leaving.abort();
    expect(await left).toEqual(LEFT);
  });

  // The site has 24 places. One visitor has 6.
  it.each([
    ["the site's line", "", 24],
    ["their own line", "cloudflare-tunnel", 6],
  ])("is answered 499 in %s, while one who stays is told it is busy", async (_, source, places) => {
    vi.stubEnv("LCB_SEARCH_CLIENT_SOURCE", source);
    const read = vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(untilAborted);
    const ask = (q: string, signal: AbortSignal, timeLimitMs?: number) => {
      const headers = { "CF-Connecting-IP": "192.0.2.1" };
      return answerSearch(
        database.db,
        new Request(searchRequest({ q }, signal), { headers }),
        timeLimitMs,
      );
    };
    const [ending, leaving] = [new AbortController(), new AbortController()];
    const running = Array.from({ length: places }, (_, n) => ask(`held${n}`, ending.signal));
    try {
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(places));
      const left = ask("bolt", leaving.signal);
      const stayed = ask("shock", ending.signal, 50);
      leaving.abort();
      const { response } = await left;
      expect(response.status).toBe(499);
      expect(await response.json()).toEqual(LEFT.body);
      const busy = (await stayed).response;
      expect(busy.status).toBe(503);
      expect(busy.headers.get("Retry-After")).toBe("1");
      expect(await busy.json()).toEqual({
        ok: false,
        refusal: "busy",
        message: "The site is busy right now. Try again in a second.",
        retryAfterSeconds: 1,
      });
      expect(read).toHaveBeenCalledTimes(places);
    } finally {
      ending.abort();
      await Promise.all(running);
    }
  });
});

describe("long searches and all others", () => {
  const FIVE_TERMS = "-t:elf c:g mv<=3 r:rare f:modern";
  const EIGHT_EXACT_NAMES = Array.from({ length: 8 }, (_, n) => `-!"name ${n}"`).join(" ");
  const nameWords = (count: number) => Array.from({ length: count }, (_, n) => `w${n}`).join(" ");
  it.each([
    ["on Postgres", 4],
    ["on the daemon", 24],
  ])("each have places of their own %s", async (where, places) => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "@main");
    vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", "");
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const lookup = vi
      .spyOn(engine, "searchWithTimeLimit")
      .mockImplementation(async (_, _asked, _ms, admit) => {
        const full = where === "on Postgres" ? admit!() : undefined;
        if (full !== undefined) return full;
        await held;
        return timedOut([]);
      });
    const fill = (q: string, count = places) => Array.from({ length: count }, () => get({ q }));
    const statuses = async (answers: ReturnType<typeof get>[]) =>
      (await Promise.all(answers)).map(({ status }) => status);
    try {
      const long = fill("bolt o:/damage/");
      for (const q of ["o:/draw/", FIVE_TERMS, EIGHT_EXACT_NAMES, nameWords(31)]) {
        expect((await get({ q })).status).toBe(503);
      }
      // Four terms with the longest name still find a place among the others.
      const short = ["-t:elf c:g mv<=3 r:rare", `${nameWords(30)} -t:elf c:g mv<=3 r:rare`];
      const others = [...short.map((q) => get({ q })), ...fill("bolt", places - short.length)];
      expect((await get({ q: "shock" })).status).toBe(503);
      release();
      const all = Array<number>(places).fill(200);
      expect(await statuses(long)).toEqual(all);
      expect(await statuses(others)).toEqual(all);
    } finally {
      release();
      lookup.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});

describe("each visitor's share of the search places", () => {
  const A = "192.0.2.1";
  const B = "2001:db8::1";
  let release!: () => void;
  let running: string[];
  let onPostgres: boolean;
  let logged: string[];

  beforeEach(() => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "@main");
    vi.stubEnv("LCB_SEARCH_CLIENT_SOURCE", "cloudflare-tunnel");
    const held = new Promise<void>((resolve) => (release = resolve));
    running = [];
    onPostgres = false;
    logged = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...said) => void logged.push(said.join(" ")));
    }
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(async (_, { text }, _ms, admit) => {
      // The daemon takes a moment to fail.
      if (onPostgres) await new Promise((resolve) => setImmediate(resolve));
      const full = onPostgres ? admit!() : undefined;
      if (full !== undefined) return full;
      running.push(text);
      await held;
      return timedOut([]);
    });
  });
  afterEach(() => {
    release();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const ask = async (q: string, address?: string) => {
    const headers = new Headers(address === undefined ? {} : { "CF-Connecting-IP": address });
    const asked = new Request(searchRequest({ q }), { headers });
    return (await answerSearch(database.db, asked)).response.status;
  };
  const askMany = (count: number, kind: string, address?: string) =>
    Array.from({ length: count }, (_, n) => ask(`${kind}${n}`, address));
  const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

  it.each([
    ["long searches on the daemon", "o:/a/ ", false, 1],
    ["long searches on Postgres", "o:/a/ ", true, 1],
    ["other searches on the daemon", "bolt", false, 6],
    ["other searches on Postgres", "bolt", true, 1],
  ])("lets one visitor run only some %s, and the rest wait", async (_, kind, postgres, most) => {
    onPostgres = postgres;
    const first = askMany(most + 20, kind, A);
    await settled();
    expect(running).toHaveLength(most);
    expect(await ask(`${kind} one more`, A)).toBe(503);
    const other = ask(`${kind} other`, B);
    await settled();
    expect(running).toHaveLength(most + 1);
    release();
    expect(await Promise.all([...first, other])).toEqual(Array(most + 21).fill(200));
    expect(logged.join("\n")).not.toMatch(/192\.0\.2|2001:db8/);
  });

  it("answers searches without an address, unlimited, and says so once", async () => {
    const asked = [...askMany(12, "bolt"), ...askMany(12, "shock", "192.0.2.300")];
    await settled();
    expect(running).toHaveLength(24);
    release();
    expect(await Promise.all(asked)).toEqual(Array(24).fill(200));
    expect(logged).toEqual([expect.stringContaining("CF-Connecting-IP")]);
    expect(logged[0]).not.toContain("192.0.2.300");
  });

  it("counts nobody while the setting is off", async () => {
    vi.stubEnv("LCB_SEARCH_CLIENT_SOURCE", "");
    const asked = askMany(24, "bolt", A);
    await settled();
    expect(running).toHaveLength(24);
    release();
    expect(await Promise.all(asked)).toEqual(Array(24).fill(200));
  });
});

describe("players waiting for the same search", () => {
  const empty: engine.SearchResult = {
    ok: true,
    cards: [],
    coverage: { status: "no-shops", countedShops: 0, shopsWithArrivals: 0 },
    leftOut: 0,
    page: 1,
    pageSize: 175,
    total: 0,
    warnings: [],
  };
  const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  let revision = 0n;

  beforeEach(() => {
    responseCache.responseCacheFor(database.db, "search").clear();
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    vi.stubEnv("LCB_SEARCH_SOCKET", "@main");
    vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", "@standby");
    revision += 1n;
    const currentRevision = revision;
    vi.spyOn(responseCache, "readSearchFreshness").mockResolvedValue({
      filenode: "1001",
      revision: currentRevision,
      generation: "ab".repeat(32),
      today: "2026-11-04",
    });
  });

  afterEach(() => {
    responseCache.responseCacheFor(database.db, "search").clear();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  async function together(
    read: (ms: number) => Promise<engine.SearchResult>,
    firstSignal?: AbortSignal,
    secondSignal?: AbortSignal,
  ) {
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(async (_, asked, ms, admit) => {
      const full = admit?.();
      if (full !== undefined) return full;
      if (!asked.text.startsWith("held")) return read(ms);
      await delay(400);
      return empty;
    });
    const ask = (q: string, signal?: AbortSignal) =>
      get({ q }, database.db, 1_000, signal).then(({ body, late }) => ({
        body,
        late,
        at: performance.now(),
      }));
    const held = Array.from({ length: 4 }, (_, i) => ask(`held-${i}`));
    const first = ask("bolt", firstSignal);
    await vi.advanceTimersByTimeAsync(300);
    const replies = Promise.allSettled([first, ask("bolt", secondSignal)]);
    await vi.advanceTimersByTimeAsync(50);
    const cancel = new AbortController();
    const gone = answerSearch(database.db, searchRequest({ q: "bolt" }, cancel.signal), 1_000);
    cancel.abort();
    expect((await gone).response.status).toBe(499);
    await vi.advanceTimersByTimeAsync(1_050);
    await Promise.all(held);
    return await replies;
  }

  it("lets each player wait up to their own limit for one shared read", async () => {
    const read = vi.fn(async (ms: number) => {
      await delay(Math.min(ms, 700));
      return ms >= 700 ? { ...empty, total: 1 } : timedOut([]);
    });
    const answers = await together(read);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(900);
    expect(answers).toMatchObject([
      { status: "fulfilled", value: { at: 1_000, late: true, body: { refusal: "too-slow" } } },
      { status: "fulfilled", value: { at: 1_100, late: false, body: { ok: true } } },
    ]);
    // Because together() fell back to Postgres (admit was called), the SQL result is NOT cached.
    const nextPending = get({ q: "bolt" }, database.db, 1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    const next = await nextPending;
    expect(next.status).toBe(200);
    expect(read).toHaveBeenCalledTimes(2);
  });

  // With a search on Postgres, 4 searches may run. Without one, 24 may.
  it("lets everyone in line in as soon as the last search on Postgres ends", async () => {
    const started: string[] = [];
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(async (_, { text }, _ms, admit) => {
      started.push(text);
      if (text === "postgres") admit!();
      await delay(text === "postgres" ? 100 : 1_000);
      return empty;
    });
    const inTurn = ["one", "two", "three", "postgres", "next", "last"];
    const answers = inTurn.map((q) => get({ q }, database.db));
    try {
      await vi.advanceTimersByTimeAsync(99);
      expect(started).toEqual(inTurn.slice(0, 4));
      await vi.advanceTimersByTimeAsync(1);
      expect(started).toEqual(inTurn);
    } finally {
      await vi.advanceTimersByTimeAsync(5_000);
      await Promise.all(answers);
    }
  });

  it("answers in order of arrival while the daemon is down, though 24 at a time try it", async () => {
    const read: number[] = [];
    let turnedAway = 0;
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(async (_, { page }, _ms, admit) => {
      await delay(2); // The daemon turns it down.
      const refused = admit!();
      if (refused) {
        turnedAway++;
        return refused;
      }
      read.push(page!);
      await delay(100);
      return empty;
    });
    const pages = Array.from({ length: 60 }, (_, k) => k + 1);
    const answers: Promise<unknown>[] = [];
    try {
      for (const page of pages) {
        answers.push(get({ q: "bolt", page: String(page) }, database.db));
        // The first four take Postgres's places together, so they end together.
        if (page >= 4) await vi.advanceTimersByTimeAsync(1);
      }
      await vi.advanceTimersByTimeAsync(5_000);
      expect(read).toEqual(pages);
      expect(turnedAway).toBeGreaterThan(20);
    } finally {
      await vi.advanceTimersByTimeAsync(5_000);
      await Promise.all(answers);
    }
  });

  it("turns away the newest player when others fill the line while 24 try the daemon", async () => {
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(async (_, { page }, _ms, admit) => {
      await delay(2); // The daemon turns it down.
      const refused = admit!();
      if (refused) return refused;
      await delay(page! <= 4 ? 500 : 10);
      return empty;
    });
    const answers: ReturnType<typeof get>[] = [];
    const arrive = () =>
      answers.push(get({ q: "bolt", page: String(answers.length + 1) }, database.db));
    try {
      // Four read from Postgres until 502 ms, and 480 wait.
      for (let k = 0; k < 24; k++) arrive();
      for (let k = 0; k < 460; k++) {
        await vi.advanceTimersByTimeAsync(1);
        arrive();
      }
      await vi.advanceTimersByTimeAsync(43);
      // 24 have left the line. 20 of them will find Postgres full.
      for (let k = 0; k < 24 + 3; k++) arrive();
      await vi.advanceTimersByTimeAsync(3_000);
      const statuses = (await Promise.all(answers)).map(({ status }) => status);
      expect(statuses).toEqual([...Array(24 + 460 + 24).fill(200), 503, 503, 503]);
    } finally {
      await vi.advanceTimersByTimeAsync(5_000);
      await Promise.all(answers);
    }
  });

  it("recovers one dropped connection for the group without restarting the clock", async () => {
    const read = vi
      .fn(async () => empty)
      .mockImplementationOnce(async () => {
        await delay(200);
        throw new Error("lost read", { cause: Object.assign(new Error(), { code: "57P01" }) });
      });
    const answers = await together(read);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith(700);
    for (const answer of answers)
      expect(answer).toMatchObject({ status: "fulfilled", value: { body: { ok: true } } });
  });

  it.each(["both leave", "first stays", "second stays"])(
    "retries a lost read only for players still waiting (%s)",
    async (group) => {
      const first = new AbortController();
      const second = new AbortController();
      const lost = Object.assign(new Error("lost connection"), { code: "EPIPE" });
      const read = vi
        .fn(async () => empty)
        .mockImplementationOnce(async () => {
          await delay(100);
          if (group !== "first stays") first.abort();
          if (group !== "second stays") second.abort();
          throw lost;
        });
      const answers = await together(read, first.signal, second.signal);
      if (group === "both leave") {
        expect(read).toHaveBeenCalledOnce();
        for (const answer of answers) expect(answer).toEqual({ status: "rejected", reason: lost });
        return;
      }
      const firstStays = group === "first stays";
      expect(read).toHaveBeenCalledTimes(2);
      expect(read).toHaveBeenLastCalledWith(firstStays ? 500 : 800);
      expect(answers[firstStays ? 0 : 1]).toMatchObject({
        status: "fulfilled",
        value: { body: { ok: true } },
      });
    },
  );

  it("gives up when the connection drops at the last player's time limit", async () => {
    const lost = Object.assign(new Error("lost connection"), { code: "ECONNRESET" });
    const read = vi.fn(async (ms: number) => {
      await delay(ms);
      throw lost;
    });
    const answers = await together(read);
    expect(read).toHaveBeenCalledOnce();
    expect(answers[1]).toEqual({ status: "rejected", reason: lost });
  });

  it.each([
    ["CONNECTION_CLOSED", 2],
    ["57014", 1],
    ["unexpected", 1],
  ] as const)("stops after %s", async (code, attempts) => {
    const error = Object.assign(new Error(), { code });
    const read = vi.fn(async () => {
      throw error;
    });
    const answers = await together(read);
    expect(read).toHaveBeenCalledTimes(attempts);
    for (const answer of answers) expect(answer).toEqual({ status: "rejected", reason: error });
  });

  it("cancels a shared lookup only once every waiting caller has aborted", async () => {
    const observedSignals: AbortSignal[] = [];
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(
      async (_, asked, _ms, admit, signal) => {
        const full = admit?.();
        if (full !== undefined) return full;
        if (asked.text.startsWith("held")) {
          await delay(200);
          return empty;
        }
        if (signal) observedSignals.push(signal);
        await delay(500);
        return empty;
      },
    );
    const held = Array.from({ length: 4 }, (_, i) => get({ q: `held-${i}` }, database.db));
    const first = new AbortController();
    const second = new AbortController();
    const pendingFirst = get({ q: "bolt" }, database.db, 1_000, first.signal);
    const pendingSecond = get({ q: "bolt" }, database.db, 1_000, second.signal);
    await vi.advanceTimersByTimeAsync(250);
    expect(observedSignals).toHaveLength(1);
    expect(observedSignals[0]!.aborted).toBe(false);
    // First caller leaves: shared lookup must stay active for the second caller.
    first.abort();
    expect(observedSignals[0]!.aborted).toBe(false);
    // Second caller leaves: now the group signal aborts immediately.
    second.abort();
    expect(observedSignals[0]!.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    await Promise.all(held);
    expect((await pendingFirst).status).toBe(499);
    expect((await pendingSecond).status).toBe(499);
  });

  it("does not let one visitor's admission queue block an unrelated visitor on the same uncached search", async () => {
    vi.stubEnv("LCB_SEARCH_CLIENT_SOURCE", "cloudflare-tunnel");
    const visitorA = "192.0.2.10";
    const visitorB = "2001:db8::10";
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(async (_, { text }) => {
      await delay(text === "o:/busy/" ? 4_500 : 1_150);
      return empty;
    });
    const askAs = (q: string, ip: string) =>
      answerSearch(
        database.db,
        new Request(searchRequest({ q }), { headers: { "CF-Connecting-IP": ip } }),
      ).then(({ response }) => ({ status: response.status, at: performance.now() }));

    // Visitor A occupies its single long-search slot for 4.5 s.
    const aBusy = askAs("o:/busy/", visitorA);
    await vi.advanceTimersByTimeAsync(10);
    // Visitor A queues behind its own long-search slot for o:/damage/, then Visitor B asks for the same search.
    const aSame = askAs("o:/damage/", visitorA);
    await vi.advanceTimersByTimeAsync(10);
    const bSame = askAs("o:/damage/", visitorB);

    await vi.advanceTimersByTimeAsync(1_200);
    // Visitor B must succeed immediately in ~1.15 s without inheriting Visitor A's 4 s admission wait.
    expect(await bSame).toMatchObject({ status: 200, at: 1_170 });

    await vi.advanceTimersByTimeAsync(4_000);
    expect((await aBusy).status).toBe(200);
    // Visitor A times out waiting for its own 4 s admission limit.
    expect((await aSame).status).toBe(503);
  });

  it("skips freshness probing when the line is full so FIFO admission and the 480 cap hold (FullLineKeepsTheFirst)", async () => {
    const freshnessSpy = vi.spyOn(responseCache, "readSearchFreshness");
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(async (_, { text }) => {
      await delay(text.startsWith("active-") ? 500 : 1);
      return { ...empty, total: 1 };
    });

    // Occupy 24 active daemon slots and 479 waiting places (480 max waiting).
    const active = Array.from({ length: 24 }, (_, i) => get({ q: `active-${i}` }, database.db));
    await vi.advanceTimersByTimeAsync(1);
    const probesBeforeFull = freshnessSpy.mock.calls.length;
    const queued = Array.from({ length: 479 }, (_, i) => get({ q: `queued-${i}` }, database.db));
    await vi.advanceTimersByTimeAsync(1);

    // Once active slots are full, incoming requests skip freshness probing synchronously:
    // the 480th waiting place goes to the earlier request and the 481st (including skipped-probe
    // unpaired brackets) gets 503 busy immediately without overflowing MAX_WAITING.
    const earlier = get({ q: "earlier-last-place" }, database.db);
    const later = get({ q: "later-overflow" }, database.db);
    const laterUnpaired = get({ q: "(unpaired" }, database.db);
    expect(freshnessSpy.mock.calls.length).toBe(probesBeforeFull);

    await vi.advanceTimersByTimeAsync(2_000);
    expect((await earlier).status).toBe(200);
    expect((await later).status).toBe(503);
    expect((await laterUnpaired).status).toBe(503);
    expect((await Promise.all(active)).every((r) => r.status === 200)).toBe(true);
    expect((await Promise.all(queued)).every((r) => r.status === 200)).toBe(true);
  });

  it("never overflows MAX_WAITING when a slow freshness read finishes after 480 later callers filled the line", async () => {
    const currentRevision = revision;
    let releaseSlowFreshness!: () => void;
    let holdNextFreshness = false;
    vi.spyOn(responseCache, "readSearchFreshness").mockImplementation(async () => {
      if (holdNextFreshness) {
        holdNextFreshness = false;
        await new Promise<void>((resolve) => {
          releaseSlowFreshness = resolve;
        });
      }
      return {
        filenode: "1001",
        revision: currentRevision,
        generation: "ab".repeat(32),
        today: "2026-11-04",
      };
    });
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(async (_, { text }) => {
      await delay(text.startsWith("active-") ? 500 : 1);
      return { ...empty, total: 1 };
    });

    // Occupy 23 of 24 active daemon slots so one more request still probes freshness.
    const first23 = Array.from({ length: 23 }, (_, i) => get({ q: `active-${i}` }, database.db));
    await vi.advanceTimersByTimeAsync(1);

    // Request starts a slow freshness read at t = 1 before active slot 24 is taken.
    holdNextFreshness = true;
    const slowProbe = get({ q: "slow-probe" }, database.db);
    await vi.advanceTimersByTimeAsync(1);

    // Slot 24 fills, and 480 newer requests fill RequestLine to 480/480.
    const slot24 = get({ q: "active-23" }, database.db);
    await vi.advanceTimersByTimeAsync(1);
    const queued480 = Array.from({ length: 480 }, (_, i) => get({ q: `queued-${i}` }, database.db));
    await vi.advanceTimersByTimeAsync(1);

    // When slowProbe's freshness read finishes, its line-entry time is after the 480 queued
    // callers, so RequestLine rejects it as busy (503) instead of overflowing to 481.
    releaseSlowFreshness();
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await slowProbe).status).toBe(503);
    expect((await slot24).status).toBe(200);
    expect((await Promise.all(first23)).every((r) => r.status === 200)).toBe(true);
    expect((await Promise.all(queued480)).every((r) => r.status === 200)).toBe(true);
  });

  it("preserves arrival order for same-visitor long searches when the standby line is at 479/480", async () => {
    vi.stubEnv("LCB_SEARCH_CLIENT_SOURCE", "cloudflare-tunnel");
    const visitorA = "192.0.2.55";
    const ranFromA: string[] = [];
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(async (_, { text }) => {
      if (text.endsWith("-a/")) ranFromA.push(text);
      await delay(text.startsWith("o:/active-") ? 500 : 1);
      return { ...empty, total: 1 };
    });
    const askLong = (q: string, ip?: string) =>
      answerSearch(
        database.db,
        new Request(searchRequest({ q }), {
          headers: ip ? { "CF-Connecting-IP": ip } : undefined,
        }),
      ).then(({ response }) => response.status);

    // Fill 24 active long-search slots and 479 waiting places with distinct unattributed searches.
    const active = Array.from({ length: 24 }, (_, i) => askLong(`o:/active-${i}/`));
    await vi.advanceTimersByTimeAsync(1);
    const queued = Array.from({ length: 479 }, (_, i) => askLong(`o:/queued-${i}/`));
    await vi.advanceTimersByTimeAsync(1);

    // Two long searches from the same visitor arrive at 479/480: both skip freshness
    // synchronously, so the earlier takes visitorA's turn and place 480 and runs first.
    const firstFromA = askLong("o:/first-a/", visitorA);
    const secondFromA = askLong("o:/second-a/", visitorA);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(await firstFromA).toBe(200);
    expect(await secondFromA).toBe(200);
    expect(ranFromA).toEqual(["o:/first-a/", "o:/second-a/"]);
    expect((await Promise.all(active)).every((s) => s === 200)).toBe(true);
    expect((await Promise.all(queued)).every((s) => s === 200)).toBe(true);
  });

  it("preserves SearchDaemon.orOutOfTime reply grace under LCB_SEARCH_FALLBACK=off so frozen daemons return 503 unavailable", async () => {
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(async (_, _asked, ms) => {
      // Simulates SearchDaemon.orOutOfTime() classifying a silent daemon after its reply grace.
      await delay(ms + 100);
      throw new DaemonUnavailable(`the search daemon didn't answer in ${ms + 100} ms`);
    });

    const pending = answerOrRefuse(() =>
      answerSearch(database.db, searchRequest({ q: "frozen-daemon" }), 1_000),
    );
    await vi.advanceTimersByTimeAsync(1_200);
    const answer = await pending;
    expect(answer.response.status).toBe(503);
    expect(await answer.response.json()).toMatchObject({ ok: false, refusal: "unavailable" });
  });

  it("never lets a new caller join an already-canceled active run", async () => {
    let releaseFirstUnwind!: () => void;
    let calls = 0;
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(
      async (_, _asked, _ms, _admit, signal) => {
        const call = ++calls;
        if (call === 1) {
          // Stay pending after abort until unwound asynchronously to widen the cancellation window.
          await new Promise<void>((resolve) => {
            signal?.addEventListener("abort", () => {
              releaseFirstUnwind = resolve;
            });
          });
          throw new AbortedError();
        }
        return { ...empty, total: 7 };
      },
    );

    const firstCancel = new AbortController();
    const first = get({ q: "cancel-window" }, database.db, 1_000, firstCancel.signal);
    await vi.advanceTimersByTimeAsync(5);
    expect(calls).toBe(1);

    // Leader disconnects: groupCancel aborts synchronously while lookup hasn't finished unwinding.
    firstCancel.abort();
    expect((await first).status).toBe(499);

    // A live caller arriving before the canceled lookup finishes unwinding starts its own fresh run.
    const live = await get({ q: "cancel-window" }, database.db, 1_000);
    expect(calls).toBe(2);
    expect(live.status).toBe(200);
    expect(live.body).toMatchObject({ ok: true, total: 7 });

    releaseFirstUnwind();
    await vi.advanceTimersByTimeAsync(10);
  });

  it("detaches a timed-out follower so disconnecting the leader aborts the shared lookup immediately", async () => {
    let observedSignal!: AbortSignal;
    let releaseRun!: () => void;
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(
      async (_, _asked, _ms, _admit, signal) => {
        observedSignal = signal!;
        await new Promise<void>((resolve) => {
          releaseRun = resolve;
        });
        return { ...empty, total: 1 };
      },
    );

    const leaderCancel = new AbortController();
    const leader = get({ q: "detach-on-timeout" }, database.db, 2_000, leaderCancel.signal);
    await vi.advanceTimersByTimeAsync(10);
    // Follower joins with a shorter 200 ms deadline (without aborting its own signal).
    const follower = get({ q: "detach-on-timeout" }, database.db, 200);

    // Follower times out at 210 ms and detaches from activeCallers.
    await vi.advanceTimersByTimeAsync(200);
    expect((await follower).body).toMatchObject({ ok: false, refusal: "too-slow" });
    expect(observedSignal.aborted).toBe(false);

    // Leader now disconnects: because follower already detached, groupCancel aborts immediately.
    leaderCancel.abort();
    expect(observedSignal.aborted).toBe(true);
    expect((await leader).status).toBe(499);

    releaseRun();
    await vi.advanceTimersByTimeAsync(10);
  });

  it("enforces each caller's own deadline when a longer-deadline follower extends a connection-loss retry", async () => {
    const lost = Object.assign(new Error("lost connection"), { code: "57P01" });
    let calls = 0;
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(async () => {
      calls++;
      if (calls === 1) {
        await delay(500);
        throw lost;
      }
      await delay(1_500);
      return { ...empty, total: 42 };
    });

    // Leader has a 1,000 ms deadline; midFollower has 1,500 ms; longFollower has 5,000 ms.
    const leader = get({ q: "retry-extend" }, database.db, 1_000).then((r) => ({
      ...r,
      at: performance.now(),
    }));
    await vi.advanceTimersByTimeAsync(100);
    const midFollower = get({ q: "retry-extend" }, database.db, 1_400).then((r) => ({
      ...r,
      at: performance.now(),
    }));
    const longFollower = get({ q: "retry-extend" }, database.db, 5_000).then((r) => ({
      ...r,
      at: performance.now(),
    }));

    // Connection drops at 500 ms; retry succeeds at 2,000 ms.
    // Leader (1,000 ms) and midFollower (1,500 ms) must both time out at their own deadlines.
    await vi.advanceTimersByTimeAsync(2_500);
    expect(calls).toBe(2);
    expect(await leader).toMatchObject({
      at: 1_000,
      late: true,
      body: { ok: false, refusal: "too-slow" },
    });
    expect(await midFollower).toMatchObject({
      at: 1_500,
      late: true,
      body: { ok: false, refusal: "too-slow" },
    });
    expect(await longFollower).toMatchObject({
      at: 2_000,
      late: false,
      status: 200,
      body: { ok: true, total: 42 },
    });
  });

  it("evicts an active run immediately upon Postgres fallback and never caches the SQL result", async () => {
    let releaseFirst!: () => void;
    let calls = 0;
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(async (_, _asked, _ms, admit) => {
      const call = ++calls;
      if (call === 1) {
        await delay(20);
        const refused = admit?.();
        if (refused !== undefined) return refused;
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        return { ...empty, total: 10 };
      }
      return { ...empty, total: 20 };
    });

    // First request starts as daemon-eligible, then falls back to Postgres at 20 ms.
    const first = get({ q: "fallback-evict" }, database.db);
    await vi.advanceTimersByTimeAsync(25);
    expect(calls).toBe(1);

    // Second request arriving after Postgres fallback must NOT join the evicted active run.
    const second = await get({ q: "fallback-evict" }, database.db);
    expect(calls).toBe(2);
    expect(second.body).toMatchObject({ ok: true, total: 20 });

    releaseFirst();
    expect((await first).body).toMatchObject({ ok: true, total: 10 });
    // SQL result must not have been stored in the response cache.
    expect(responseCache.responseCacheFor(database.db, "search").size).toBe(0);
  });

  it("does not share an in-flight search across a publication filenode reset", async () => {
    let filenode = "1001";
    const currentRevision = revision;
    vi.spyOn(responseCache, "readSearchFreshness").mockImplementation(async () => ({
      filenode,
      revision: currentRevision,
      generation: "ab".repeat(32),
      today: "2026-11-04",
    }));

    let releaseFirst!: () => void;
    let calls = 0;
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(async () => {
      const call = ++calls;
      if (call === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        return { ...empty, total: 11 };
      }
      return { ...empty, total: 22 };
    });

    // Request 1 starts on filenode 1001 and stays in flight.
    const first = get({ q: "reset-target" }, database.db);
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toBe(1);

    // Publication table is truncated: new filenode 2002 with the SAME revision and generation.
    filenode = "2002";
    const second = await get({ q: "reset-target" }, database.db);
    expect(calls).toBe(2);
    expect(second.body).toMatchObject({ ok: true, total: 22 });

    // Completing the pre-reset flight must not overwrite filenode 2002's cache entry.
    releaseFirst();
    expect((await first).body).toMatchObject({ ok: true, total: 11 });

    // Subsequent lookup on filenode 2002 still sees post-reset cached result (total: 22).
    const third = await get({ q: "reset-target" }, database.db);
    expect(calls).toBe(2);
    expect(third.body).toMatchObject({ ok: true, total: 22 });
  });
});
