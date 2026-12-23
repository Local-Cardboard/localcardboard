import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { answerGo } from "@/db/go-endpoint";
import { answerSearch } from "@/db/search/search-endpoint";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import { loadShops } from "@/db/shops";
import { answerShops } from "@/db/shops-endpoint";
import { writeShopStock } from "@/db/stock";
import type { CardResponse } from "@/lib/contract";
import { answerDeck, type deckAnswer } from "@/lib/deck/deck-endpoint";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";
import { cardTrip } from "../../../docs/api/card-trip";
import { inContract } from "./contract-check";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { syntheticId, syntheticPrinting } from "./scryfall-fixtures";
import { importSnapshot, loadStock, setListLines, testShops } from "./search-fixtures";

const site = "http://localhost";
const shop = "test-midtown";
const marker = "5d0c1f6e-2b7a-4c93-9e58-0a4b6c8d1e2f";
const picture = syntheticId(1);
const printing = syntheticId(2);
const copy = { shop, scryfallId: printing, quantity: 2, shopPrice: "2.01" };
let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  await importSnapshot(database, {
    sets: setListLines,
    printings: [
      syntheticPrinting(1, { collector_number: "1", released_at: "2022-01-01" }),
      syntheticPrinting(2, { collector_number: "2", released_at: "2010-01-01", set: "lea" }),
      syntheticPrinting(3, { collector_number: "3", released_at: "2024-01-01" }),
    ],
  });
});
afterAll(() => database.close());

async function answer(request: Request) {
  const { db } = database;
  const url = new URL(request.url);
  expect(url.origin).toBe(site);
  const [, , route, id] = url.pathname.split("/");
  if (route === "shops") {
    return { route: "GET /api/shops", ...(await answerShops(db, request, new Date())) } as const;
  }
  if (route === "suggest") {
    return { route: "GET /api/suggest", ...(await answerSuggest(db, request)) } as const;
  }
  if (route === "go") {
    expect(request.redirect).toBe("manual");
    return { route: "GET /api/go", ...(await answerGo(db, request)) } as const;
  }
  if (route === "deck") {
    expect(await request.clone().json()).toEqual({
      list: "2 Lightning Bolt (LEA) 2",
      mode: "exact",
      area: { place: { lat: 36.154, lng: -95.9928 }, miles: 30 },
    });
    return { route: "POST /api/deck", ...(await answerDeck(() => db, request)) } as const;
  }
  expect(url.searchParams.get("place")).toBe("36.154,-95.9928");
  expect(url.searchParams.get("miles")).toBe("30");
  if (route === "search") {
    return { route: "GET /api/search", ...(await answerSearch(db, request)) } as const;
  }
  if (route === "cards" && id) {
    const opened = await answerCard(db, request, { cardKey: id });
    return { route: "GET /api/cards/{cardKey}", ...opened } as const;
  }
  if (route === "printings" && id) {
    const opened = await answerCard(db, request, { printingId: id });
    return { route: "GET /api/printings/{printingId}", ...opened } as const;
  }
  throw new Error(url.href);
}

async function respond(request: Request) {
  const { route, response } = await answer(request);
  if (response.status !== 302) inContract(route, response.status, await response.clone().json());
  return response;
}

const mark = (value: string) => database.rows(sql`UPDATE shop SET phone = ${value}`);

beforeEach(async () => {
  await resetShops(database);
  await loadShops(database.db, testShops);
  await mark(marker);
  await loadStock(database, [
    { shop: "test-downtown", scryfallId: picture, shopPrice: "0.99" },
    copy,
  ]);
  const send: typeof fetch = async (input, init) => respond(new Request(input, init));
  vi.stubGlobal("fetch", send);
});
afterEach(() => {
  resetDeckSubmissions();
  vi.unstubAllGlobals();
});

const clicks = () =>
  database.rows(sql`
  SELECT slug, page, scryfall_id FROM shop_click JOIN shop ON shop.id = shop_click.shop_id
`);

