import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { recordSearchChange } from "@/db/import-run";
import * as queryModule from "@/db/query";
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
import { TABLES, withSilentDaemon } from "./search-daemon-fixture";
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

    try {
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
    } finally {
      releasePreReset?.();
      await preReset.catch(() => {});
    }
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
    expect(cache.size).toBe(1);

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

    let currentGen = GENERATION;
    let currentTotal = 10;
    const searchReq = () => new Request("http://127.0.0.1/api/search?q=Lightning+Bolt");

    await withSilentDaemon(
      () => ({ generation: currentGen, meta: { ...TABLES, generation: currentGen } }),
      async (received) => {
        const daemonSearches = () => received.filter((op) => op === "search").length;

        const s1 = await answerSearch(database.db, searchReq());
        expect(s1.response.headers.get("Cache-Control")).toBe("no-store");
        expect(daemonSearches()).toBe(1);
        const body1 = inContract(
          "GET /api/search",
          200,
          (await s1.response.json()) as SearchResponse,
        );
        expect(body1).toMatchObject({ ok: true, total: 10 });

        // Warm hit serves cached bytes without sending another search op to the daemon.
        const s2 = await answerSearch(database.db, searchReq());
        expect(daemonSearches()).toBe(1);
        expect(await s2.response.json()).toEqual(body1);

        // Pending unpublished change (revision > published_revision) falls back to live Postgres
        // immediately instead of serving cached generation 1 bytes.
        await database.rows(
          sql`UPDATE stock_line SET shop_price = 8.88 WHERE scryfall_id = ${PRINTING_1}::uuid
            AND shop_id = (SELECT id FROM shop WHERE slug = ${TIMED_SHOP.slug})`,
        );
        await database.db.transaction((tx) => recordSearchChange(tx, "stock"));
        const sPending = await answerSearch(database.db, searchReq());
        expect(daemonSearches()).toBe(1);
        const pendingBody = inContract(
          "GET /api/search",
          200,
          (await sPending.response.json()) as SearchResponse,
        );
        if (!pendingBody.ok) throw new Error(pendingBody.refusal);
        expect(
          pendingBody.cards[0]?.shops.find((s) => s.slug === TIMED_SHOP.slug)?.lowestShopPrice,
        ).toBe("8.88");

        // Once revision 2 is published, cache misses generation 1, queries generation 2 once,
        // and serves subsequent generation 2 hits from cache with zero daemon calls.
        currentGen = "cd".repeat(32);
        currentTotal = 20;
        await publishRevision(database, 2, currentGen);
        const s3 = await answerSearch(database.db, searchReq());
        const s4 = await answerSearch(database.db, searchReq());
        expect(daemonSearches()).toBe(2);
        const body3 = inContract(
          "GET /api/search",
          200,
          (await s3.response.json()) as SearchResponse,
        );
        expect(body3).toMatchObject({ ok: true, total: 20 });
        expect(await s4.response.json()).toEqual(body3);
      },
      {
        search: () => ({ areaShops: [], rows: [], images: [], total: currentTotal, leftOut: 0 }),
        stats: () => ({ generation: currentGen }),
      },
    );
  });

  it("reuses the verified generation on a stale-generation cache miss with a single publication read", async () => {
    await publishRevision(database, 1);

    let currentGen = GENERATION;
    let currentTotal = 11;
    let publicationReads = 0;
    let publicationDelayMs = 0;
    let holdActive: Promise<void> | undefined;

    const realReadsBefore = queryModule.readsBefore;
    vi.spyOn(queryModule, "readsBefore").mockImplementation((db, deadline, ...rest) => {
      const realRead = realReadsBefore(db, deadline, ...rest);
      return async (fn, options) => {
        publicationReads++;
        if (publicationDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, publicationDelayMs));
        }
        return realRead(fn, options);
      };
    });

    const metaReply = () => ({
      generation: currentGen,
      meta: { ...TABLES, generation: currentGen },
    });
    const statsReply = () => ({ generation: currentGen });
    const searchReply = async () => {
      if (holdActive) await holdActive;
      return { areaShops: [], rows: [], images: [], total: currentTotal, leftOut: 0 };
    };

    await withSilentDaemon(
      metaReply,
      async (standbyReceived) => {
        const standbySocket = process.env.LCB_SEARCH_SOCKET!;
        await withSilentDaemon(
          metaReply,
          async (primaryReceived) => {
            vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", standbySocket);
            const primarySearches = () => primaryReceived.filter((op) => op === "search").length;
            const totalDaemonSearches = () =>
              primarySearches() + standbyReceived.filter((op) => op === "search").length;
            const ask = (q: string, limitMs = 5_000) =>
              answerSearch(
                database.db,
                new Request(`http://127.0.0.1/api/search?q=${encodeURIComponent(q)}`),
                limitMs,
              );

            // 1. Warm the cache for "Lightning Bolt" under generation 1.
            const first = await ask("Lightning Bolt");
            expect(await first.response.json()).toMatchObject({ ok: true, total: 11 });
            expect(publicationReads).toBe(1);
            expect(totalDaemonSearches()).toBe(1);

            // 2. Warm hit reads publication once and skips the daemon completely.
            const warm = await ask("Lightning Bolt");
            expect(await warm.response.json()).toMatchObject({ ok: true, total: 11 });
            expect(publicationReads).toBe(2);
            expect(totalDaemonSearches()).toBe(1);

            // 3. Advance publication + daemon to generation 2 while the cache still holds
            // generation 1. Fill all 24 daemon slots briefly so the incoming request queues in
            // waitForSearch, then gets admitted with a tight remaining budget where 1 slow
            // publication read (500 ms) + healthy daemon succeeds (< 1,000 ms) while a duplicate
            // publication read (120 + 500 + 500 = 1,120 ms) would time out as too-slow.
            currentGen = "cd".repeat(32);
            currentTotal = 22;
            await publishRevision(database, 2, currentGen);

            let releaseActive!: () => void;
            holdActive = new Promise<void>((resolve) => {
              releaseActive = resolve;
            });
            const blockers = Array.from({ length: 24 }, (_, i) => ask(`blocker-${i}`));
            let queued: ReturnType<typeof ask> | undefined;
            try {
              // Wait until all 24 blockers have read publication and reached the primary daemon.
              const readyDeadline = performance.now() + 2_000;
              while (primarySearches() < 25) {
                if (performance.now() >= readyDeadline) {
                  throw new Error(
                    `expected 25 primary daemon searches before queuing, saw ${primarySearches()}`,
                  );
                }
                await new Promise((resolve) => setTimeout(resolve, 5));
              }

              const readsBeforeQueued = publicationReads;
              publicationDelayMs = 500;
              queued = ask("Lightning Bolt", 1_000);
              await new Promise((resolve) => setTimeout(resolve, 120));
              holdActive = undefined;
              releaseActive();

              const [staleMiss, blockerAnswers] = await Promise.all([
                queued,
                Promise.all(blockers),
              ]);
              expect(blockerAnswers.every((a) => a.response.status === 200)).toBe(true);
              expect(staleMiss.response.status).toBe(200);
              expect(await staleMiss.response.json()).toMatchObject({ ok: true, total: 22 });
              // Exactly ONE publication read for the queued G1 -> G2 stale cache miss (not two!).
              expect(publicationReads - readsBeforeQueued).toBe(1);
            } finally {
              publicationDelayMs = 0;
              holdActive = undefined;
              releaseActive();
              await Promise.allSettled(queued ? [queued, ...blockers] : blockers);
            }

            // 4. Subsequent hit under generation 2 serves from cache with 0 daemon calls.
            const searchesAfterStale = totalDaemonSearches();
            const warmG2 = await ask("Lightning Bolt");
            expect(await warmG2.response.json()).toMatchObject({ ok: true, total: 22 });
            expect(totalDaemonSearches()).toBe(searchesAfterStale);
          },
          { search: searchReply, stats: statsReply },
        );
      },
      { search: searchReply, stats: statsReply },
    );
  });

  it("never caches empty search results without didYouMean (timed-out correction lookups)", async () => {
    await publishRevision(database, 1);

    let calls = 0;
    const req = () => new Request("http://127.0.0.1/api/search?q=Lightnig+Bolt");

    await withSilentDaemon(
      { generation: GENERATION, meta: { ...TABLES, generation: GENERATION } },
      async (received) => {
        const daemonSearches = () => received.filter((op) => op === "search").length;

        const first = inContract(
          "GET /api/search",
          200,
          (await (await answerSearch(database.db, req())).response.json()) as SearchResponse,
        );
        if (!first.ok) throw new Error(first.refusal);
        expect(first.didYouMean).toBeUndefined();
        expect(daemonSearchCacheFor(database.db).size).toBe(0);
        expect(daemonSearches()).toBe(1);

        // Second request recomputes and caches once didYouMean succeeds.
        const second = inContract(
          "GET /api/search",
          200,
          (await (await answerSearch(database.db, req())).response.json()) as SearchResponse,
        );
        if (!second.ok) throw new Error(second.refusal);
        expect(second.didYouMean?.name).toBe("Lightning Bolt");
        expect(daemonSearches()).toBe(2);
        expect(daemonSearchCacheFor(database.db).size).toBe(1);

        // Third request hits the cache with 0 additional daemon searches.
        const third = inContract(
          "GET /api/search",
          200,
          (await (await answerSearch(database.db, req())).response.json()) as SearchResponse,
        );
        if (!third.ok) throw new Error(third.refusal);
        expect(third.didYouMean?.name).toBe("Lightning Bolt");
        expect(daemonSearches()).toBe(2);
      },
      {
        search: () => {
          calls++;
          return {
            areaShops: [],
            rows: [],
            images: [],
            total: 0,
            leftOut: 0,
            dym: calls === 1 ? null : ["Lightning Bolt"],
          };
        },
        stats: { generation: GENERATION },
      },
    );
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

  it("serves 50 concurrent warm daemon search requests with 0 daemon calls and coalesces 50 concurrent cold shops requests", async () => {
    await publishRevision(database, 1);

    const metaReply = { generation: GENERATION, meta: { ...TABLES, generation: GENERATION } };
    const searchReply = { areaShops: [], rows: [], images: [], total: 1, leftOut: 0 };
    const statsReply = { generation: GENERATION };

    await withSilentDaemon(
      metaReply,
      async (standbyReceived) => {
        const standbySocket = process.env.LCB_SEARCH_SOCKET!;
        await withSilentDaemon(
          metaReply,
          async (primaryReceived) => {
            vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", standbySocket);
            const totalDaemonSearches = () =>
              primaryReceived.filter((op) => op === "search").length +
              standbyReceived.filter((op) => op === "search").length;

            // Warm the daemon search cache with one request, then fire a 50-way concurrent burst.
            const warm = await answerSearch(
              database.db,
              new Request("http://127.0.0.1/api/search?q=Lightning+Bolt"),
            );
            expect(warm.response.status).toBe(200);
            expect(totalDaemonSearches()).toBe(1);

            const searchAnswers = await Promise.all(
              Array.from({ length: 50 }, () =>
                answerSearch(
                  database.db,
                  new Request("http://127.0.0.1/api/search?q=Lightning+Bolt"),
                ),
              ),
            );
            expect(totalDaemonSearches()).toBe(1);
            expect(searchAnswers.map((a) => a.response.status)).toEqual(Array(50).fill(200));
          },
          { search: searchReply, stats: statsReply },
        );
      },
      { search: searchReply, stats: statsReply },
    );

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
