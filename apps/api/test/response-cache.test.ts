import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import * as cardPage from "@/db/card-page";
import { recordSearchChange } from "@/db/import-run";
import { AbortedError, DeadlineExceeded } from "@/db/query";
import {
  readCardFreshness,
  ResponseCache,
  responseCacheFor,
  type CacheEpoch,
} from "@/db/response-cache";
import * as searchEngine from "@/db/search/engine";
import { answerSearch } from "@/db/search/search-endpoint";
import { loadShops } from "@/db/shops";
import { answerShops } from "@/db/shops-endpoint";
import type { CardResponse, SearchResponse, ShopsResponse } from "@/lib/contract";
import type { CardFound } from "@localcardboard/contracts";
import { createHttpClient } from "@/lib/http-client";
import { importPrices } from "@/lib/mtgjson/import";
import { inContract } from "./contract-check";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { fakeRulingsHost, fakeSymbolHost, rulingLine, symbolReply } from "./fake-import-sources";
import { testShop } from "./fixtures";
import {
  cardIdentifierLines,
  fakeMtgjson,
  identifierRow,
  priceLines,
  priceRow,
  tokenIdentifierLines,
} from "./mtgjson-fixtures";
import { fixtureSetList, syntheticId, syntheticPrinting } from "./scryfall-fixtures";
import { loadPrintings, loadSets, loadStock, testShops } from "./search-fixtures";

const GENERATION = "ab".repeat(32);
const BOLT_ORACLE_ID = "4457ed35-7c10-48c8-9776-456485fdf070";
const PRINTING_1 = syntheticId(1);
const FIXTURE_SET_M11 = fixtureSetList.data.find((set) => set.code === "m11")!;

const TIMED_SHOP = testShop("timed-shop", {
  name: "Timed Shop",
  timeZone: "UTC",
  hours: {
    mon: [["12:00", "18:00"]],
    tue: [["12:00", "18:00"]],
    wed: [["12:00", "18:00"]],
    thu: [["12:00", "18:00"]],
    fri: [["12:00", "18:00"]],
    sat: [["12:00", "18:00"]],
    sun: [["12:00", "18:00"]],
  },
});

const svg = (name: string) => `<svg xmlns="http://www.w3.org/2000/svg"><!-- ${name} --></svg>`;

async function publishRevision(database: TestDatabase, revision: number, generation = GENERATION) {
  await database.rows(sql`
    INSERT INTO search_publication (id, revision, full_revision, published_revision, generation)
    VALUES (1, ${revision}, ${revision}, ${revision}, ${generation})
    ON CONFLICT (id) DO UPDATE SET
      revision = excluded.revision,
      full_revision = excluded.full_revision,
      published_revision = excluded.published_revision,
      generation = excluded.generation
  `);
}

