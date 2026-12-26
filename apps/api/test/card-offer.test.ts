import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { readCardPage } from "@/db/card-page";
import { closeDbs, getDb } from "@/db/client";
import { offerPlansFor } from "@/db/offer-plans";
import { lostConnection, readsBefore, rows, type Db } from "@/db/query";
import { prepareSqlSearch, search } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import type { CardResponse } from "@/lib/contract";
import { createHttpClient } from "@/lib/http-client";
import { importTagFile } from "@/lib/scryfall/tag-import";
import { inContract } from "./contract-check";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  resetTags,
  type TestDatabase,
} from "./db";
import { syntheticId, syntheticPrinting } from "./scryfall-fixtures";
import {
  loadPrices,
  loadPrintings,
  loadStock,
  markMissing,
  testShops,
  testArea,
} from "./search-fixtures";
import {
  ART_TAGGINGS,
  artTagLines,
  changedTagLine,
  fakeScryfallTags,
  FUNCTION_TAGGINGS,
  tagIds,
} from "./tag-fixtures";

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
  const body = inContract("GET /api/cards/{cardKey}", 200, (await response.json()) as CardResponse);
  expect(response.status).toBe(200);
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
    goPath: `/api/go?shop=test-downtown&from=card&printing=${older}`,
  };
  expect(result.offer).toEqual({
    status: "unchanged",
    previousPrice: "1.23",
    currentPrice: "1.23",
    shop,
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

    // Distinct terms keep the SQL above OfferPlans's size cap even with group deduplication.
    const largeTerms = ["t:instant", ...Array.from({ length: 40 }, (_, i) => `o:word${i}`)];
    const large = { ...selection, q: largeTerms.join(" or ") };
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
    const result = await search(database.db, { text: q, area: testArea });
    expect(result.ok && result.cards[0]?.printing.scryfallId).toBe(first);
    const offer = (await open({ ...selection, q, printing: first })).offer;
    expect(offer?.matches.map((line) => line.scryfallId)).toEqual(
      first === older ? [older, printing] : [printing, older],
    );
  }
});

it("leaves a removed finish's market price out of the offer (LCB-360)", async () => {
  await loadStock(database, [cheap, { ...cheap, scryfallId: printing }]);
  const matches = async (q: string) =>
    (await open({ ...selection, q })).offer?.matches.map((line) => line.scryfallId);
  const listFinishes = (finishes: string) =>
    database.db.execute(sql`UPDATE card_printing
      SET data = jsonb_set(data, '{finishes}', ${finishes}::text::jsonb)
      WHERE scryfall_id = ${older}`);
  expect(await matches("bolt usd=2")).toEqual([older]);
  expect(await matches("bolt prefer:usd-low")).toEqual([older, printing]);
  try {
    await listFinishes('["foil"]');
    expect(await matches("bolt usd=2")).toEqual([]);
    // Its foil's $20.00 counts now, above the other printing's $5.00.
    expect(await matches("bolt prefer:usd-low")).toEqual([printing, older]);
  } finally {
    await listFinishes('["nonfoil", "foil"]');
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
  const grouped = await search(database.db, { text: q, area: testArea });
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
  expect((await open({ ...selection, q: "t:instant" })).offer?.status).toBe("unavailable");
  expect(
    (await open({ ...selection, q: "bolt include:extras" })).offer?.matches[0]?.scryfallId,
  ).toBe(extra);
  expect(
    (await open({ ...selection, q: "t:token include:extras" })).offer?.matches[0]?.scryfallId,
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
    const refused = await search(database.db, { text: q, area: testArea });
    expect(refused.ok).toBe(false);
    const request = new Request(
      `http://localhost/?${new URLSearchParams({ ...selection, ...area, q })}`,
    );
    const { response } = await answerCard(database.db, request, { cardKey });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(refused);
  }
  const q = "bolt kw:nonexistent o:/(/ -shop:okc prefer:oldest prefer:newest";
  const result = await search(database.db, { text: q, area: testArea });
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
  for (const price of ["", "0", "0.00", "-1.23", "01.23", "1.234", "1e2", "100000000.00"]) {
    invalid.push(new URLSearchParams({ ...selection, price }));
  }
  for (const slug of ["", "two shops"]) {
    invalid.push(new URLSearchParams({ ...selection, shop: slug }));
  }
  for (const query of invalid) {
    const request = new Request(`http://localhost/?${query}`);
    const { response } = await answerCard(database.db, request, { cardKey }, 0);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      ok: false,
      refusal: "bad-request",
      message: expect.any(String),
    });
  }
  const query = new URLSearchParams(selection);
  query.delete("printing");
  const request = new Request(`http://localhost/?${query}`);
  const { response } = await answerCard(database.db, request, { printingId: printing }, 0);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    ok: false,
    refusal: "bad-request",
    message: expect.any(String),
  });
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
  "reads today's price again after one lost connection and stops after a second",
  async () => {
    await loadStock(database, [{ ...cheap, shopPrice: "6.54" }]);
    const writer = await openTestDatabase();
    const openWhileLosing = (losses: number) =>
      writer.db.transaction(async (tx) => {
        await tx.execute(sql`LOCK TABLE stock_line IN ACCESS EXCLUSIVE MODE`);
        const pending = open(selection, getDb("cards")).catch((error: unknown) => error);
        const lost = new Set<number>();
        while (lost.size < losses) {
          const pid = await vi.waitFor(async () => {
            const [reader] = await rows<{ pid: number }>(
              tx,
              sql`SELECT pid FROM pg_locks
                WHERE relation = 'stock_line'::regclass AND NOT granted
                  AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`,
            );
            if (!reader || lost.has(reader.pid)) throw new Error("no new read is waiting");
            return reader.pid;
          });
          lost.add(pid);
          await tx.execute(sql`SELECT pg_terminate_backend(${pid}::int)`);
        }
        return { pending };
      });
    try {
      const once = await openWhileLosing(1);
      expect(await once.pending).toMatchObject({
        offer: { status: "changed", currentPrice: "6.54" },
      });
      const twice = await openWhileLosing(2);
      expect(lostConnection(await twice.pending)).toBe(true);
      expect((await open(selection, getDb("cards"))).offer?.currentPrice).toBe("6.54");
    } finally {
      await writer.close();
    }
  },
);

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

