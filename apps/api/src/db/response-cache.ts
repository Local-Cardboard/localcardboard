import { is, sql } from "drizzle-orm";
import { PgAsyncTransaction } from "drizzle-orm/pg-core";
import type { Answer } from "@/lib/request-log";
import { marketPriceStatsSql } from "./prices";
import { AbortedError, DeadlineExceeded, isTimedOut, readsBefore, type Db } from "./query";
import { searchPublication } from "./schema";
import { shopsScheduleFingerprint } from "./shops";
import { listingsStatsSql, stockArrivalsFingerprint } from "./stock";

const JSON_NO_STORE_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
} as const;

const MAX_TIMEOUT_MS = 2_147_483_647;

export interface CacheLimits {
  readonly maxEntries: number;
  readonly maxBytes: number;
}

export type CacheComputeResult =
  | { readonly cacheable: true; readonly body: unknown }
  | { readonly cacheable: false; readonly build: () => Answer; readonly retryable?: boolean };

export interface CacheEpoch {
  readonly filenode: string;
  readonly revision: bigint;
}

export interface SearchFreshness extends CacheEpoch {
  readonly generation: string;
  readonly today: string;
}

export interface CardFreshness extends CacheEpoch {
  readonly generation: string;
  readonly cardAux: string;
}

export interface ShopsFreshness extends CacheEpoch {
  readonly generation: string;
  readonly shopsFp: string;
}

export function isCacheableDb(db: Db): boolean {
  if (is(db, PgAsyncTransaction)) return false;
  const candidate = db as { execute?: unknown; select?: unknown };
  return typeof candidate.execute === "function" && typeof candidate.select === "function";
}

const utf8Encoder = new TextEncoder();

export function cachedJsonAnswer(bytes: Uint8Array<ArrayBuffer>): Answer {
  return {
    response: new Response(bytes, { status: 200, headers: JSON_NO_STORE_HEADERS }),
    late: false,
  };
}

export function encodeJsonBytes(body: unknown): Uint8Array<ArrayBuffer> {
  return utf8Encoder.encode(JSON.stringify(body));
}

// ---------------------------------------------------------------------------
// Strictly linearizable coalesced freshness readers (matching daemon-client.ts)
// ---------------------------------------------------------------------------

interface FreshnessBatch {
  waiting: number;
  cancel: AbortController;
}

interface FreshnessWaiter<T> {
  deadline: number;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  settled: boolean;
  signal: AbortSignal | undefined;
  onAbort: (() => void) | undefined;
  batch: FreshnessBatch | undefined;
}

interface FreshnessBatcher<T> {
  inFlight: number;
  waiting: Set<FreshnessWaiter<T>>;
}

function readerConcurrency(db: Db): number {
  const max = (db as { $client?: { options?: { max?: number } } }).$client?.options?.max;
  return max && max > 1 ? 2 : 1;
}

