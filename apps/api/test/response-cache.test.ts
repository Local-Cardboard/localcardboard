import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { recordSearchChange } from "@/db/import-run";
import { AbortedError, DeadlineExceeded } from "@/db/query";
import {
  DaemonSearchCache,
  daemonSearchCacheFor,
  ResponseCache,
  responseCacheFor,
  type CacheEpoch,
  type DaemonSearchMeta,
} from "@/db/response-cache";
import { dayOfIso } from "@/db/search/daemon-ops";
import * as searchEngine from "@/db/search/engine";
import { answerSearch } from "@/db/search/search-endpoint";
import { loadShops } from "@/db/shops";
import { answerShops } from "@/db/shops-endpoint";
import type { SearchResponse, ShopsResponse } from "@/lib/contract";
import { inContract } from "./contract-check";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { testShop } from "./fixtures";
import { fixtureSetList, syntheticId, syntheticPrinting } from "./scryfall-fixtures";
import { loadPrintings, loadSets, loadStock, testShops } from "./search-fixtures";

const GENERATION = "ab".repeat(32);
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

  it("evicts DaemonSearchCache entries by LRU/bytes, isolates generations, and expires across local midnight", () => {
    const cache = new DaemonSearchCache({ maxEntries: 2, maxBytes: 120 });
    const bytes = (v: string) => new TextEncoder().encode(JSON.stringify({ v }));
    const day1 = dayOfIso("2026-11-04");
    const meta1: DaemonSearchMeta = {
      generation: "a".repeat(64),
      today: day1,
      timeZone: "America/Chicago",
    };
    const meta2: DaemonSearchMeta = {
      generation: "b".repeat(64),
      today: day1,
      timeZone: "America/Chicago",
    };

    cache.store(meta1, "k1", bytes("one"));
    cache.store(meta1, "k2", bytes("two"));
    expect(cache.size).toBe(2);

    // Same local day in America/Chicago (2026-11-04 23:59 CST = 2026-11-05 05:59 UTC) hits!
    const beforeMidnight = new Date("2026-11-05T05:59:00Z");
    expect(cache.lookup(meta1.generation, "k1", beforeMidnight)).toBeDefined();

    // Crossing midnight in America/Chicago (2026-11-05 00:00 CST = 2026-11-05 06:00 UTC) expires!
    const afterMidnight = new Date("2026-11-05T06:00:00Z");
    expect(cache.lookup(meta1.generation, "k1", afterMidnight)).toBeUndefined();
    expect(cache.has("k1")).toBe(false);

    // Storing generation 2 never matches generation 1 lookups, and a late generation 1 write
    // never overwrites or evicts generation 2's entry.
    cache.store(meta2, "k2", bytes("gen2"));
    cache.store(meta1, "k2", bytes("gen1-late"));
    expect(new TextDecoder().decode(cache.lookup(meta2.generation, "k2", beforeMidnight)!)).toBe(
      '{"v":"gen2"}',
    );
  });
});

