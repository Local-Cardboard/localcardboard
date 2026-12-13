import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { closeDbs, getDb } from "@/db/client";
import { rows, type Db } from "@/db/query";
import { search } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import type { CardResponse } from "@/lib/cards";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "./db";
import { syntheticId, syntheticPrinting } from "./scryfall-fixtures";
import {
  loadPrices,
  loadPrintings,
  loadStock,
  markMissing,
  testShops,
  tulsaArea,
} from "./search-fixtures";

const cardKey = "4457ed35-7c10-48c8-9776-456485fdf070";
const printing = syntheticId(1);
const older = syntheticId(2);
const otherArt = syntheticId(3);
const otherCard = syntheticId(4);
const missing = syntheticId(5);
const hidden = syntheticId(6);
const extra = syntheticId(7);
const shop = "test-downtown";
const selection = { printing, shop, price: "1.23", q: "bolt" };
const area = { place: "36.154,-95.9928", miles: "10" };
const cheap = { shop, scryfallId: older, shopPrice: "1.23" };
let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  await loadPrintings(database, [
    syntheticPrinting(1, { released_at: "2022-01-01" }),
    syntheticPrinting(2, { released_at: "2010-01-01", set: "lea" }),
    syntheticPrinting(3, { illustration_id: syntheticId(30) }),
    syntheticPrinting(4, { oracle_id: otherCard, name: "Another Bolt" }),
    syntheticPrinting(5),
    syntheticPrinting(6, { content_warning: true }),
    syntheticPrinting(7, { layout: "token", type_line: "Token Creature" }),
  ]);
  await markMissing(database, [missing]);
  await loadPrices(database, [
    { scryfallId: older, finish: "nonfoil", price: "2.00" },
    { scryfallId: older, finish: "foil", price: "20.00" },
    { scryfallId: printing, finish: "nonfoil", price: "5.00" },
  ]);
});

beforeEach(async () => {
  await resetShops(database);
  await loadShops(database.db, testShops);
});

afterAll(async () => {
  await closeDbs();
  await database.close();
});

async function open(params: Record<string, string>, db: Db = database.db) {
  const request = new Request(`http://localhost/?${new URLSearchParams({ ...area, ...params })}`);
  const { response } = await answerCard(db, request, { cardKey });
  expect(response.status).toBe(200);
  const body = (await response.json()) as CardResponse;
  if (!body.ok) throw new Error(body.refusal);
  return body;
}

it("keeps the picture and opens every cheapest matching line, even off the page", async () => {
  const arrived = await loadStock(database, [
    { ...cheap, condition: "lightly_played", quantity: null },
    { ...cheap, quantity: 2 },
    { ...cheap, scryfallId: printing, shopPrice: "4.56" },
    { ...cheap, shop: "test-midtown", shopPrice: "0.99" },
    { ...cheap, scryfallId: missing, shopPrice: "0.01" },
    { ...cheap, scryfallId: hidden, shopPrice: "0.01" },
  ]);
  const picture = await open({ printing, pageSize: "1" });
  expect(picture).not.toHaveProperty("offer");
  const result = await open({ ...selection, pageSize: "1" });
  expect(result).toEqual({ ...picture, offer: expect.anything() });
  expect(result.printings.map((p) => p.scryfallId)).not.toContain(older);
  expect(result.printing.scryfallId).toBe(printing);
  expect(result.shops[0]?.lines[0]?.shopPrice).toBe("4.56");
  const line = {
    scryfallId: older,
    setCode: "lea",
    collectorNumber: "s2",
    finish: "nonfoil",
    language: "en",
    inStock: true,
    shopPrice: "1.23",
    lastUpdated: arrived.toISOString(),
  };
  expect(result.offer).toEqual({
    status: "unchanged",
    previousPrice: "1.23",
    currentPrice: "1.23",
    shop,
    goPath: "/api/go?shop=test-downtown",
    warnings: [],
    matches: [
      { ...line, condition: "near_mint", quantity: 2 },
      { ...line, condition: "lightly_played", quantity: null },
    ],
  });
  expect((await open({ ...selection, pageSize: "1" })).offer).toEqual(result.offer);
});

it("compares the old amount only after finding today's lowest priced copies", async () => {
  await loadStock(database, [cheap, { ...cheap, scryfallId: printing, shopPrice: "0.50" }]);
  expect((await open(selection)).offer).toMatchObject({
    status: "changed",
    previousPrice: "1.23",
    currentPrice: "0.50",
    matches: [{ scryfallId: printing }],
  });
  await loadStock(database, [{ ...cheap, shopPrice: "2.01" }]);
  expect((await open(selection)).offer).toMatchObject({ status: "changed", currentPrice: "2.01" });
  await loadStock(database, [
    { ...cheap, shopPrice: null },
    { ...cheap, finish: "foil", quantity: 0 },
  ]);
  expect((await open(selection)).offer).toEqual({
    status: "unavailable",
    previousPrice: "1.23",
    currentPrice: null,
    matches: [],
    shop,
    warnings: [],
  });
});