describe("ResponseCache LRU, byte cap, epochs and abort-safe singleflight", () => {
  const epoch1: CacheEpoch = { filenode: "1001", revision: 1n };
  const epoch2: CacheEpoch = { filenode: "1001", revision: 2n };
  const truncatedEpoch1: CacheEpoch = { filenode: "2002", revision: 1n };

  it("evicts least-recently-used entries under entry count and byte limits", () => {
    const cache = new ResponseCache({ maxEntries: 3, maxBytes: 120 });
    const payload = (label: string) => new TextEncoder().encode(JSON.stringify({ label }));

    cache.set(epoch1, "a", payload("aaaaaaaaaa"));
    cache.set(epoch1, "b", payload("bbbbbbbbbb"));
    cache.set(epoch1, "c", payload("cccccccccc"));
    expect(cache.size).toBe(3);

    // Touch "a" so "b" becomes least-recently used.
    expect(cache.get(epoch1, "a")).toBeDefined();
    cache.set(epoch1, "d", payload("dddddddddd"));
    expect(cache.get(epoch1, "b")).toBeUndefined();
    expect(cache.get(epoch1, "a")).toBeDefined();
    expect(cache.get(epoch1, "c")).toBeDefined();
    expect(cache.get(epoch1, "d")).toBeDefined();

    // High-cardinality 500-entry storm stays strictly under both entry and byte caps.
    for (let i = 0; i < 500; i++) {
      cache.set(epoch1, `k-${i}`, payload(`value-${i}-${"x".repeat(i % 20)}`));
      expect(cache.size).toBeLessThanOrEqual(3);
      expect(cache.bytes).toBeLessThanOrEqual(120);
    }

    // Oversized single entry is ignored without corrupting existing entries.
    const sizeBefore = cache.size;
    const bytesBefore = cache.bytes;
    cache.set(epoch1, "huge", new Uint8Array(500));
    expect(cache.get(epoch1, "huge")).toBeUndefined();
    expect(cache.size).toBe(sizeBefore);
    expect(cache.bytes).toBe(bytesBefore);
  });

  it("clears old revisions monotonically, ignores stale writes, and resets on filenode change", () => {
    const cache = new ResponseCache({ maxEntries: 16, maxBytes: 4096 });
    const bytes = (v: string) => new TextEncoder().encode(JSON.stringify({ v }));

    cache.set(epoch1, "k", bytes("rev1"));
    expect(cache.size).toBe(1);

    // Moving to revision 2 immediately drops revision 1 entries.
    expect(cache.get(epoch2, "k")).toBeUndefined();
    expect(cache.size).toBe(0);
    expect(cache.bytes).toBe(0);

    // A late concurrent writer from revision 1 cannot overwrite or pollute revision 2.
    cache.set(epoch2, "k", bytes("rev2"));
    cache.set(epoch1, "old", bytes("stale"));
    expect(cache.get(epoch1, "old")).toBeUndefined();
    expect(cache.size).toBe(1);
    expect(new TextDecoder().decode(cache.get(epoch2, "k")!)).toBe('{"v":"rev2"}');

    // A TRUNCATE (new filenode) resets the epoch even when revision restarts at 1.
    expect(cache.get(truncatedEpoch1, "k")).toBeUndefined();
    expect(cache.size).toBe(0);
    cache.set(truncatedEpoch1, "k", bytes("fresh"));
    expect(new TextDecoder().decode(cache.get(truncatedEpoch1, "k")!)).toBe('{"v":"fresh"}');

    // A retired filenode cannot overwrite entries or restore itself as the active epoch.
    cache.set(epoch1, "k", bytes("stale-retired-filenode"));
    expect(new TextDecoder().decode(cache.get(truncatedEpoch1, "k")!)).toBe('{"v":"fresh"}');
  });

  it("isolates in-flight computations across filenode resets and prevents retired flights from writing back", async () => {
    const cache = new ResponseCache({ maxEntries: 16, maxBytes: 1024 * 1024 });
    let releasePreReset!: () => void;
    let calls = 0;

    // Flight 1 starts on filenode 1001, revision 1 and stays held in flight.
    const preReset = cache.getOrLoad({
      epoch: epoch1,
      key: "same-key",
      deadline: performance.now() + 5_000,
      signal: new AbortController().signal,
      compute: async () => {
        calls++;
        await new Promise<void>((resolve) => {
          releasePreReset = resolve;
        });
        return { cacheable: true, body: { ok: true, value: "pre-reset" } };
      },
    });

    // Filenode resets to 2002 while keeping revision 1 and the exact same cache key.
    const postReset = await cache.getOrLoad({
      epoch: truncatedEpoch1,
      key: "same-key",
      deadline: performance.now() + 5_000,
      signal: new AbortController().signal,
      compute: async () => {
        calls++;
        return { cacheable: true, body: { ok: true, value: "post-reset" } };
      },
    });
    expect(calls).toBe(2);
    expect(await postReset.response.json()).toEqual({ ok: true, value: "post-reset" });

    // Completing the retired pre-reset flight must not overwrite or evict the post-reset cache entry.
    releasePreReset();
    expect(await (await preReset).response.json()).toEqual({ ok: true, value: "pre-reset" });

    // Next caller on the new filenode hits the post-reset cached entry without recomputing.
    const afterBoth = await cache.getOrLoad({
      epoch: truncatedEpoch1,
      key: "same-key",
      deadline: performance.now() + 5_000,
      signal: new AbortController().signal,
      compute: async () => {
        calls++;
        return { cacheable: true, body: { ok: true, value: "unexpected" } };
      },
    });
    expect(calls).toBe(2);
    expect(await afterBoth.response.json()).toEqual({ ok: true, value: "post-reset" });
  });

  it("coalesces concurrent misses, survives partial client aborts, and cancels when all leave", async () => {
    const cache = new ResponseCache({ maxEntries: 16, maxBytes: 1024 * 1024 });
    let calls = 0;
    let observedSignal!: AbortSignal;
    let finish!: () => void;

    const leaderAbort = new AbortController();
    const followerAbort = new AbortController();
    const survivor1 = new AbortController();
    const survivor2 = new AbortController();

    const deadline = performance.now() + 5_000;
    const ask = (signal: AbortSignal) =>
      cache.getOrLoad({
        epoch: epoch1,
        key: "hot",
        deadline,
        signal,
        compute: async (groupSignal) => {
          calls++;
          observedSignal = groupSignal;
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
          return { cacheable: true, body: { ok: true, n: calls } };
        },
      });

    const pLeader = ask(leaderAbort.signal);
    const pFollower = ask(followerAbort.signal);
    const pSurvivor1 = ask(survivor1.signal);
    const pSurvivor2 = ask(survivor2.signal);

    // Dropping the leader and one follower must NOT abort the shared computation.
    leaderAbort.abort();
    followerAbort.abort();
    await expect(pLeader).rejects.toBeInstanceOf(AbortedError);
    await expect(pFollower).rejects.toBeInstanceOf(AbortedError);
    expect(observedSignal.aborted).toBe(false);

    // Completing the shared compute delivers independent 200 OK responses to every survivor.
    finish();
    const [a1, a2] = await Promise.all([pSurvivor1, pSurvivor2]);
    expect(calls).toBe(1);
    expect(a1.response.status).toBe(200);
    expect(a2.response.status).toBe(200);
    expect(await a1.response.json()).toEqual({ ok: true, n: 1 });
    expect(await a2.response.json()).toEqual({ ok: true, n: 1 });

    // When ALL waiters abort, groupSignal cancels immediately and does not poison the next call.
    let secondSignal!: AbortSignal;
    const only = new AbortController();
    const cancelled = cache.getOrLoad({
      epoch: epoch1,
      key: "cancel-all",
      deadline: performance.now() + 5_000,
      signal: only.signal,
      compute: async (groupSignal) => {
        secondSignal = groupSignal;
        await new Promise<void>((_, reject) => {
          groupSignal.addEventListener("abort", () => reject(new AbortedError()), { once: true });
        });
        return { cacheable: true, body: { ok: true } };
      },
    });
    only.abort();
    await expect(cancelled).rejects.toBeInstanceOf(AbortedError);
    expect(secondSignal.aborted).toBe(true);

    // Next caller starts a fresh unpoisoned flight.
    const fresh = await cache.getOrLoad({
      epoch: epoch1,
      key: "cancel-all",
      deadline: performance.now() + 5_000,
      signal: new AbortController().signal,
      compute: async () => ({ cacheable: true, body: { ok: true, recovered: true } }),
    });
    expect(await fresh.response.json()).toEqual({ ok: true, recovered: true });
  });

  it("never caches errors or uncacheable refusals and lets longer-deadline followers retry", async () => {
    const cache = new ResponseCache({ maxEntries: 16, maxBytes: 1024 * 1024 });
    let attempts = 0;

    // Thrown error is never cached and does not poison a subsequent retry.
    await expect(
      cache.getOrLoad({
        epoch: epoch1,
        key: "err",
        deadline: performance.now() + 5_000,
        signal: new AbortController().signal,
        compute: async () => {
          attempts++;
          throw new Error("boom");
        },
      }),
    ).rejects.toThrow("boom");
    expect(attempts).toBe(1);
    expect(cache.size).toBe(0);
    const recovered = await cache.getOrLoad({
      epoch: epoch1,
      key: "err",
      deadline: performance.now() + 5_000,
      signal: new AbortController().signal,
      compute: async () => {
        attempts++;
        return { cacheable: true, body: { ok: true, attempts } };
      },
    });
    expect(attempts).toBe(2);
    expect(await recovered.response.json()).toEqual({ ok: true, attempts: 2 });
    expect(cache.size).toBe(1);

    // Uncacheable response is never cached and builds a fresh Response per waiter.
    let uncacheableRuns = 0;
    const uncacheableReplies = await Promise.all(
      [1, 2].map(() =>
        cache.getOrLoad({
          epoch: epoch1,
          key: "not-found",
          deadline: performance.now() + 5_000,
          signal: new AbortController().signal,
          compute: async () => {
            uncacheableRuns++;
            await Promise.resolve();
            return {
              cacheable: false,
              build: () => ({
                response: Response.json({ ok: false, refusal: "not-found" }, { status: 404 }),
                late: false,
              }),
            };
          },
        }),
      ),
    );
    expect(uncacheableRuns).toBe(1);
    expect(cache.size).toBe(1);
    for (const reply of uncacheableReplies) {
      expect(reply.response.status).toBe(404);
      expect(await reply.response.json()).toEqual({ ok: false, refusal: "not-found" });
    }

    // Leader with short deadline times out; follower with longer deadline retries and succeeds.
    let staggeredRuns = 0;
    const now = performance.now();
    const shortLeader = cache.getOrLoad({
      epoch: epoch1,
      key: "staggered",
      deadline: now + 30,
      signal: new AbortController().signal,
      compute: async (_sig, d) => {
        staggeredRuns++;
        if (d < now + 100) {
          await new Promise((r) => setTimeout(r, 40));
          throw new DeadlineExceeded();
        }
        return { cacheable: true, body: { ok: true, run: staggeredRuns } };
      },
    });
    const longFollower = cache.getOrLoad({
      epoch: epoch1,
      key: "staggered",
      deadline: now + 2_000,
      signal: new AbortController().signal,
      compute: async () => {
        staggeredRuns++;
        return { cacheable: true, body: { ok: true, run: staggeredRuns } };
      },
    });
    await expect(shortLeader).rejects.toBeInstanceOf(DeadlineExceeded);
    const survivor = await longFollower;
    expect(survivor.response.status).toBe(200);
    expect(await survivor.response.json()).toEqual({ ok: true, run: 2 });
  });
});