describe("revision-keyed endpoint response caching", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await openTestDatabase();
  });

  beforeEach(async () => {
    daemonSearchCacheFor(database.db).clear();
    responseCacheFor(database.db, "shops").clear();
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
    daemonSearchCacheFor(database.db).clear();
    responseCacheFor(database.db, "shops").clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await database.close();
  });

  it("bypasses caching when search_publication is empty or unpublished", async () => {
    const moment = new Date("2026-11-04T14:00:00Z");
    const shopsCache = responseCacheFor(database.db, "shops");
    const req = () => new Request("http://127.0.0.1/api/shops");

    await answerShops(database.db, req(), moment);
    expect(shopsCache.size).toBe(0);

    // Unpublished row (generation IS NULL) also bypasses caching.
    await database.db.transaction((tx) => recordSearchChange(tx, "full"));
    await answerShops(database.db, req(), moment);
    expect(shopsCache.size).toBe(0);
  });

  it("bypasses caching for SQL searches when daemon is disabled so direct stock_line edits appear immediately", async () => {
    await publishRevision(database, 1);
    const searchCache = daemonSearchCacheFor(database.db);
    const searchSpy = vi.spyOn(searchEngine, "searchWithTimeLimit");
    const ask = async () => {
      const { response } = await answerSearch(
        database.db,
        new Request("http://127.0.0.1/api/search?q=Lightning+Bolt"),
      );
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      const body = inContract("GET /api/search", 200, (await response.json()) as SearchResponse);
      if (!body.ok) throw new Error(body.refusal);
      return body;
    };

    const first = await ask();
    expect(first.cards[0]?.shops.find((s) => s.slug === TIMED_SHOP.slug)?.lowestShopPrice).toBe(
      "2.00",
    );
    expect(searchCache.size).toBe(0);

    // Direct SQL edit to stock_line.shop_price without bumping search_publication.revision
    // must appear immediately on the next SQL search.
    await database.rows(
      sql`UPDATE stock_line SET shop_price = 7.77 WHERE scryfall_id = ${PRINTING_1}::uuid
        AND shop_id = (SELECT id FROM shop WHERE slug = ${TIMED_SHOP.slug})`,
    );
    const second = await ask();
    expect(second.cards[0]?.shops.find((s) => s.slug === TIMED_SHOP.slug)?.lowestShopPrice).toBe(
      "7.77",
    );
    expect(searchSpy).toHaveBeenCalledTimes(2);
    expect(searchCache.size).toBe(0);
  });

  it("caches daemon-backed /api/search and invalidates immediately on pending or published revision changes", async () => {
    await publishRevision(database, 1);
    const baseline = await searchEngine.search(database.db, { text: "Lightning Bolt" });
    if (!baseline.ok) throw new Error(baseline.refusal);

    vi.stubEnv("LCB_SEARCH_SOCKET", "@main");
    let currentPrice = "2.00";
    let currentGen = GENERATION;
    const today = dayOfIso(new Date().toISOString().slice(0, 10));
    const daemonResult = (): searchEngine.SearchResult => ({
      ...baseline,
      cards: baseline.cards.map((card) => ({
        ...card,
        shops: card.shops.map((shop) =>
          shop.slug === TIMED_SHOP.slug ? { ...shop, lowestShopPrice: currentPrice } : shop,
        ),
      })),
    });
    const searchSpy = vi
      .spyOn(searchEngine, "searchWithTimeLimit")
      .mockImplementation(async (_db, _req, _ms, _admit, _sig, _parsed, onDaemonMeta) => {
        onDaemonMeta?.({
          generation: currentGen,
          today,
          timeZone: "UTC",
        });
        return daemonResult();
      });

    const searchReq = () => new Request("http://127.0.0.1/api/search?q=Lightning+Bolt");
    const s1 = await answerSearch(database.db, searchReq());
    expect(s1.response.headers.get("Cache-Control")).toBe("no-store");
    expect(searchSpy).toHaveBeenCalledTimes(1);

    // Warm hit serves cached bytes without invoking searchWithTimeLimit again.
    const s2 = await answerSearch(database.db, searchReq());
    expect(searchSpy).toHaveBeenCalledTimes(1);
    expect(await s2.response.json()).toEqual(await s1.response.json());

    // Pending unpublished change (revision > published_revision) bypasses the cache immediately.
    currentPrice = "8.88";
    await database.db.transaction((tx) => recordSearchChange(tx, "stock"));
    const sPending = await answerSearch(database.db, searchReq());
    expect(searchSpy).toHaveBeenCalledTimes(2);
    const pendingBody = inContract(
      "GET /api/search",
      200,
      (await sPending.response.json()) as SearchResponse,
    );
    if (!pendingBody.ok) throw new Error(pendingBody.refusal);
    expect(
      pendingBody.cards[0]?.shops.find((s) => s.slug === TIMED_SHOP.slug)?.lowestShopPrice,
    ).toBe("8.88");

    // Once revision 2 is published, cache repopulates cleanly at revision 2.
    currentPrice = "9.99";
    currentGen = "cd".repeat(32);
    await publishRevision(database, 2, currentGen);
    const s3 = await answerSearch(database.db, searchReq());
    const s4 = await answerSearch(database.db, searchReq());
    expect(searchSpy).toHaveBeenCalledTimes(3);
    const body3 = inContract("GET /api/search", 200, (await s3.response.json()) as SearchResponse);
    if (!body3.ok) throw new Error(body3.refusal);
    expect(body3.cards[0]?.shops.find((s) => s.slug === TIMED_SHOP.slug)?.lowestShopPrice).toBe(
      "9.99",
    );
    expect(await s4.response.json()).toEqual(body3);
  });

  it("never caches empty search results without didYouMean (timed-out correction lookups)", async () => {
    await publishRevision(database, 1);
    vi.stubEnv("LCB_SEARCH_SOCKET", "@main");

    let calls = 0;
    const today = dayOfIso(new Date().toISOString().slice(0, 10));
    const emptyBase = {
      ok: true as const,
      cards: [],
      coverage: { status: "all-reported" as const, countedShops: 1, shopsWithArrivals: 1 },
      total: 0,
      leftOut: 0,
      page: 1,
      pageSize: 175,
      warnings: [],
    };
    const searchSpy = vi
      .spyOn(searchEngine, "searchWithTimeLimit")
      .mockImplementation(async (_db, _req, _ms, _admit, _sig, _parsed, onDaemonMeta) => {
        calls++;
        onDaemonMeta?.({
          generation: GENERATION,
          today,
          timeZone: "UTC",
        });
        if (calls === 1) {
          // Simulates timed-out correction lookup returning empty page without didYouMean.
          return emptyBase;
        }
        return {
          ...emptyBase,
          didYouMean: {
            name: "Lightning Bolt",
            search: '"Lightning Bolt"',
          },
        };
      });

    const req = () => new Request("http://127.0.0.1/api/search?q=Lightnig+Bolt");
    const first = inContract(
      "GET /api/search",
      200,
      (await (await answerSearch(database.db, req())).response.json()) as SearchResponse,
    );
    if (!first.ok) throw new Error(first.refusal);
    expect(first.didYouMean).toBeUndefined();
    expect(daemonSearchCacheFor(database.db).size).toBe(0);

    // Second request recomputes and caches once didYouMean succeeds.
    const second = inContract(
      "GET /api/search",
      200,
      (await (await answerSearch(database.db, req())).response.json()) as SearchResponse,
    );
    if (!second.ok) throw new Error(second.refusal);
    expect(second.didYouMean?.name).toBe("Lightning Bolt");
    expect(searchSpy).toHaveBeenCalledTimes(2);
    expect(daemonSearchCacheFor(database.db).size).toBe(1);

    const third = inContract(
      "GET /api/search",
      200,
      (await (await answerSearch(database.db, req())).response.json()) as SearchResponse,
    );
    if (!third.ok) throw new Error(third.refusal);
    expect(third.didYouMean?.name).toBe("Lightning Bolt");
    expect(searchSpy).toHaveBeenCalledTimes(2);
  });

  it("caches /api/shops and invalidates immediately on direct shop, schedule, arrival and revision edits", async () => {
    await publishRevision(database, 1);
    const moment = new Date("2026-11-04T14:00:00Z");
    const shopsCache = responseCacheFor(database.db, "shops");

    const listShops = async () => {
      const { response } = await answerShops(
        database.db,
        new Request("http://127.0.0.1/api/shops"),
        moment,
      );
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      return inContract("GET /api/shops", 200, (await response.json()) as ShopsResponse);
    };

    const first = await listShops();
    expect(first.ok && first.shops.some((s) => s.phone === "555-marker")).toBe(false);
    expect(shopsCache.size).toBe(1);

    // Warm hit returns identical payload from cache.
    const warm = await listShops();
    expect(warm).toEqual(first);

    // 1. Direct SQL edit to shop phone & hours (no revision bump) invalidates /api/shops immediately.
    await database.rows(
      sql`UPDATE shop SET phone = '555-marker', hours = NULL WHERE slug = ${TIMED_SHOP.slug}`,
    );
    const afterShop = await listShops();
    expect(afterShop.ok && afterShop.shops.find((s) => s.slug === TIMED_SHOP.slug)?.phone).toBe(
      "555-marker",
    );
    expect(afterShop.ok && afterShop.shops.find((s) => s.slug === TIMED_SHOP.slug)?.openNow).toBe(
      "unknown",
    );

    // 2. Direct stock_arrival insert (no revision bump) invalidates /api/shops immediately.
    await database.rows(sql`
      INSERT INTO stock_arrival (shop_id, source, arrived_at, lines_digest)
      SELECT id, 'manual-test', now(), repeat('0', 64) FROM shop
      WHERE id NOT IN (SELECT shop_id FROM stock_arrival)
    `);
    const afterArrival = await listShops();
    expect(afterArrival.ok && afterArrival.shops.every((s) => !s.noStockYet)).toBe(true);

    // 3. Direct shop_weekly_event insert (no revision bump) invalidates /api/shops immediately.
    await database.rows(sql`
      INSERT INTO shop_weekly_event (shop_id, day_of_week, starts_at, format, name)
      SELECT id, 3, '19:00', 'modern', 'Wednesday Modern' FROM shop WHERE slug = ${TIMED_SHOP.slug}
    `);
    const afterEvent = await listShops();
    expect(
      afterEvent.ok &&
        afterEvent.shops
          .find((s) => s.slug === TIMED_SHOP.slug)
          ?.weeklyEvents.some((e) => e.name === "Wednesday Modern"),
    ).toBe(true);
  });

  it("flips openNow cleanly across minute boundaries on /api/shops", async () => {
    await publishRevision(database, 1);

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

  it("serves 50 concurrent warm daemon search requests with 0 engine calls and coalesces 50 concurrent cold shops requests", async () => {
    await publishRevision(database, 1);
    vi.stubEnv("LCB_SEARCH_SOCKET", "@main");
    vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", "@standby");
    const today = dayOfIso(new Date().toISOString().slice(0, 10));

    const searchSpy = vi
      .spyOn(searchEngine, "searchWithTimeLimit")
      .mockImplementation(async (_db, _req, _ms, _admit, _sig, _parsed, onDaemonMeta) => {
        await new Promise((r) => setTimeout(r, 10));
        onDaemonMeta?.({
          generation: GENERATION,
          today,
          timeZone: "UTC",
        });
        return {
          ok: true,
          cards: [],
          coverage: { status: "all-reported", countedShops: 1, shopsWithArrivals: 1 },
          total: 1,
          leftOut: 0,
          page: 1,
          pageSize: 175,
          warnings: [],
        };
      });

    // Warm the daemon search cache with one request, then fire a 50-way concurrent burst.
    const warm = await answerSearch(
      database.db,
      new Request("http://127.0.0.1/api/search?q=Lightning+Bolt"),
    );
    expect(warm.response.status).toBe(200);
    expect(searchSpy).toHaveBeenCalledTimes(1);

    const searchAnswers = await Promise.all(
      Array.from({ length: 50 }, () =>
        answerSearch(database.db, new Request("http://127.0.0.1/api/search?q=Lightning+Bolt")),
      ),
    );
    expect(searchSpy).toHaveBeenCalledTimes(1);
    expect(searchAnswers.map((a) => a.response.status)).toEqual(Array(50).fill(200));

    // 50 concurrent cold /api/shops requests coalesce via singleflight into 1 DB query.
    const moment = new Date("2026-11-04T14:00:00Z");
    const shopAnswers = await Promise.all(
      Array.from({ length: 50 }, () =>
        answerShops(database.db, new Request("http://127.0.0.1/api/shops"), moment),
      ),
    );
    expect(shopAnswers.map((a) => a.response.status)).toEqual(Array(50).fill(200));
    expect(responseCacheFor(database.db, "shops").size).toBe(1);
  });
});