it.runIf(hasRealPostgres)(
  "keeps twelve repeated price searches per connection and makes room again on reconnect",
  async () => {
    await loadStock(database, [cheap]);
    const cards = getDb("cards");
    const planCount = async () => {
      const [count] = await rows<{ total: number }>(
        cards,
        sql`SELECT count(*)::int AS total FROM pg_prepared_statements
            WHERE strpos(statement, ${"row_to_json(card_page)"}) > 0`,
      );
      return count!.total;
    };
    const colours = "w u b r g wu wb wr wg ub ur ug br bg rg".split(" ");
    const searches = colours.map((colour) => ({ ...selection, q: `c<=${colour}` }));
    for (const params of searches) await open(params, cards);
    expect(await planCount()).toBe(0);

    const large = { ...selection, q: Array(18).fill("t:instant").join(" or ") };
    const offer = (await open(large, cards)).offer;
    expect(offer?.status).toBe("unchanged");
    expect((await open(large, cards)).offer).toEqual(offer);
    expect(await planCount()).toBe(0);

    for (const params of searches) {
      const first = await open(params, cards);
      expect((await open(params, cards)).offer).toEqual(first.offer);
    }
    expect(await planCount()).toBe(12);

    await cards.$client.close();
    await open(searches[0]!, cards);
    await open(selection, cards);
    expect(await planCount()).toBe(0);
    await cards.$client.close();
    await open(selection, cards);
    expect(await planCount()).toBe(0);
    await open(selection, cards);
    expect(await planCount()).toBe(1);
  },
);

it("applies finish, language, set and both kinds of price to the same copy", async () => {
  await loadStock(database, [
    cheap,
    { ...cheap, finish: "foil", lang: "ja", shopPrice: "12.00" },
    { ...cheap, scryfallId: printing, lang: "ja", shopPrice: "0.99" },
  ]);
  for (const q of [
    "is:foil shopprice<10",
    "lang:en is:foil",
    "s:m11 is:foil",
    "is:foil usd<10",
    "-shop:downtown",
  ]) {
    expect((await open({ ...selection, q })).offer?.status, q).toBe("unavailable");
  }
  const q = "(s:lea -is:nonfoil lang:ja) or (is:foil shopprice<10)";
  expect((await open({ ...selection, q })).offer).toMatchObject({
    currentPrice: "12.00",
    matches: [{ scryfallId: older, finish: "foil", language: "ja" }],
  });
});

it("uses the search preference to order price ties without dropping any", async () => {
  await loadStock(database, [cheap, { ...cheap, scryfallId: printing }]);
  for (const [option, first] of [
    ["prefer:oldest", older],
    ["prefer:newest", printing],
    ["prefer:usd-low", older],
    ["prefer:usd-high", printing],
  ] as const) {
    const q = `bolt ${option}`;
    const result = await search(database.db, { text: q, area: tulsaArea });
    expect(result.ok && result.cards[0]?.printing.scryfallId).toBe(first);
    const offer = (await open({ ...selection, q, printing: first })).offer;
    expect(offer?.matches.map((line) => line.scryfallId)).toEqual(
      first === older ? [older, printing] : [printing, older],
    );
  }
});

it("keeps the selected printing or artwork and never crosses a card sharing that art", async () => {
  await loadStock(database, [
    cheap,
    { ...cheap, scryfallId: printing, shop: "test-midtown" },
    { ...cheap, scryfallId: otherArt, shopPrice: "0.33" },
    { ...cheap, scryfallId: otherCard, shopPrice: "0.10" },
  ]);
  const q = "bolt unique:art prefer:newest";
  const grouped = await search(database.db, { text: q, area: tulsaArea });
  const shown = grouped.ok && grouped.cards.find((c) => c.printing.scryfallId === printing);
  expect(shown && shown.shops.find((s) => s.slug === shop)?.lowestShopPrice).toBe("0.10");
  const price = { ...selection, q, price: "0.10" };
  expect((await open(price)).offer).toMatchObject({
    status: "changed",
    currentPrice: "1.23",
    matches: [{ scryfallId: older }],
  });
  expect((await open({ ...selection, q: "bolt unique:prints" })).offer?.status).toBe("unavailable");
  await loadStock(database, [
    { ...cheap, scryfallId: otherCard },
    { ...cheap, scryfallId: otherArt },
  ]);
  expect((await open(price)).offer?.status).toBe("unavailable");
});

it("excludes extras unless the search includes them", async () => {
  await loadStock(database, [{ ...cheap, scryfallId: extra }]);
  expect((await open(selection)).offer?.status).toBe("unavailable");
  expect(
    (await open({ ...selection, q: "bolt include:extras" })).offer?.matches[0]?.scryfallId,
  ).toBe(extra);
});

it("does not substitute a listed shop when the selected shop no longer counts", async () => {
  const slugs = ["test-unlisted", "test-oklahoma-city", shop];
  await loadStock(
    database,
    slugs.map((slug) => ({ ...cheap, shop: slug })),
  );
  for (const slug of ["test-unlisted", "test-oklahoma-city", "gone", "test"]) {
    expect((await open({ ...selection, shop: slug })).offer?.status).toBe("unavailable");
  }
  expect((await open({ ...selection, miles: "0.1" })).offer?.status).toBe("unavailable");
});

