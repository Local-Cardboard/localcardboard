import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { rows } from "@/db/query";
import { answerSearch } from "@/db/search/search-endpoint";
import { loadShops } from "@/db/shops";
import { writeShopStock } from "@/db/stock";
import type { CardResponse, PrintingListing, SearchResponse } from "@/lib/contract";
import { inContract } from "./contract-check";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "./db";
import { testShop } from "./fixtures";
import { syntheticId, syntheticPrinting } from "./scryfall-fixtures";
import { loadPrintings, loadStock, testShops } from "./search-fixtures";

const cardKey = "4457ed35-7c10-48c8-9776-456485fdf070";
const first = syntheticId(1);
const printingId = syntheticId(2);
const area = "place=36.154,-95.9928&miles=1";
const now = new Date("2026-11-07T06:30:00Z");
const overnight = testShop("overnight", {
  hours: { mon: [], tue: [], wed: [], thu: [], fri: [["20:00", "01:00"]], sat: [], sun: [] },
});
const line = { shop: overnight.slug, scryfallId: printingId };
let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  await loadPrintings(database, [
    syntheticPrinting(1),
    syntheticPrinting(2, { released_at: "2026-11-08" }),
  ]);
});

beforeEach(async () => {
  await resetShops(database);
  await loadShops(database.db, [overnight]);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});

afterEach(() => {
  vi.useRealTimers();
});
afterAll(() => database.close());

async function open(query = area, moment = now) {
  vi.setSystemTime(moment);
  const request = new Request(`http://localhost/api/printings/${printingId}?${query}`);
  const { response } = await answerCard(database.db, request, { printingId });
  const body = (await response.json()) as CardResponse;
  const result = inContract("GET /api/printings/{printingId}", response.status, body);
  if (!result.ok) throw new Error(result.refusal);
  expect(result.printing.scryfallId).toBe(printingId);
  return result;
}

it("distinguishes no shops, no accepted stock and an accepted empty list", async () => {
  expect(await open("place=0,0&miles=1")).toMatchObject({
    coverage: { status: "no-shops", countedShops: 0, shopsWithArrivals: 0 },
    shops: [],
  });
  const unknown = await open();
  expect(unknown.coverage).toEqual({ status: "unknown", countedShops: 1, shopsWithArrivals: 0 });
  expect(unknown.shops).toEqual([]);
  await expect(loadStock(database, [{ ...line, quantity: -1 }])).rejects.toThrow(/0 or more/);
  expect(await open()).toEqual(unknown);

  const arrival = { shop: line.shop, source: "file", arrivedAt: new Date("2020-01-01"), lines: [] };
  await writeShopStock(database.db, arrival);
  await writeShopStock(database.db, { ...arrival, source: "another" });
  expect(await open()).toEqual({
    ...unknown,
    coverage: { status: "all-reported", countedShops: 1, shopsWithArrivals: 1 },
  });
});

it("shows only the chosen printing's lines and counts each shop once, even off the page", async () => {
  await loadShops(database.db, testShops);
  const arrived = await loadStock(database, [
    { ...line, quantity: 2, shopPrice: "1.23", lang: "ja" },
    { ...line, finish: "foil", condition: "lightly_played", quantity: null, shopPrice: null },
    { ...line, condition: "damaged", quantity: 0 },
    { ...line, lang: "fr", quantity: null, inStock: false },
    { ...line, scryfallId: first },
    { ...line, shop: "test-midtown" },
    { ...line, shop: "test-unlisted" },
  ]);
  const result = await open();
  expect(result.coverage).toEqual({ status: "partial", countedShops: 2, shopsWithArrivals: 1 });
  expect(result.printings.map((p) => [p.scryfallId, p.shopCount])).toEqual([
    [first, 1],
    [printingId, 1],
  ]);
  const listing = { shop: line.shop, finish: "nonfoil", condition: "near_mint", language: "en" };
  expect(result.printings.map((p) => p.listings)).toEqual([
    [{ ...listing, shopPrice: "1.00" }],
    [
      { ...listing, language: "ja", shopPrice: "1.23" },
      { ...listing, finish: "foil", condition: "lightly_played", shopPrice: null },
    ],
  ]);
  const lastUpdated = arrived.toISOString();
  expect(result.shops).toEqual([
    {
      slug: line.shop,
      name: overnight.name,
      distanceMiles: 0,
      openNow: "open",
      goPath: `/api/go?shop=overnight&from=card&printing=${printingId}`,
      lines: [
        {
          finish: "nonfoil",
          condition: "near_mint",
          language: "ja",
          quantity: 2,
          inStock: true,
          shopPrice: "1.23",
          lastUpdated,
        },
        {
          finish: "foil",
          condition: "lightly_played",
          language: "en",
          quantity: null,
          inStock: true,
          shopPrice: null,
          lastUpdated,
        },
      ],
    },
  ]);
  const byId = await open(`${area}&pageSize=1`);
  expect(byId.shops).toEqual(result.shops);
  expect(byId.printings).toEqual([result.printings[0]]);
  const byKey = await answerCard(
    database.db,
    new Request(`http://localhost/?${area}&printing=${printingId}&pageSize=1`),
    { cardKey },
  );
  expect(await byKey.response.json()).toEqual(byId);

  const all = await open("");
  expect(all.printings.map((p) => p.shopCount)).toEqual([1, 2]);
  expect(all.shops.map((shop) => shop.slug)).toEqual([line.shop, "test-midtown"]);
  for (const shop of all.shops) expect(shop).not.toHaveProperty("distanceMiles");
  expect(all.shops[1]?.openNow).toBe("unknown");
});