it("keeps tag names and child links current for search and price checks across tag imports", async () => {
  await resetTags(database);
  const art30 = syntheticId(30);
  const sundialA = "00000000-0000-4000-8000-000000000201";
  const sundialB = "00000000-0000-4000-8000-000000000202";
  const sharedTags = [
    JSON.stringify({
      object: "tag",
      id: sundialA,
      slug: "sundial",
      label: "sundial",
      type: "illustration",
      aliases: [],
      parent_ids: [],
      child_ids: [],
      taggings: [{ illustration_id: art30 }],
    }),
    JSON.stringify({
      object: "tag",
      id: sundialB,
      slug: "sun-dial",
      label: "Sun Dial",
      type: "illustration",
      aliases: ["kolaghan's clan"],
      parent_ids: [],
      child_ids: [],
      taggings: [{ illustration_id: art30 }],
    }),
  ];
  const withChanges = (
    changes: Record<string, Record<string, unknown>>,
    extraLines: string[] = [],
  ) => [
    ...artTagLines.map((line) => {
      const id = (JSON.parse(line) as { id: string }).id;
      return id in changes ? changedTagLine(id, changes[id]!) : line;
    }),
    ...extraLines,
  ];
  const initialLines = withChanges(
    {
      [tagIds.echoverse]: { taggings: [] },
      [tagIds.echoverseArcavios]: { taggings: [] },
      [tagIds.hexhavenLocation]: { taggings: [{ illustration_id: art30 }] },
      [tagIds.doppelganger]: { taggings: [{ illustration_id: art30 }] },
      [tagIds.zettaiRyoiki]: { taggings: [{ illustration_id: art30 }] },
    },
    sharedTags,
  );
  const fake = fakeScryfallTags({ art_tags: initialLines });
  const client = createHttpClient({ fetch: fake.fetch, sleep: async () => {} });
  try {
    const first = await importTagFile({ kind: "art", db: database.db, client });
    expect(first.status).toBe("succeeded");

    await loadStock(database, [
      { ...cheap, scryfallId: older, shopPrice: "0.50" },
      { ...cheap, scryfallId: otherArt, shopPrice: "1.23" },
    ]);

    for (const q of [
      "art:hexhaven",
      "art:echoverse",
      "art:Doppelgänger",
      "art:doppel-ganger",
      "art:絶対領域",
      "art:kolaghans-clan",
      "art:sundial",
      "art:sun-dial",
      "art:doppelganger art:hexhaven",
    ]) {
      const found = await search(database.db, { text: q, area: testArea });
      expect(found.ok && found.cards.map((c) => c.printing.scryfallId), q).toEqual([otherArt]);
      const body = await open({ ...selection, q });
      expect(body.offer, q).toMatchObject({
        status: "unchanged",
        currentPrice: "1.23",
        matches: [{ scryfallId: otherArt }],
        warnings: [],
      });
    }

    fake.state.updatedAt = "2026-10-29T21:00:39.000+00:00";
    fake.state.art_tags = withChanges(
      {
        [tagIds.echoverse]: { taggings: [] },
        [tagIds.echoverseArcavios]: { child_ids: [], taggings: [] },
        [tagIds.zircon]: { child_ids: [tagIds.hexhavenLocation], taggings: [] },
        [tagIds.hexhavenLocation]: {
          aliases: ["Strix-Campus!"],
          parent_ids: [tagIds.zircon],
          taggings: [{ illustration_id: art30 }],
        },
        [tagIds.doppelganger]: { taggings: [{ illustration_id: art30 }] },
        [tagIds.zettaiRyoiki]: { taggings: [{ illustration_id: art30 }] },
      },
      sharedTags,
    );
    const second = await importTagFile({ kind: "art", db: database.db, client });
    expect(second.status).toBe("succeeded");

    const oldAliasSearch = await search(database.db, { text: "art:hexhaven", area: testArea });
    expect(oldAliasSearch).toMatchObject({
      ok: false,
      refusal: "all-ignored",
      warnings: [{ reason: 'no art tag is named "hexhaven"' }],
    });
    const oldAliasReq = new Request(
      `http://localhost/?${new URLSearchParams({ ...selection, ...area, q: "art:hexhaven" })}`,
    );
    const { response: oldAliasRes } = await answerCard(database.db, oldAliasReq, { cardKey });
    expect(await oldAliasRes.json()).toMatchObject({
      ok: false,
      refusal: "all-ignored",
      warnings: [{ reason: 'no art tag is named "hexhaven"' }],
    });

    for (const q of ["art:strix-campus", 'art:"Strix Campus"', "art:zircon"]) {
      const found = await search(database.db, { text: q, area: testArea });
      expect(found.ok && found.cards.map((c) => c.printing.scryfallId), q).toEqual([otherArt]);
      expect((await open({ ...selection, q })).offer, q).toMatchObject({
        status: "unchanged",
        currentPrice: "1.23",
        matches: [{ scryfallId: otherArt }],
      });
    }

    const oldParentSearch = await search(database.db, { text: "art:echoverse", area: testArea });
    expect(oldParentSearch.ok && oldParentSearch.cards).toEqual([]);
    expect((await open({ ...selection, q: "art:echoverse" })).offer?.status).toBe("unavailable");
  } finally {
    await resetTags(database);
  }
});