describe("revision-keyed endpoint response caching", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await openTestDatabase();
  });

  beforeEach(async () => {
    await resetShops(database);
    await resetScryfall(database);
    await database.rows(sql`TRUNCATE search_publication`);
    await loadSets(database, [JSON.stringify(FIXTURE_SET_M11)]);
    await loadPrintings(database, [
      syntheticPrinting(1, { collector_number: "1", released_at: "2020-01-01" }),
      syntheticPrinting(2, { collector_number: "2", released_at: "2021-01-01" }),
    ]);
    await loadShops(database.db, [...testShops, TIMED_SHOP]);
    await loadStock(database, [
      { shop: TIMED_SHOP.slug, scryfallId: PRINTING_1, shopPrice: "2.00", quantity: 3 },
      { shop: "test-downtown", scryfallId: PRINTING_1, shopPrice: "2.50", quantity: 1 },
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await database.close();
  });

  it("bypasses caching when search_publication is empty or unpublished", async () => {
    const readSpy = vi.spyOn(cardPage, "readCardPage");
    const req = () => new Request(`http://127.0.0.1/api/cards/${BOLT_ORACLE_ID}`);
    await answerCard(database.db, req(), { cardKey: BOLT_ORACLE_ID });
    await answerCard(database.db, req(), { cardKey: BOLT_ORACLE_ID });
    expect(readSpy).toHaveBeenCalledTimes(2);

    // Unpublished row (generation IS NULL) also bypasses caching.
    await database.db.transaction((tx) => recordSearchChange(tx, "full"));
    await answerCard(database.db, req(), { cardKey: BOLT_ORACLE_ID });
    await answerCard(database.db, req(), { cardKey: BOLT_ORACLE_ID });
    expect(readSpy).toHaveBeenCalledTimes(4);
  });

  it("caches /api/cards, /api/printings, /api/search, /api/shops and invalidates immediately on revision bump", async () => {
    await publishRevision(database, 1);
    const moment = new Date("2026-11-04T14:00:00Z");

    const cardSpy = vi.spyOn(cardPage, "readCardPage");
    const searchSpy = vi.spyOn(searchEngine, "searchWithTimeLimit");

    const cardReq = () =>
      new Request(`http://127.0.0.1/api/cards/${BOLT_ORACLE_ID}?pageSize=48&printingListings=none`);
    const searchReq = () => new Request("http://127.0.0.1/api/search?q=Lightning+Bolt");
    const shopsReq = () => new Request("http://127.0.0.1/api/shops");

    // Cold hits populate caches.
    const c1 = await answerCard(database.db, cardReq(), { cardKey: BOLT_ORACLE_ID });
    const s1 = await answerSearch(database.db, searchReq());
    const sh1 = await answerShops(database.db, shopsReq(), moment);
    expect(c1.response.headers.get("Cache-Control")).toBe("no-store");
    expect(s1.response.headers.get("Cache-Control")).toBe("no-store");
    expect(sh1.response.headers.get("Cache-Control")).toBe("no-store");
    expect(cardSpy).toHaveBeenCalledTimes(1);
    expect(searchSpy).toHaveBeenCalledTimes(1);

    // Warm hits reuse cached pre-encoded JSON with 0 additional card/search compute calls.
    const c2 = await answerCard(database.db, cardReq(), { cardKey: BOLT_ORACLE_ID });
    const s2 = await answerSearch(database.db, searchReq());
    const sh2 = await answerShops(database.db, shopsReq(), moment);
    expect(cardSpy).toHaveBeenCalledTimes(1);
    expect(searchSpy).toHaveBeenCalledTimes(1);
    expect(await c2.response.json()).toEqual(await c1.response.json());
    expect(await s2.response.json()).toEqual(await s1.response.json());
    expect(await sh2.response.json()).toEqual(await sh1.response.json());

    // Mutate stock + shop and bump search_publication.revision -> immediate invalidation!
    await loadStock(database, [
      { shop: TIMED_SHOP.slug, scryfallId: PRINTING_1, shopPrice: "9.99", quantity: 5 },
      { shop: "test-downtown", scryfallId: PRINTING_1, shopPrice: "2.50", quantity: 1 },
    ]);
    await database.db.transaction((tx) => recordSearchChange(tx, "stock"));

    const c3 = await answerCard(database.db, cardReq(), { cardKey: BOLT_ORACLE_ID });
    const s3 = await answerSearch(database.db, searchReq());
    expect(cardSpy).toHaveBeenCalledTimes(2);
    expect(searchSpy).toHaveBeenCalledTimes(2);

    const cardBody = inContract(
      "GET /api/cards/{cardKey}",
      200,
      (await c3.response.json()) as CardResponse,
    ) as CardFound;
    expect(cardBody.shops.find((s) => s.slug === TIMED_SHOP.slug)?.lines[0]?.shopPrice).toBe(
      "9.99",
    );
    const searchBody = inContract(
      "GET /api/search",
      200,
      (await s3.response.json()) as SearchResponse,
    );
    if (!searchBody.ok) throw new Error(searchBody.refusal);
    expect(
      searchBody.cards[0]?.shops.find((s) => s.slug === TIMED_SHOP.slug)?.lowestShopPrice,
    ).toBe("9.99");
  });

  it("invalidates /api/cards immediately after rulings, set-symbol, and redated price imports without a revision bump", async () => {
    await publishRevision(database, 1);

    const openCard = async () => {
      const { response } = await answerCard(
        database.db,
        new Request(`http://127.0.0.1/api/printings/${PRINTING_1}`),
        { printingId: PRINTING_1 },
      );
      return inContract(
        "GET /api/printings/{printingId}",
        response.status,
        (await response.json()) as CardResponse,
      ) as CardFound;
    };

    const initial = await openCard();
    expect(initial.rulings).toEqual([]);
    expect(initial.printing.setSymbol).toBeNull();

    // 1. Rulings import (refresh: null) invalidates immediately.
    const rulings = fakeRulingsHost(database.db);
    expect(
      await rulings.load(1, [
        rulingLine(BOLT_ORACLE_ID, "Fresh ruling.", { published_at: "2026-01-01" }),
      ]),
    ).toMatchObject({ status: "succeeded" });
    expect((await openCard()).rulings).toEqual([
      { publishedAt: "2026-01-01", source: "wotc", text: "Fresh ruling." },
    ]);

    // 2. Set symbols import (refresh: null) invalidates immediately.
    const symbols = fakeSymbolHost(database.db, (name) => symbolReply(svg(name)));
    expect(await symbols.load()).toMatchObject({ status: "succeeded", counts: { added: 1 } });
    const firstSymbol = (await openCard()).printing.setSymbol;
    expect(firstSymbol).toMatch(/^\/api\/set-symbols\/m11\.svg\?v=[0-9a-f]{8}$/);

    // 3. Price import with initial price (bumps revision), then re-dated same price (refresh: null).
    const mtgId = "11111111-1111-4111-8111-111111111111";
    const runPrices = async (date: string, price: string) => {
      const fake = fakeMtgjson({
        date,
        prices: [priceLines[0]!, priceRow({ uuid: mtgId, finish: "normal", price, date })],
        cardIdentifiers: [
          cardIdentifierLines[0]!,
          identifierRow({ uuid: mtgId, scryfallId: PRINTING_1 }),
        ],
        tokenIdentifiers: [tokenIdentifierLines[0]!],
      });
      return importPrices({
        db: database.db,
        client: createHttpClient({ fetch: fake.fetch, sleep: async () => {} }),
      });
    };
    expect(await runPrices("2026-10-01", "1.50")).toMatchObject({ status: "succeeded" });
    expect((await openCard()).printing.marketPrices.nonfoil).toEqual({
      price: "1.50",
      priceDate: "2026-10-01",
    });

    // Redate same price (added=0, changed=0, redated=1 -> refresh: null) still invalidates!
    expect(await runPrices("2026-10-02", "1.50")).toMatchObject({
      status: "succeeded",
      counts: { added: 0, changed: 0, redated: 1 },
    });
    expect((await openCard()).printing.marketPrices.nonfoil).toEqual({
      price: "1.50",
      priceDate: "2026-10-02",
    });
  });

  it("invalidates /api/shops and /api/cards immediately on direct shop, schedule, arrival and card_set edits", async () => {
    await publishRevision(database, 1);
    vi.useFakeTimers({ toFake: ["Date"] });
    const moment = new Date("2026-11-04T14:00:00Z");
    vi.setSystemTime(moment);

    const listShops = async () => {
      const { response } = await answerShops(
        database.db,
        new Request("http://127.0.0.1/api/shops"),
        moment,
      );
      return inContract("GET /api/shops", 200, (await response.json()) as ShopsResponse);
    };
    const openCard = async () => {
      const { response } = await answerCard(
        database.db,
        new Request(`http://127.0.0.1/api/cards/${BOLT_ORACLE_ID}`),
        { cardKey: BOLT_ORACLE_ID },
      );
      return inContract(
        "GET /api/cards/{cardKey}",
        response.status,
        (await response.json()) as CardResponse,
      ) as CardFound;
    };

    const symbols = fakeSymbolHost(database.db, (name) => symbolReply(svg(name)));
    expect(await symbols.load()).toMatchObject({ status: "succeeded" });

    // Prime both /api/shops and /api/cards caches.
    const shopsBefore = await listShops();
    expect(shopsBefore.ok && shopsBefore.shops.some((s) => s.phone === "555-marker")).toBe(false);
    const cardBefore = await openCard();
    expect(cardBefore.shops.find((s) => s.slug === TIMED_SHOP.slug)?.openNow).toBe("open");
    expect(cardBefore.coverage.status).toBe("partial");
    expect(cardBefore.printing.setSymbol).toMatch(/^\/api\/set-symbols\/m11\.svg\?v=/);

    // 1. Direct SQL edit to shop phone & hours (no revision bump) invalidates BOTH /api/shops and /api/cards.
    await database.rows(
      sql`UPDATE shop SET phone = '555-marker', hours = NULL WHERE slug = ${TIMED_SHOP.slug}`,
    );
    const shopsAfter = await listShops();
    expect(shopsAfter.ok && shopsAfter.shops.find((s) => s.slug === TIMED_SHOP.slug)?.phone).toBe(
      "555-marker",
    );
    const cardAfterShop = await openCard();
    expect(cardAfterShop.shops.find((s) => s.slug === TIMED_SHOP.slug)?.openNow).toBe("unknown");

    // 2. Direct stock_arrival insert (no revision bump) invalidates /api/cards coverage immediately.
    await database.rows(sql`
      INSERT INTO stock_arrival (shop_id, source, arrived_at, lines_digest)
      SELECT id, 'manual-test', now(), repeat('0', 64) FROM shop
      WHERE id NOT IN (SELECT shop_id FROM stock_arrival)
    `);
    const cardAfterArrival = await openCard();
    expect(cardAfterArrival.coverage.status).toBe("all-reported");

    // 3. Direct shop_weekly_event insert (no revision bump) invalidates /api/shops immediately.
    await database.rows(sql`
      INSERT INTO shop_weekly_event (shop_id, day_of_week, starts_at, format, name)
      SELECT id, 3, '19:00', 'modern', 'Wednesday Modern' FROM shop WHERE slug = ${TIMED_SHOP.slug}
    `);
    const shopsAfterEvent = await listShops();
    expect(
      shopsAfterEvent.ok &&
        shopsAfterEvent.shops
          .find((s) => s.slug === TIMED_SHOP.slug)
          ?.weeklyEvents.some((e) => e.name === "Wednesday Modern"),
    ).toBe(true);

    // 4. Direct card_set edit + pgstat flush (no revision bump) invalidates /api/cards setSymbol immediately.
    await database.rows(
      sql`UPDATE card_set SET data = jsonb_set(data, '{icon_svg_uri}', '"https://svgs.scryfall.io/sets/missing.svg"') WHERE code = 'm11'`,
    );
    await database.rows(sql`SELECT pg_stat_force_next_flush()`);
    const cardAfterSet = await openCard();
    expect(cardAfterSet.printing.setSymbol).toBeNull();

    // 5. Direct card_printing_image edit + pgstat flush (no revision bump) invalidates /api/cards immediately.
    await database.rows(
      sql`UPDATE card_printing_image SET set_name = 'Updated Side Table Set' WHERE scryfall_id = ${PRINTING_1}::uuid`,
    );
    await database.rows(sql`SELECT pg_stat_force_next_flush()`);
    const cardAfterImageSideTable = await openCard();
    expect(
      cardAfterImageSideTable.printings.find((p) => p.scryfallId === PRINTING_1)?.setName,
    ).toBe("Updated Side Table Set");

    // 6. Verify readCardFreshness includes the database stats-reset timestamp cleanly.
    const [dbReset] = await database.rows<{ reset_time: string }>(sql`
      SELECT coalesce(
        pg_stat_get_db_stat_reset_time(
          (SELECT oid FROM pg_database WHERE datname = current_database())
        )::text,
        ''
      ) AS reset_time
    `);
    const freshness = await readCardFreshness(database.db, performance.now() + 5_000);
    expect(freshness).not.toBeNull();
    expect(freshness!.cardAux.endsWith(`:${dbReset!.reset_time}`)).toBe(true);
  });

  it("flips openNow cleanly across minute boundaries on /api/cards and /api/shops", async () => {
    await publishRevision(database, 1);
    vi.useFakeTimers({ toFake: ["Date"] });
    const cardSpy = vi.spyOn(cardPage, "readCardPage");

    // 17:59:10 UTC -> open; 17:59:55 UTC -> same minute bucket -> cache hit, still open.
    vi.setSystemTime(new Date("2026-11-04T17:59:10Z"));
    const cOpen1 = (await (
      await answerCard(database.db, new Request(`http://127.0.0.1/api/cards/${BOLT_ORACLE_ID}`), {
        cardKey: BOLT_ORACLE_ID,
      })
    ).response.json()) as CardFound;
    expect(cOpen1.shops.find((s) => s.slug === TIMED_SHOP.slug)?.openNow).toBe("open");

    vi.setSystemTime(new Date("2026-11-04T17:59:55Z"));
    const cOpen2 = (await (
      await answerCard(database.db, new Request(`http://127.0.0.1/api/cards/${BOLT_ORACLE_ID}`), {
        cardKey: BOLT_ORACLE_ID,
      })
    ).response.json()) as CardFound;
    expect(cOpen2.shops.find((s) => s.slug === TIMED_SHOP.slug)?.openNow).toBe("open");
    expect(cardSpy).toHaveBeenCalledTimes(1);

    // 18:00:00 UTC -> closing minute boundary -> cache miss -> closed!
    vi.setSystemTime(new Date("2026-11-04T18:00:00Z"));
    const cClosed = (await (
      await answerCard(database.db, new Request(`http://127.0.0.1/api/cards/${BOLT_ORACLE_ID}`), {
        cardKey: BOLT_ORACLE_ID,
      })
    ).response.json()) as CardFound;
    expect(cClosed.shops.find((s) => s.slug === TIMED_SHOP.slug)?.openNow).toBe("closed");
    expect(cardSpy).toHaveBeenCalledTimes(2);

    // Same exact minute boundary on /api/shops.
    const shOpen = (await (
      await answerShops(
        database.db,
        new Request("http://127.0.0.1/api/shops"),
        new Date("2026-11-04T17:59:59Z"),
      )
    ).response.json()) as Extract<ShopsResponse, { ok: true }>;
    expect(shOpen.shops.find((s) => s.slug === TIMED_SHOP.slug)?.openNow).toBe("open");

    const shClosed = (await (
      await answerShops(
        database.db,
        new Request("http://127.0.0.1/api/shops"),
        new Date("2026-11-04T18:00:00Z"),
      )
    ).response.json()) as Extract<ShopsResponse, { ok: true }>;
    expect(shClosed.shops.find((s) => s.slug === TIMED_SHOP.slug)?.openNow).toBe("closed");
  });

  it("coalesces 50 concurrent cold card requests into 1 DB read with 50/50 200 OK (0 503s)", async () => {
    await publishRevision(database, 1);
    const cardSpy = vi.spyOn(cardPage, "readCardPage");
    const answers = await Promise.all(
      Array.from({ length: 50 }, () =>
        answerCard(
          database.db,
          new Request(
            `http://127.0.0.1/api/cards/${BOLT_ORACLE_ID}?pageSize=48&printingListings=none`,
          ),
          { cardKey: BOLT_ORACLE_ID },
        ),
      ),
    );
    expect(cardSpy).toHaveBeenCalledTimes(1);
    expect(answers.map((a) => a.response.status)).toEqual(Array(50).fill(200));
    for (const { response } of answers) {
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      const body = (await response.json()) as CardFound;
      expect(body.ok).toBe(true);
      expect(body.card.cardKey).toBe(BOLT_ORACLE_ID);
    }

    // Same for 50 concurrent cold search requests.
    const searchSpy = vi.spyOn(searchEngine, "searchWithTimeLimit");
    const searchAnswers = await Promise.all(
      Array.from({ length: 50 }, () =>
        answerSearch(database.db, new Request("http://127.0.0.1/api/search?q=Lightning+Bolt")),
      ),
    );
    expect(searchSpy).toHaveBeenCalledTimes(1);
    expect(searchAnswers.map((a) => a.response.status)).toEqual(Array(50).fill(200));
  });

  it("never caches offer price checks or error/refusal responses", async () => {
    await publishRevision(database, 1);
    const cardSpy = vi.spyOn(cardPage, "readCardPage");
    const cache = responseCacheFor(database.db, "cards");

    // 404 not-found is never cached.
    const missingId = syntheticId(999);
    for (let i = 0; i < 2; i++) {
      const { response } = await answerCard(
        database.db,
        new Request(`http://127.0.0.1/api/cards/${missingId}`),
        { cardKey: missingId },
      );
      expect(response.status).toBe(404);
    }
    expect(cardSpy).toHaveBeenCalledTimes(2);
    expect(cache.size).toBe(0);

    // Offer price checks (?printing=...&shop=...&q=...&price=...) bypass the cache.
    const offerUrl = `http://127.0.0.1/api/cards/${BOLT_ORACLE_ID}?printing=${PRINTING_1}&shop=${TIMED_SHOP.slug}&q=Lightning+Bolt&price=2.00`;
    for (let i = 0; i < 2; i++) {
      const { response } = await answerCard(database.db, new Request(offerUrl), {
        cardKey: BOLT_ORACLE_ID,
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as CardFound;
      expect(body.offer?.status).toBe("unchanged");
    }
    expect(cardSpy).toHaveBeenCalledTimes(4);
    expect(cache.size).toBe(0);
  });
});