it("opens the picture and another printing, checks two copies and counts one visit for the match", async () => {
  expect(await cardTrip(site, shop, marker)).toMatchObject({
    name: "Lightning Bolt",
    opened: picture,
    openedAt: ["test-downtown"],
    picture,
    other: printing,
    coverage: { status: "all-reported", countedShops: 2, shopsWithArrivals: 2 },
    warnings: [],
    offer: {
      status: "unchanged",
      shop,
      currentPrice: "2.01",
      matches: [
        {
          scryfallId: printing,
          quantity: 2,
          shopPrice: "2.01",
          language: "en",
          goPath: `/api/go?shop=test-midtown&from=card&printing=${printing}`,
        },
      ],
    },
    shopName: "Test Midtown Cards",
    openNow: "unknown",
    pricedSubtotal: "4.02",
    step: "visit",
    status: 302,
    location: "https://example.com/",
  });
  expect(await clicks()).toEqual([{ slug: shop, page: "card", scryfall_id: printing }]);
});

const phone = "(918) 555-0123";
const older = "0b9a7c35-61de-4f08-8a2c-7e4d5f603192";

it.each([
  { named: "a phone number the site shows", value: phone, shown: phone, asked: [] },
  {
    named: "a marker newer than the site's copy of the database",
    value: marker,
    shown: older,
    asked: ["/api/shops"],
  },
])(
  "asks for nothing more and counts no visit when the caller passes $named",
  async ({ value, shown, asked }) => {
    await mark(shown);
    const send = fetch;
    const paths: string[] = [];
    vi.stubGlobal("fetch", (url: URL, init: RequestInit) => {
      paths.push(new URL(url).pathname);
      return send(url, init);
    });
    const outcome = await cardTrip(site, shop, value).then(
      (result) => ({ result }),
      (error: unknown) => ({ error }),
    );
    expect(await clicks()).toEqual([]);
    expect(outcome).toMatchObject({
      error: { message: expect.stringContaining("verification copy") },
    });
    expect(paths).toEqual(asked);
  },
);

it("stops under Bun, which can repeat a counted visit, before asking the site for anything", async () => {
  vi.stubGlobal("Bun", {});
  const asked = vi.fn(fetch);
  vi.stubGlobal("fetch", asked);
  await expect(cardTrip(site, shop, marker)).rejects.toThrow("Use Node 26");
  expect(asked).not.toHaveBeenCalled();
});

it("keeps a refusal, an absent shop and a missing price distinct", async () => {
  expect(await cardTrip(site, shop, marker, "(")).toMatchObject({
    step: "search",
    ok: false,
    refusal: "unpaired-bracket",
    warnings: [{ kind: "skipped", text: "(" }],
  });
  expect(await cardTrip(site, "test-oklahoma-city", marker)).toMatchObject({ step: "no-match" });
  await loadStock(database, [{ ...copy, quantity: null, shopPrice: null }]);
  expect(await cardTrip(site, shop, marker)).toMatchObject({ step: "unpriced" });
  expect(await clicks()).toEqual([]);
});

it("stops when the quoted shop price changes before the player opens it", async () => {
  const send = fetch;
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    const response = await send(url, init);
    if (new URL(url).pathname === "/api/search") {
      await loadStock(database, [{ ...copy, shopPrice: "3.00" }]);
    }
    return response;
  });
  expect(await cardTrip(site, shop, marker)).toMatchObject({
    step: "price",
    offer: { status: "changed", previousPrice: "2.01", currentPrice: "3.00" },
  });
  expect(await clicks()).toEqual([]);
});

it.each(["", "unique:prints"])(
  "opens another printing and asks for a new search when the pictured one leaves (%s)",
  async (filters) => {
    await loadStock(database, [copy, { ...copy, scryfallId: picture }]);
    const send = fetch;
    let gone = "";
    const leaves = (since: string | null) =>
      database.rows(sql`
        UPDATE card_printing SET missing_since = ${since}::date WHERE scryfall_id = ${gone}::uuid
      `);
    vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
      const response = await send(url, init);
      if (new URL(url).pathname === "/api/search") {
        const { cards } = await response.clone().json();
        gone = cards[0].printing.scryfallId;
        await leaves("2026-12-14");
      }
      return response;
    });
    try {
      const trip = await cardTrip(site, shop, marker, filters);
      expect(trip).toMatchObject({ gone, step: "replaced" });
      expect(trip).not.toMatchObject({ picture: gone });
    } finally {
      await leaves(null);
    }
    expect(await clicks()).toEqual([]);
  },
);