// The card's page has one connection, so terms that each read their tag's taggings again
// could keep it busy for everyone.
it("reads the taggings once however many tag terms a price check repeats", async () => {
  await resetTags(database);
  const fake = fakeScryfallTags();
  const client = createHttpClient({ fetch: fake.fetch, sleep: async () => {} });
  try {
    for (const kind of ["art", "function"] as const) {
      const imported = await importTagFile({ kind, db: database.db, client });
      expect(imported.status).toBe("succeeded");
    }
    await loadStock(database, [cheap]);
    // The card has neither tag, so every term is tested.
    const spelled = [
      "-art:echoverse",
      "-atag:ECHOVERSE",
      "-art:Echo-Verse",
      "-otag:sacrificematters",
    ];
    const repeated = Array.from({ length: 56 }, (_, n) => spelled[n % spelled.length]).join(" ");
    const readSoFar = async (tx: Db) => {
      const [counted] = await rows<{ total: number }>(
        tx,
        sql`SELECT sum(pg_stat_get_xact_tuples_returned(relation))::int AS total
            FROM (SELECT 'tagging'::regclass::oid UNION ALL
              SELECT indexrelid FROM pg_index WHERE indrelid = 'tagging'::regclass) AS r (relation)`,
      );
      return counted!.total;
    };
    const check = (q: string) =>
      database.db.transaction(async (tx) => {
        const before = await readSoFar(tx);
        const { offer } = await open({ ...selection, q }, tx);
        return { offer, read: (await readSoFar(tx)) - before };
      });
    const { offer, read } = await check(repeated);
    expect(offer).toMatchObject({ status: "unchanged", currentPrice: "1.23", warnings: [] });
    // Once for each kind of tag at most.
    expect(read).toBeGreaterThan(0);
    expect(read).toBeLessThanOrEqual(2 * (ART_TAGGINGS + FUNCTION_TAGGINGS));
    // Echoverse is no function tag, so that term is ignored, and its art tag's taggings stay unread.
    const alone = await check("-art:hexhaven");
    const withIgnored = await check("-art:hexhaven function:echoverse");
    expect(withIgnored.offer).toMatchObject({ warnings: [expect.anything()] });
    expect(withIgnored.read).toBe(alone.read);
    const functionOnly = await check("-otag:sacrificematters");
    expect(functionOnly.offer).toMatchObject({ status: "unchanged", currentPrice: "1.23" });
    expect(functionOnly.read).toBeLessThanOrEqual(2 * FUNCTION_TAGGINGS);
  } finally {
    await resetTags(database);
  }
});