it("skips per-printing listings when printingListings=none while keeping shopCount and selected shops", async () => {
  await loadShops(database.db, testShops);
  await loadStock(database, [
    { ...line, quantity: 2, shopPrice: "1.23", lang: "ja" },
    { ...line, finish: "foil", condition: "lightly_played", quantity: null, shopPrice: null },
    { ...line, condition: "damaged", quantity: 0 },
    { ...line, scryfallId: first },
    { ...line, shop: "test-midtown" },
    { ...line, shop: "test-unlisted" },
  ]);
  for (const base of [area, ""]) {
    const full = await open(base);
    const explicitAll = await open(`${base}${base ? "&" : ""}printingListings=all`);
    const compact = await open(`${base}${base ? "&" : ""}printingListings=none`);
    expect(explicitAll).toEqual(full);
    expect(compact).toEqual({
      ...full,
      printings: full.printings.map((printing) => ({ ...printing, listings: [] })),
    });
    expect(compact.shops).toEqual(full.shops);
    expect(compact.printings.map((p) => [p.scryfallId, p.shopCount])).toEqual(
      full.printings.map((p) => [p.scryfallId, p.shopCount]),
    );
  }
  const compactByKey = await answerCard(
    database.db,
    new Request(
      `http://localhost/api/cards/${cardKey}?${area}&printing=${syntheticId(99)}&printingListings=none`,
    ),
    { cardKey },
  );
  expect(compactByKey.response.status).toBe(409);
  const gone = inContract(
    "GET /api/cards/{cardKey}",
    409,
    (await compactByKey.response.json()) as CardResponse,
  );
  expect(gone).toMatchObject({
    ok: false,
    refusal: "printing-unavailable",
    printings: [
      { scryfallId: first, shopCount: 1, listings: [] },
      { scryfallId: printingId, shopCount: 1, listings: [] },
    ],
  });
});

it("lets the page filter other printings to the shops and lowest prices search finds", async () => {
  await loadShops(database.db, testShops);
  await loadStock(database, [
    { ...line, shopPrice: "2.00" },
    { ...line, finish: "foil", shopPrice: "9.99" },
    { ...line, shop: "test-midtown", finish: "foil", shopPrice: "10.50" },
    { ...line, shop: "test-midtown", finish: "foil", condition: "damaged", shopPrice: "4.00" },
    { ...line, shop: "test-downtown", finish: "foil", shopPrice: null },
    { ...line, shop: "test-midtown", scryfallId: first, lang: "ja", shopPrice: "0.50" },
  ]);
  const { printings } = await open("");
  for (const [text, keep] of [
    ["is:foil", (l) => l.finish === "foil"],
    ["is:nonfoil", (l) => l.finish === "nonfoil"],
    ["lang:ja", (l) => l.language === "ja"],
  ] as [string, (listing: PrintingListing) => boolean][]) {
    const query = new URLSearchParams({ q: `!"Lightning Bolt" unique:prints ${text}` });
    const request = new Request(`http://localhost/api/search?${query}`);
    const { response } = await answerSearch(database.db, request);
    const found = (await response.json()) as SearchResponse;
    if (!found.ok) throw new Error(found.refusal);
    const searched = found.cards.map((card) => [
      card.printing.scryfallId,
      Object.fromEntries(card.shops.map((shop) => [shop.slug, shop.lowestShopPrice])),
    ]);
    const recounted = printings.flatMap(({ scryfallId, listings }) => {
      const lowest: Record<string, string | null> = {};
      for (const { shop, shopPrice } of listings.filter(keep)) {
        const best = lowest[shop] ?? null;
        const lower = best === null || (shopPrice !== null && Number(shopPrice) < Number(best));
        lowest[shop] = lower ? shopPrice : best;
      }
      return Object.keys(lowest).length ? [[scryfallId, lowest]] : [];
    });
    expect(searched.length, text).toBeGreaterThan(0);
    expect(Object.fromEntries(recounted), text).toEqual(Object.fromEntries(searched));
  }
});

it("uses one instant in each shop's time zone, including closing time", async () => {
  await loadShops(database.db, [{ ...overnight, slug: "east", timeZone: "America/New_York" }]);
  await loadStock(database, [line, { ...line, shop: "east" }]);
  expect((await open()).shops.map((shop) => [shop.slug, shop.openNow])).toEqual([
    ["east", "closed"],
    ["overnight", "open"],
  ]);
  const closing = new Date("2026-11-07T07:00:00Z");
  expect((await open(area, closing)).shops.map((shop) => shop.openNow)).toEqual([
    "closed",
    "closed",
  ]);
});