it("keeps a missing arrival distinct from an empty report and a shop outside the area", async () => {
  await resetShops(database);
  await loadShops(database.db, [testShops[2]!]);
  await mark(marker);
  expect(await cardTrip(site, shop, marker)).toMatchObject({ coverage: { status: "no-shops" } });
  await loadShops(database.db, [testShops[1]!]);
  expect(await cardTrip(site, shop, marker)).toMatchObject({ coverage: { status: "unknown" } });
  await writeShopStock(database.db, { shop, source: "test", arrivedAt: new Date(), lines: [] });
  expect(await cardTrip(site, shop, marker)).toMatchObject({
    step: "no-match",
    coverage: { status: "all-reported", countedShops: 1, shopsWithArrivals: 1 },
  });
  expect(await clicks()).toEqual([]);
});

it.each([
  ["is:foil", { finish: "foil" }],
  ["lang:ja", { lang: "ja" }],
] as const)(
  "checks both equally priced copies against %s before visiting",
  async (filters, wanted) => {
    await loadStock(database, [
      { ...copy, quantity: 1 },
      { ...copy, quantity: 1, ...wanted },
    ]);
    expect(await cardTrip(site, shop, marker, filters)).toMatchObject({
      step: "deck",
      cover: { pricedSubtotal: "4.02" },
    });
    expect(await clicks()).toEqual([]);

    expect(await cardTrip(site, shop, marker)).toMatchObject({
      step: "visit",
      pricedSubtotal: "4.02",
    });
    expect(await clicks()).toEqual([{ slug: shop, page: "card", scryfall_id: printing }]);
  },
);

it("does not visit when only damaged copies remain at the same price", async () => {
  const send = fetch;
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    if (new URL(url).pathname === "/api/deck") {
      await loadStock(database, [{ ...copy, condition: "damaged" }]);
    }
    return send(url, init);
  });
  expect(await cardTrip(site, shop, marker)).toMatchObject({
    step: "deck",
    cover: { pricedSubtotal: "4.02" },
  });
  expect(await clicks()).toEqual([]);
});

async function whenBusy(step: string, recover: boolean) {
  const send = fetch;
  const calls: Request[] = [];
  let answer!: () => void;
  const first = new Promise<void>((resolve) => {
    answer = resolve;
  });
  vi.stubGlobal("fetch", (url: URL, init: RequestInit) => {
    if (new URL(url).pathname.split("/")[2] !== step) return send(url, init);
    if (calls[0] && calls[0].url !== String(url)) return send(url, init);
    // The trip opens the offered printing twice: only the first open and its resend count.
    if (calls.length === 2) return send(url, init);
    calls.push(new Request(url, init));
    if (calls.length === 1) {
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      answer();
    } else if (recover) return send(url, init);
    return Response.json(
      { ok: false, refusal: "busy", message: "Try again in a second", retryAfterSeconds: 1 },
      { status: 503, headers: { "Retry-After": "1" } },
    );
  });
  const trip = cardTrip(site, shop, marker);
  try {
    await first;
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
  } finally {
    vi.useRealTimers();
  }
  const result = await trip;
  expect(calls).toHaveLength(2);
  expect(await calls[1]!.text()).toBe(await calls[0]!.text());
  return result;
}

it.each(["search", "deck"])("keeps a busy %s retry delay and makes no visit", async (step) => {
  expect(await whenBusy(step, false)).toMatchObject({
    step,
    refusal: "busy",
    retryAfterSeconds: 1,
  });
  expect(await clicks()).toEqual([]);
});