it("honours hidden tags in price checks, including hidden parents and shared names", async () => {
  await resetTags(database);
  const art30 = syntheticId(30);
  const defaultArt = (JSON.parse(syntheticPrinting(2)) as { illustration_id: string })
    .illustration_id;
  const sundialA = "00000000-0000-4000-8000-000000000301";
  const sundialB = "00000000-0000-4000-8000-000000000302";
  const fake = fakeScryfallTags({
    art_tags: [
      ...artTagLines.map((line) => {
        const id = (JSON.parse(line) as { id: string }).id;
        if (id === tagIds.echoverse) return changedTagLine(id, { taggings: [] });
        if (id === tagIds.echoverseArcavios) {
          return changedTagLine(id, { taggings: [{ illustration_id: defaultArt }] });
        }
        if (id === tagIds.hexhavenLocation) {
          return changedTagLine(id, { taggings: [{ illustration_id: art30 }] });
        }
        return line;
      }),
      JSON.stringify({
        object: "tag",
        id: sundialA,
        slug: "sundial",
        label: "sundial",
        type: "illustration",
        aliases: [],
        parent_ids: [],
        child_ids: [],
        taggings: [{ illustration_id: defaultArt }],
      }),
      JSON.stringify({
        object: "tag",
        id: sundialB,
        slug: "sun-dial",
        label: "Sun Dial",
        type: "illustration",
        aliases: [],
        parent_ids: [],
        child_ids: [],
        taggings: [{ illustration_id: art30 }],
      }),
    ],
  });
  const client = createHttpClient({ fetch: fake.fetch, sleep: async () => {} });
  const checkOffer = async (q: string, hiddenTags: string[]) => {
    const read = readsBefore(database.db, performance.now() + 5_000);
    const context = { area: testArea, hiddenTags, oneCard: true };
    const prepared = await prepareSqlSearch(read, q, context);
    if (!prepared.ok) return prepared;
    return readCardPage(
      database.db,
      { cardKey, printingId: printing },
      {
        area: testArea,
        cursor: null,
        pageSize: 24,
        now: new Date(),
        offer: {
          plans: offerPlansFor(database.db),
          shop,
          previousPrice: "1.23",
          condition: prepared.pair ?? prepared.printing,
          result: prepared.result,
          extras: prepared.extras,
          taggings: prepared.taggings,
          preference: prepared.preference,
          warnings: prepared.warnings,
        },
      },
    );
  };
  try {
    expect((await importTagFile({ kind: "art", db: database.db, client })).status).toBe(
      "succeeded",
    );
    await loadStock(database, [
      { ...cheap, scryfallId: older, shopPrice: "0.50" },
      { ...cheap, scryfallId: otherArt, shopPrice: "1.23" },
    ]);

    expect(await checkOffer("art:hexhaven", [tagIds.hexhavenLocation])).toMatchObject({
      ok: false,
      refusal: "all-ignored",
      warnings: [{ reason: 'the art tag "hexhaven" is hidden' }],
    });

    const throughHiddenParent = await checkOffer("art:echoverse", [tagIds.echoverseArcavios]);
    expect(throughHiddenParent).toMatchObject({
      ok: true,
      offer: {
        status: "unchanged",
        currentPrice: "1.23",
        matches: [{ scryfallId: otherArt }],
        warnings: [],
      },
    });

    const oneSharedHidden = await checkOffer("art:sundial", [sundialA]);
    expect(oneSharedHidden).toMatchObject({
      ok: true,
      offer: {
        status: "unchanged",
        currentPrice: "1.23",
        matches: [{ scryfallId: otherArt }],
        warnings: [],
      },
    });

    expect(await checkOffer("art:sundial", [sundialA, sundialB])).toMatchObject({
      ok: false,
      refusal: "all-ignored",
      warnings: [{ reason: 'the art tag "sundial" is hidden' }],
    });
  } finally {
    await resetTags(database);
  }
});