it("uses the request clock for release order as well as hours", async () => {
  const request = new Request("http://localhost/");
  const today = await answerCard(database.db, request, { cardKey });
  expect(await today.response.json()).toMatchObject({ printing: { scryfallId: first } });
  vi.setSystemTime(new Date("2026-11-09T12:00:00Z"));
  const released = await answerCard(database.db, request, { cardKey });
  expect(await released.response.json()).toMatchObject({ printing: { scryfallId: printingId } });
});

it("keeps counts on alternatives and never borrows another printing's stock", async () => {
  await loadStock(database, [line, { ...line, scryfallId: first, quantity: 0 }]);
  const alternative = await open();
  expect(alternative.printings.map((p) => [p.scryfallId, p.shopCount])).toEqual([
    [printingId, 1],
    [first, 0],
  ]);
  const request = new Request(`http://localhost/?${area}&printing=${syntheticId(99)}`);
  const { response } = await answerCard(database.db, request, { cardKey });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({
    ok: false,
    refusal: "printing-unavailable",
    requestedPrintingId: syntheticId(99),
    cardKey,
    name: "Lightning Bolt",
    printings: alternative.printings,
    coverage: alternative.coverage,
    nextCursor: null,
    message: expect.any(String),
  });
  const selected = await answerCard(database.db, new Request("http://localhost/"), {
    printingId: first,
  });
  expect(await selected.response.json()).toMatchObject({
    printing: { scryfallId: first },
    shops: [],
  });
});

it("uses the first area and rejects a bad one before the read deadline", async () => {
  expect(await open(`${area}&place=bad&miles=0`)).toEqual(await open());
  for (const query of [
    "miles=1",
    "place=0,0",
    "place=&miles=1",
    "place=91,0&miles=1",
    "place=0,0&miles=0&miles=1",
  ]) {
    for (const path of [{ cardKey }, { printingId }]) {
      const { response } = await answerCard(
        database.db,
        new Request(`http://localhost/?${query}`),
        path,
        0,
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        ok: false,
        refusal: "bad-request",
        message: expect.any(String),
      });
    }
  }
});

it("keeps an old arrival time in UTC even in a different database time zone", async () => {
  const arrivedAt = new Date("2019-05-06T01:02:03.004Z");
  await writeShopStock(database.db, {
    shop: line.shop,
    source: "old",
    arrivedAt,
    lines: [
      {
        scryfallId: printingId,
        finish: "foil",
        condition: "damaged",
        lang: "en",
        inStock: true,
        shopPrice: "2.30",
      },
    ],
  });
  await database.db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL TIME ZONE 'America/Los_Angeles'`);
    await tx.execute(sql`SET LOCAL DateStyle TO 'SQL, DMY'`);
    const { response } = await answerCard(tx, new Request("http://localhost/"), { printingId });
    expect(await response.json()).toMatchObject({
      shops: [
        { lines: [{ lastUpdated: arrivedAt.toISOString(), quantity: null, shopPrice: "2.30" }] },
      ],
    });
  });
});

it.runIf(hasRealPostgres)(
  "keeps copy details, counts and coverage together across a concurrent delivery",
  async () => {
    await loadShops(database.db, [testShop("second")]);
    const arrived = await loadStock(database, [line, { ...line, scryfallId: first }]);
    const before = await open();
    const writer = await openTestDatabase();
    try {
      let pending!: ReturnType<typeof open>;
      await writer.db.transaction(async (tx) => {
        await tx.execute(sql`LOCK TABLE stock_line IN ACCESS EXCLUSIVE MODE`);
        pending = open();
        await vi.waitFor(async () => {
          const [row] = await rows<{ waiting: boolean }>(
            tx,
            sql`SELECT EXISTS (
              SELECT FROM pg_locks WHERE relation = 'stock_line'::regclass AND NOT granted
                AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
            ) AS waiting`,
          );
          expect(row?.waiting).toBe(true);
        });
        for (const shop of [line.shop, "second"]) {
          await writeShopStock(tx, {
            shop,
            source: "test",
            arrivedAt: new Date(arrived.getTime() + 1_000),
            lines: [
              {
                scryfallId: printingId,
                finish: "nonfoil",
                condition: "near_mint",
                lang: "en",
                quantity: 2,
                shopPrice: "1.23",
              },
            ],
          });
        }
      });
      const during = await pending;
      const after = await open();
      expect(before.printings.map((p) => p.shopCount)).toEqual([1, 1]);
      expect(after.printings.map((p) => [p.scryfallId, p.shopCount])).toEqual([
        [printingId, 2],
        [first, 0],
      ]);
      expect(after.coverage.shopsWithArrivals).toBe(2);
      expect(after.shops.map((s) => s.lines[0]?.shopPrice)).toEqual(["1.23", "1.23"]);
      expect([before, after]).toContainEqual(during);
    } finally {
      await writer.close();
    }
  },
);