it.each(["search", "cards", "printings", "deck"])(
  "resumes after a busy %s and counts one shop visit",
  async (step) => {
    expect(await whenBusy(step, true)).toMatchObject({ step: "visit", pricedSubtotal: "4.02" });
    expect(await clicks()).toHaveLength(1);
  },
);

const disconnected = () =>
  new TypeError("fetch failed", { cause: Object.assign(new Error(), { code: "UND_ERR_SOCKET" }) });

it("sends the same search once more after a dropped connection", async () => {
  const send = fetch;
  const searches: string[] = [];
  vi.stubGlobal("fetch", (url: URL, init: RequestInit) => {
    if (new URL(url).pathname === "/api/search") {
      searches.push(String(url));
      if (searches.length === 1) throw disconnected();
    }
    return send(url, init);
  });
  expect(await cardTrip(site, shop, marker, "t:instant")).toMatchObject({ step: "visit" });
  expect(searches).toHaveLength(2);
  expect(searches[1]).toBe(searches[0]);
  expect(new URL(searches[0]!).searchParams.get("q")).toContain("t:instant");
  expect(await clicks()).toHaveLength(1);
});

it("checks the original quote if a price changes during a broken read", async () => {
  const send = fetch;
  let quotes = 0;
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    const response = await send(url, init);
    if (new URL(url).searchParams.has("price") && ++quotes === 1) {
      await loadStock(database, [{ ...copy, shopPrice: "4.00" }]);
      throw disconnected();
    }
    return response;
  });
  expect(await cardTrip(site, shop, marker)).toMatchObject({
    step: "price",
    offer: { status: "changed", previousPrice: "2.01", currentPrice: "4.00" },
  });
  expect(quotes).toBe(2);
  expect(await clicks()).toEqual([]);
});

it("stops after a second broken connection", async () => {
  const send = fetch;
  let suggestions = 0;
  vi.stubGlobal("fetch", (url: URL, init: RequestInit) => {
    if (new URL(url).pathname !== "/api/suggest") return send(url, init);
    suggestions++;
    throw disconnected();
  });
  await expect(cardTrip(site, shop, marker)).rejects.toThrow("fetch failed");
  expect(suggestions).toBe(2);
  expect(await clicks()).toEqual([]);
});

const busy = () =>
  Response.json(
    { ok: false, refusal: "busy", message: "Try again in a second", retryAfterSeconds: 1 },
    { status: 503, headers: { "Retry-After": "1" } },
  );

it.each([
  { first: "a dropped connection", then: "a full line" },
  { first: "a full line", then: "a dropped connection" },
])("sends a search only twice when $first is followed by $then", async ({ first }) => {
  const send = fetch;
  let searches = 0;
  const dropFirst = first === "a dropped connection";
  let reached!: () => void;
  const searching = new Promise<void>((resolve) => {
    reached = resolve;
  });
  vi.stubGlobal("fetch", (url: URL, init: RequestInit) => {
    if (new URL(url).pathname !== "/api/search") return send(url, init);
    // The earlier steps read the database against real deadlines. Only the wait is faked.
    if (++searches === 1) {
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      reached();
    }
    // Every later search fails in turn, so a third send would show up in the count.
    if ((searches % 2 === 1) === dropFirst) throw disconnected();
    return busy();
  });
  const trip = cardTrip(site, shop, marker).then(
    (result) => ({ result }),
    (error: unknown) => ({ error }),
  );
  try {
    await Promise.race([searching, trip]);
    // A trip that stops before the search leaves the clock real. Its outcome fails below.
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(10_000);
  } finally {
    vi.useRealTimers();
  }
  const outcome = await trip;
  if (dropFirst) {
    expect(outcome).toMatchObject({ result: { step: "search", refusal: "busy" } });
  } else {
    expect(outcome).toMatchObject({ error: { message: "fetch failed" } });
  }
  expect(searches).toBe(2);
  expect(await clicks()).toEqual([]);
});

it.each(["go", "deck"])("never repeats %s after losing the reply", async (step) => {
  const send = fetch;
  let calls = 0;
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    const response = await send(url, init);
    if (new URL(url).pathname !== `/api/${step}`) return response;
    calls++;
    throw disconnected();
  });
  await expect(cardTrip(site, shop, marker)).rejects.toThrow("fetch failed");
  expect(calls).toBe(1);
  expect(await clicks()).toHaveLength(step === "go" ? 1 : 0);
});