function createCoalescedReader<T>(
  query: (tx: Db) => Promise<T>,
): (db: Db, deadline: number, signal?: AbortSignal) => Promise<T> {
  const batchers = new WeakMap<Db, FreshnessBatcher<T>>();

  function settle(waiter: FreshnessWaiter<T>, finish: () => void): void {
    if (waiter.settled) return;
    waiter.settled = true;
    clearTimeout(waiter.timer);
    waiter.timer = undefined;
    if (waiter.onAbort) waiter.signal?.removeEventListener("abort", waiter.onAbort);
    finish();
  }

  function leave(batcher: FreshnessBatcher<T>, waiter: FreshnessWaiter<T>, error: Error): void {
    if (waiter.settled) return;
    batcher.waiting.delete(waiter);
    settle(waiter, () => waiter.reject(error));
    const { batch } = waiter;
    if (batch && --batch.waiting === 0) batch.cancel.abort();
  }

  function drain(db: Db, batcher: FreshnessBatcher<T>): void {
    const limit = readerConcurrency(db);
    while (batcher.inFlight < limit && batcher.waiting.size > 0) {
      const now = performance.now();
      const live: FreshnessWaiter<T>[] = [];
      let maxDeadline = -Infinity;
      for (const waiter of batcher.waiting) {
        batcher.waiting.delete(waiter);
        if (waiter.settled) continue;
        if (waiter.signal?.aborted) {
          settle(waiter, () => waiter.reject(new AbortedError()));
        } else if (now >= waiter.deadline) {
          settle(waiter, () => waiter.reject(new DeadlineExceeded()));
        } else {
          live.push(waiter);
          if (waiter.deadline > maxDeadline) maxDeadline = waiter.deadline;
        }
      }
      if (live.length === 0) return;
      batcher.inFlight++;
      void runBatch(db, batcher, live, maxDeadline);
    }
  }

  async function runBatch(
    db: Db,
    batcher: FreshnessBatcher<T>,
    live: FreshnessWaiter<T>[],
    maxDeadline: number,
  ): Promise<void> {
    const batch: FreshnessBatch = { waiting: live.length, cancel: new AbortController() };
    for (const waiter of live) waiter.batch = batch;
    try {
      const read = readsBefore(db, maxDeadline, undefined, batch.cancel.signal);
      const result = await read(query);
      const finishedAt = performance.now();
      for (const waiter of live) {
        if (waiter.settled) continue;
        if (waiter.signal?.aborted) {
          settle(waiter, () => waiter.reject(new AbortedError()));
        } else if (finishedAt >= waiter.deadline) {
          settle(waiter, () => waiter.reject(new DeadlineExceeded()));
        } else {
          settle(waiter, () => waiter.resolve(result));
        }
      }
    } catch (error) {
      const failedAt = performance.now();
      for (const waiter of live) {
        if (waiter.settled) continue;
        if (waiter.signal?.aborted) {
          settle(waiter, () => waiter.reject(new AbortedError()));
        } else if (failedAt >= waiter.deadline) {
          settle(waiter, () => waiter.reject(new DeadlineExceeded()));
        } else {
          settle(waiter, () => waiter.reject(error));
        }
      }
    } finally {
      batcher.inFlight--;
      drain(db, batcher);
    }
  }

  return async (db: Db, deadline: number, signal?: AbortSignal): Promise<T> => {
    if (signal?.aborted) throw new AbortedError();
    const leftMs = deadline - performance.now();
    if (leftMs <= 0) throw new DeadlineExceeded();

    let batcher = batchers.get(db);
    if (!batcher) {
      batcher = { inFlight: 0, waiting: new Set() };
      batchers.set(db, batcher);
    }
    if (batcher.inFlight < readerConcurrency(db)) {
      batcher.inFlight++;
      try {
        return await readsBefore(db, deadline, undefined, signal)(query);
      } finally {
        batcher.inFlight--;
        drain(db, batcher);
      }
    }

    return new Promise<T>((resolve, reject) => {
      const waiter: FreshnessWaiter<T> = {
        deadline,
        resolve,
        reject,
        timer: undefined,
        settled: false,
        signal,
        onAbort: undefined,
        batch: undefined,
      };
      if (Number.isFinite(leftMs)) {
        waiter.timer = setTimeout(
          () => leave(batcher, waiter, new DeadlineExceeded()),
          Math.min(Math.ceil(leftMs), MAX_TIMEOUT_MS),
        );
      }
      if (signal) {
        waiter.onAbort = () => leave(batcher, waiter, new AbortedError());
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      batcher.waiting.add(waiter);
    });
  };
}

// Minimal single-row freshness read on search_publication for /api/search. Every table read
// by /api/search bumps search_publication.revision on commit (proven by daemon-client-writers).
// Returns null whenever search_publication has no published generation so unit tests that mutate
// tables directly bypass caching cleanly.
export const readSearchFreshness = createCoalescedReader<SearchFreshness | null>(async (tx) => {
  const [row] = await tx
    .select({
      filenode: sql<string>`(SELECT relfilenode FROM pg_class WHERE oid = 'public.search_publication'::regclass)::text`,
      revision: sql<string>`${searchPublication.revision}::text`,
      generation: searchPublication.generation,
      today: sql<string>`current_date::text`,
    })
    .from(searchPublication)
    .prepare()
    .execute();
  if (!row?.generation) return null;
  return {
    filenode: row.filenode,
    revision: BigInt(row.revision),
    generation: row.generation,
    today: row.today,
  };
});

// Single-row read on search_publication plus non-locking pgstat counters and tiny-table MVCC
// fingerprints covering every table read by /api/cards that can change without bumping
// search_publication.revision (card_printing, card_printing_image, card_set, card_rulings,
// set_symbol, card_price, listings, shop, shop_weekly_event, and stock_arrival). Uses
// pg_class.relfilenode instead of pg_relation_filenode() so catalog lookups never take
// AccessShareLock on unrelated tables, and pg_stat_get_db_stat_reset_time() so
// pg_stat_reset() invalidates tuple-counter snapshots. Returns null whenever
// search_publication has no published generation.
export const readCardFreshness = createCoalescedReader<CardFreshness | null>(async (tx) => {
  const [row] = await tx
    .select({
      filenode: sql<string>`(SELECT relfilenode FROM pg_class WHERE oid = 'public.search_publication'::regclass)::text`,
      revision: sql<string>`${searchPublication.revision}::text`,
      generation: searchPublication.generation,
      cardAux: sql<
        string | null
      >`CASE WHEN ${searchPublication.generation} IS NOT NULL THEN concat_ws(':',
        (SELECT relfilenode FROM pg_class WHERE oid = 'public.card_printing'::regclass),
        pg_stat_get_tuples_inserted('public.card_printing'::regclass),
        pg_stat_get_tuples_updated('public.card_printing'::regclass),
        pg_stat_get_tuples_deleted('public.card_printing'::regclass),
        (SELECT relfilenode FROM pg_class WHERE oid = 'public.card_printing_image'::regclass),
        pg_stat_get_tuples_inserted('public.card_printing_image'::regclass),
        pg_stat_get_tuples_updated('public.card_printing_image'::regclass),
        pg_stat_get_tuples_deleted('public.card_printing_image'::regclass),
        (SELECT relfilenode FROM pg_class WHERE oid = 'public.card_set'::regclass),
        pg_stat_get_tuples_inserted('public.card_set'::regclass),
        pg_stat_get_tuples_updated('public.card_set'::regclass),
        pg_stat_get_tuples_deleted('public.card_set'::regclass),
        (SELECT relfilenode FROM pg_class WHERE oid = 'public.card_rulings'::regclass),
        pg_stat_get_tuples_inserted('public.card_rulings'::regclass),
        pg_stat_get_tuples_updated('public.card_rulings'::regclass),
        pg_stat_get_tuples_deleted('public.card_rulings'::regclass),
        (SELECT relfilenode FROM pg_class WHERE oid = 'public.set_symbol'::regclass),
        pg_stat_get_tuples_inserted('public.set_symbol'::regclass),
        pg_stat_get_tuples_updated('public.set_symbol'::regclass),
        pg_stat_get_tuples_deleted('public.set_symbol'::regclass),
        ${marketPriceStatsSql},
        ${listingsStatsSql},
        ${shopsScheduleFingerprint},
        ${stockArrivalsFingerprint},
        coalesce(
          pg_stat_get_db_stat_reset_time(
            (SELECT oid FROM pg_database WHERE datname = current_database())
          )::text,
          ''
        )
      ) END`,
    })
    .from(searchPublication)
    .prepare()
    .execute();
  if (!row?.generation || row.cardAux === null) return null;
  return {
    filenode: row.filenode,
    revision: BigInt(row.revision),
    generation: row.generation,
    cardAux: row.cardAux,
  };
});

// Single-statement freshness read for /api/shops combining search_publication with exact MVCC
// tuple fingerprints over the tiny shop, shop_weekly_event and stock_arrival tables so even
// direct SQL edits (such as verify-restore's shop phone marker) invalidate immediately.
export const readShopsFreshness = createCoalescedReader<ShopsFreshness | null>(async (tx) => {
  const [row] = await tx
    .select({
      filenode: sql<string>`(SELECT relfilenode FROM pg_class WHERE oid = 'public.search_publication'::regclass)::text`,
      revision: sql<string>`${searchPublication.revision}::text`,
      generation: searchPublication.generation,
      shopsFp: sql<
        string | null
      >`CASE WHEN ${searchPublication.generation} IS NOT NULL THEN concat_ws('|',
        ${shopsScheduleFingerprint},
        ${stockArrivalsFingerprint}
      ) END`,
    })
    .from(searchPublication)
    .prepare()
    .execute();
  if (!row?.generation || row.shopsFp === null) return null;
  return {
    filenode: row.filenode,
    revision: BigInt(row.revision),
    generation: row.generation,
    shopsFp: row.shopsFp,
  };
});

// ---------------------------------------------------------------------------
// Bounded O(1) LRU + abort-safe singleflight response cache
// ---------------------------------------------------------------------------

type SettledFlight =
  | { readonly kind: "cached"; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly kind: "uncached"; readonly build: () => Answer; readonly retryable: boolean }
  | { readonly kind: "retry" };

interface FlightWaiter {
  readonly deadline: number;
  readonly signal: AbortSignal;
  settled: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  onAbort: () => void;
  resolve: (value: SettledFlight) => void;
  reject: (error: unknown) => void;
}

interface Flight {
  readonly flightKey: string;
  readonly key: string;
  readonly epoch: CacheEpoch;
  readonly epochSeq: number;
  readonly deadline: number;
  readonly cancel: AbortController;
  readonly waiters: Set<FlightWaiter>;
}

export class ResponseCache {
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private filenode: string | undefined;
  private highestRevision: bigint | undefined;
  private epochSeq = 0;
  private readonly retiredFilenodes = new Set<string>();
  private readonly entries = new Map<string, Uint8Array<ArrayBuffer>>();
  private totalBytes = 0;
  private readonly inFlight = new Map<string, Flight>();

  constructor({ maxEntries, maxBytes }: CacheLimits) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
  }

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  get hasPublishedEpoch(): boolean {
    return this.highestRevision !== undefined;
  }

  get currentEpochSeq(): number {
    return this.epochSeq;
  }

  clear(): void {
    this.filenode = undefined;
    this.highestRevision = undefined;
    this.epochSeq++;
    this.retiredFilenodes.clear();
    this.entries.clear();
    this.totalBytes = 0;
    this.inFlight.clear();
  }

  private syncEpoch(epoch: CacheEpoch): "current" | "stale" {
    if (this.retiredFilenodes.has(epoch.filenode)) return "stale";
    if (this.filenode !== epoch.filenode) {
      if (this.filenode !== undefined) {
        if (this.retiredFilenodes.size >= 128) {
          const oldest = this.retiredFilenodes.values().next().value;
          if (oldest !== undefined) this.retiredFilenodes.delete(oldest);
        }
        this.retiredFilenodes.add(this.filenode);
      }
      this.filenode = epoch.filenode;
      this.highestRevision = epoch.revision;
      this.epochSeq++;
      this.entries.clear();
      this.totalBytes = 0;
      this.inFlight.clear();
      return "current";
    }
    if (this.highestRevision === undefined || epoch.revision > this.highestRevision) {
      this.highestRevision = epoch.revision;
      this.epochSeq++;
      this.entries.clear();
      this.totalBytes = 0;
      this.inFlight.clear();
      return "current";
    }
    return epoch.revision === this.highestRevision ? "current" : "stale";
  }

  private store(key: string, bytes: Uint8Array<ArrayBuffer>): void {
    if (bytes.byteLength > this.maxBytes) return;
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      this.entries.delete(key);
      this.totalBytes -= existing.byteLength;
    }
    while (
      this.entries.size >= this.maxEntries ||
      this.totalBytes + bytes.byteLength > this.maxBytes
    ) {
      const oldest = this.entries.entries().next().value;
      if (!oldest) break;
      this.entries.delete(oldest[0]);
      this.totalBytes -= oldest[1].byteLength;
    }
    this.entries.set(key, bytes);
    this.totalBytes += bytes.byteLength;
  }

  lookupEpoch(
    epoch: CacheEpoch,
    key: string,
  ):
    | { readonly hit: true; readonly bytes: Uint8Array<ArrayBuffer> }
    | { readonly hit: false; readonly epochSeq: number | undefined } {
    if (this.syncEpoch(epoch) === "stale") return { hit: false, epochSeq: undefined };
    const entry = this.entries.get(key);
    if (entry === undefined) return { hit: false, epochSeq: this.epochSeq };
    this.entries.delete(key);
    this.entries.set(key, entry);
    return { hit: true, bytes: entry };
  }

  get(epoch: CacheEpoch, key: string): Uint8Array<ArrayBuffer> | undefined {
    const looked = this.lookupEpoch(epoch, key);
    return looked.hit ? looked.bytes : undefined;
  }

  set(epoch: CacheEpoch, key: string, bytes: Uint8Array<ArrayBuffer>): void {
    if (this.syncEpoch(epoch) === "stale") return;
    this.store(key, bytes);
  }

  // Stores only if the cache is still on the exact epochSeq that started the computation.
  // Retired flights can never write into entries or restore a previous filenode/revision.
  setForEpoch(
    epochSeq: number,
    epoch: CacheEpoch,
    key: string,
    bytes: Uint8Array<ArrayBuffer>,
  ): void {
    if (
      epochSeq !== this.epochSeq ||
      this.filenode !== epoch.filenode ||
      this.highestRevision !== epoch.revision
    ) {
      return;
    }
    this.store(key, bytes);
  }

  async getOrLoad(options: {
    readonly epoch: CacheEpoch;
    readonly key: string;
    readonly deadline: number;
    readonly signal: AbortSignal;
    readonly compute: (signal: AbortSignal, deadline: number) => Promise<CacheComputeResult>;
  }): Promise<Answer> {
    const { epoch, key, deadline, signal, compute } = options;
    const flightKey = `${epoch.filenode}\0${epoch.revision}\0${key}`;
    for (;;) {
      if (signal.aborted) throw new AbortedError();
      if (performance.now() >= deadline) throw new DeadlineExceeded();

      const looked = this.lookupEpoch(epoch, key);
      if (looked.hit) return cachedJsonAnswer(looked.bytes);

      // A stale epoch (older revision or retired filenode) runs uncached without joining or
      // polluting the current epoch's flights or entries.
      if (looked.epochSeq === undefined) {
        const result = await compute(signal, deadline);
        if (signal.aborted) throw new AbortedError();
        if (performance.now() >= deadline) throw new DeadlineExceeded();
        return result.cacheable ? cachedJsonAnswer(encodeJsonBytes(result.body)) : result.build();
      }

      const existing = this.inFlight.get(flightKey);
      let flight = existing && existing.epochSeq === looked.epochSeq ? existing : undefined;
      const isLeader = !flight;
      if (!flight) {
        flight = {
          flightKey,
          key,
          epoch,
          epochSeq: looked.epochSeq,
          deadline,
          cancel: new AbortController(),
          waiters: new Set(),
        };
        this.inFlight.set(flightKey, flight);
      }

      const pending = this.joinFlight(flight, deadline, signal);
      if (isLeader) void this.runFlight(flight, compute);
      const settled = await pending;

      if (settled.kind === "cached") return cachedJsonAnswer(settled.bytes);
      if (settled.kind === "retry") continue;
      if (
        settled.retryable &&
        flight.deadline < deadline &&
        performance.now() < deadline &&
        !signal.aborted
      ) {
        continue;
      }
      return settled.build();
    }
  }

  private joinFlight(
    flight: Flight,
    deadline: number,
    signal: AbortSignal,
  ): Promise<SettledFlight> {
    return new Promise<SettledFlight>((resolve, reject) => {
      const cleanup = (waiter: FlightWaiter) => {
        clearTimeout(waiter.timer);
        waiter.timer = undefined;
        waiter.signal.removeEventListener("abort", waiter.onAbort);
      };
      const leave = (waiter: FlightWaiter, error: Error) => {
        if (waiter.settled) return;
        waiter.settled = true;
        flight.waiters.delete(waiter);
        cleanup(waiter);
        if (flight.waiters.size === 0) {
          if (this.inFlight.get(flight.flightKey) === flight)
            this.inFlight.delete(flight.flightKey);
          flight.cancel.abort();
        }
        reject(error);
      };

      const waiter: FlightWaiter = {
        deadline,
        signal,
        settled: false,
        timer: undefined,
        onAbort: () => leave(waiter, new AbortedError()),
        resolve,
        reject,
      };
      const leftMs = deadline - performance.now();
      if (Number.isFinite(leftMs)) {
        waiter.timer = setTimeout(
          () => leave(waiter, new DeadlineExceeded()),
          Math.max(0, Math.min(Math.ceil(leftMs), MAX_TIMEOUT_MS)),
        );
      }
      signal.addEventListener("abort", waiter.onAbort, { once: true });
      flight.waiters.add(waiter);
    });
  }

  private async runFlight(
    flight: Flight,
    compute: (signal: AbortSignal, deadline: number) => Promise<CacheComputeResult>,
  ): Promise<void> {
    try {
      const result = await compute(flight.cancel.signal, flight.deadline);
      let settled: SettledFlight;
      if (result.cacheable) {
        const bytes = encodeJsonBytes(result.body);
        this.setForEpoch(flight.epochSeq, flight.epoch, flight.key, bytes);
        settled = { kind: "cached", bytes };
      } else {
        settled = {
          kind: "uncached",
          build: result.build,
          retryable: result.retryable === true,
        };
      }
      if (this.inFlight.get(flight.flightKey) === flight) this.inFlight.delete(flight.flightKey);
      const finishedAt = performance.now();
      const waiters = [...flight.waiters];
      flight.waiters.clear();
      for (const waiter of waiters) {
        if (waiter.settled) continue;
        waiter.settled = true;
        clearTimeout(waiter.timer);
        waiter.timer = undefined;
        waiter.signal.removeEventListener("abort", waiter.onAbort);
        if (waiter.signal.aborted) {
          waiter.reject(new AbortedError());
        } else if (finishedAt >= waiter.deadline) {
          waiter.reject(new DeadlineExceeded());
        } else {
          waiter.resolve(settled);
        }
      }
    } catch (error) {
      if (this.inFlight.get(flight.flightKey) === flight) this.inFlight.delete(flight.flightKey);
      const finishedAt = performance.now();
      const waiters = [...flight.waiters];
      flight.waiters.clear();
      const timedOutEarly = isTimedOut(error);
      for (const waiter of waiters) {
        if (waiter.settled) continue;
        waiter.settled = true;
        clearTimeout(waiter.timer);
        waiter.timer = undefined;
        waiter.signal.removeEventListener("abort", waiter.onAbort);
        if (waiter.signal.aborted) {
          waiter.reject(new AbortedError());
        } else if (
          timedOutEarly &&
          flight.deadline < waiter.deadline &&
          finishedAt < waiter.deadline
        ) {
          waiter.resolve({ kind: "retry" });
        } else {
          waiter.reject(error);
        }
      }
    }
  }
}

export type CacheNamespace = "cards" | "search" | "shops";

const CACHE_LIMITS: Record<CacheNamespace, CacheLimits> = {
  cards: { maxEntries: 256, maxBytes: 6 * 1024 * 1024 },
  search: { maxEntries: 256, maxBytes: 8 * 1024 * 1024 },
  shops: { maxEntries: 64, maxBytes: 1 * 1024 * 1024 },
};

const cachesByDb = new WeakMap<Db, Partial<Record<CacheNamespace, ResponseCache>>>();

export function responseCacheFor(db: Db, namespace: CacheNamespace): ResponseCache {
  let byNamespace = cachesByDb.get(db);
  if (!byNamespace) {
    byNamespace = {};
    cachesByDb.set(db, byNamespace);
  }
  let cache = byNamespace[namespace];
  if (!cache) {
    cache = new ResponseCache(CACHE_LIMITS[namespace]);
    byNamespace[namespace] = cache;
  }
  return cache;
}