it("returns search warnings and refusals instead of broadening the offer", async () => {
  await loadStock(database, [cheap]);
  for (const q of [
    "bolt (",
    "kw:nonexistent",
    "is:foil (unique:prints)",
    "",
    "bolt\0",
    "x".repeat(10000),
  ]) {
    const refused = await search(database.db, { text: q, area: tulsaArea });
    expect(refused.ok).toBe(false);
    const request = new Request(
      `http://localhost/?${new URLSearchParams({ ...selection, ...area, q })}`,
    );
    const { response } = await answerCard(database.db, request, { cardKey });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: false,
      refusal: "search-refused",
      search: refused,
    });
  }
  const q = "bolt kw:nonexistent o:/(/ -shop:okc prefer:oldest prefer:newest";
  const result = await search(database.db, { text: q, area: tulsaArea });
  expect(result.warnings.length).toBeGreaterThan(0);
  expect((await open({ ...selection, q })).offer?.warnings).toEqual(result.warnings);
});

it("rejects incomplete, repeated or malformed price selections before reading", async () => {
  const invalid = [];
  for (const name of Object.keys(selection)) {
    const missingParam = new URLSearchParams(selection);
    missingParam.delete(name);
    const repeated = new URLSearchParams(selection);
    repeated.append(name, "x");
    invalid.push(missingParam, repeated);
  }
  for (const price of [
    "",
    "0",
    "0.00",
    "-1.23",
    "01.23",
    "1.234",
    "1e2",
    "100000000.00",
    "NaN",
    "null",
  ]) {
    invalid.push(new URLSearchParams({ ...selection, price }));
  }
  for (const slug of ["", "two shops"]) {
    invalid.push(new URLSearchParams({ ...selection, shop: slug }));
  }
  for (const query of invalid) {
    const request = new Request(`http://localhost/?${query}`);
    const { response } = await answerCard(database.db, request, { cardKey }, 0);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ ok: false, refusal: "bad-request" });
  }
  const query = new URLSearchParams(selection);
  query.delete("printing");
  const request = new Request(`http://localhost/?${query}`);
  const { response } = await answerCard(database.db, request, { printingId: printing }, 0);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ ok: false, refusal: "bad-request" });
});

it("keeps the retry and alternative printing paths on a price request", async () => {
  for (const id of [missing, hidden, otherCard]) {
    const request = new Request(
      `http://localhost/?${new URLSearchParams({ ...selection, printing: id })}`,
    );
    const { response } = await answerCard(database.db, request, { cardKey });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body).toMatchObject({
      refusal: "printing-unavailable",
      requestedPrintingId: id,
      cardKey,
    });
    expect(body).not.toHaveProperty("offer");
  }
  const request = new Request(`http://localhost/?${new URLSearchParams(selection)}`);
  const { response } = await answerCard(database.db, request, { cardKey }, 0);
  expect(response.status).toBe(503);
  expect(response.headers.get("Retry-After")).toBe("1");
});

it("checks printing facts across this card, including printings outside the chosen shop", async () => {
  await loadStock(database, [{ ...cheap, scryfallId: printing }]);
  const q = "bolt prints>1 -cheapest:usd -new:art";
  expect((await open({ ...selection, q })).offer?.status).toBe("unchanged");
  expect((await open({ ...selection, q: "bolt cheapest:usd" })).offer?.status).toBe("unavailable");
  await loadStock(database, [cheap]);
  expect((await open({ ...selection, q: "bolt cheapest:usd" })).offer?.status).toBe("unchanged");
});

it.runIf(hasRealPostgres)(
  "reads shop warnings, the picture and the price across one listing change",
  async () => {
    await loadStock(database, [{ ...cheap, scryfallId: printing }]);
    const params = { ...selection, q: "bolt shop:downtown" };
    const before = await open(params);
    expect(before.offer).toMatchObject({ status: "unchanged", warnings: [] });
    const writer = await openTestDatabase();
    try {
      let pending!: ReturnType<typeof open>;
      await writer.db.transaction(async (tx) => {
        await tx.execute(sql`LOCK TABLE stock_line IN ACCESS EXCLUSIVE MODE`);
        pending = open(params);
        await vi.waitFor(async () => {
          const blocked = await rows(
            tx,
            sql`SELECT FROM pg_locks
          WHERE relation = 'stock_line'::regclass AND NOT granted
            AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`,
          );
          expect(blocked.length).toBeGreaterThan(0);
        });
        await tx.execute(sql`UPDATE shop SET listed = false WHERE slug = ${shop}`);
        await tx.execute(sql`UPDATE stock_line SET shop_price = 6.54`);
      });
      expect(await pending).toEqual(before);
      const after = await open(params);
      expect(after.shops).toEqual([]);
      expect(after.offer).toMatchObject({
        status: "unavailable",
        warnings: [{ kind: "no-such-shop" }],
      });
    } finally {
      await writer.close();
    }
  },
);