it.each([
  { step: "suggest", status: 502, body: "<p>Offline</p>", message: "Suggestion failed (502)" },
  { step: "search", status: 500, body: "", message: "Search failed (500)" },
])("names the failed $step when there is no JSON", async ({ step, status, body, message }) => {
  const send = fetch;
  let calls = 0;
  vi.stubGlobal("fetch", (url: URL, init: RequestInit) => {
    if (new URL(url).pathname !== `/api/${step}`) return send(url, init);
    calls++;
    return new Response(body, { status });
  });
  await expect(cardTrip(site, shop, marker)).rejects.toThrow(message);
  expect(calls).toBe(1);
  expect(await clicks()).toEqual([]);
});

it.each([
  [
    "search",
    "with no retry delay",
    { ok: false, refusal: "unavailable", message: "Try again later." },
  ],
  [
    "deck",
    "that timed out with a short wait",
    { ok: false, refusal: "timed-out", message: "Try again.", retryAfterSeconds: 1 },
  ],
  [
    "deck",
    "that paused with a short wait",
    { ok: false, refusal: "paused", message: "Paste the list.", retryAfterSeconds: 1 },
  ],
  [
    "deck",
    "that says to wait minutes",
    { ok: false, refusal: "paused", message: "Paste the list.", retryAfterSeconds: 900 },
  ],
] as const)("shows a %s refusal %s without sending it again", async (step, _, refusal) => {
  const route = step === "deck" ? "POST /api/deck" : "GET /api/search";
  const send = fetch;
  let calls = 0;
  vi.stubGlobal("fetch", (url: URL, init: RequestInit) => {
    if (new URL(url).pathname !== `/api/${step}`) return send(url, init);
    calls++;
    return Response.json(inContract(route, 503, refusal), { status: 503 });
  });
  expect(await cardTrip(site, shop, marker)).toEqual({ step, ...refusal });
  expect(calls).toBe(1);
  expect(await clicks()).toEqual([]);
});

it("stops on JSON that is not a reply of the contract", async () => {
  const send = fetch;
  vi.stubGlobal("fetch", (url: URL, init: RequestInit) =>
    new URL(url).pathname === "/api/search"
      ? Response.json({ error: "search unavailable" }, { status: 503 })
      : send(url, init),
  );
  await expect(cardTrip(site, shop, marker)).rejects.toThrow("Search failed (503)");
  expect(await clicks()).toEqual([]);
});

it("stops on an incorrect subtotal even when the deck lines match", async () => {
  const send = fetch;
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    const response = await send(url, init);
    if (new URL(url).pathname !== "/api/deck") return response;
    const deck: ReturnType<typeof deckAnswer> = await response.json();
    for (const cover of deck.shops) cover.pricedSubtotal = "4.01";
    return Response.json(deck);
  });
  expect(await cardTrip(site, shop, marker)).toMatchObject({
    step: "deck",
    cover: { pricedSubtotal: "4.01" },
  });
  expect(await clicks()).toEqual([]);
});

it.each(["matched copy", "offer", "shop stock"])(
  "asks for fresh prices when the %s disagrees with the quote",
  async (source) => {
    const send = fetch;
    vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
      const response = await send(url, init);
      if (!new URL(url).searchParams.has("price")) return response;
      const card: CardResponse = await response.json();
      if (!card.ok || card.offer?.status !== "unchanged")
        throw new Error("Expected the quoted price");
      if (source === "matched copy") card.offer.matches[0].shopPrice = "2.02";
      if (source === "offer") card.offer.currentPrice = "2.02";
      if (source === "shop stock") await loadStock(database, [{ ...copy, shopPrice: "2.02" }]);
      return Response.json(card);
    });
    expect(await cardTrip(site, shop, marker)).toMatchObject({ step: "refresh" });
    expect(await clicks()).toEqual([]);
  },
);
