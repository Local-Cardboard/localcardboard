import { is, sql } from "drizzle-orm";
import { PgAsyncTransaction } from "drizzle-orm/pg-core";
import type { Answer } from "@/lib/request-log";
import { AbortedError, DeadlineExceeded, isTimedOut, readsBefore, type Db } from "./query";
import { searchPublication } from "./schema";
import { dayOfIso } from "./search/daemon-ops";
import { shopsScheduleFingerprint } from "./shops";
import { stockArrivalsFingerprint } from "./stock";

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

export interface DaemonSearchMeta {
  readonly generation: string;
  readonly today: number;
  readonly timeZone: string;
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

interface SearchCacheEntry extends DaemonSearchMeta {
  readonly requestKey: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

const dayFormats = new Map<string, Intl.DateTimeFormat>();

function dayOfDateIn(timeZone: string, now: Date): number {
  let format = dayFormats.get(timeZone);
  if (!format) {
    const day = { year: "numeric", month: "2-digit", day: "2-digit" } as const;
    try {
      format = new Intl.DateTimeFormat("en-CA", { ...day, timeZone });
    } catch {
      format = new Intl.DateTimeFormat("en-CA", day);
    }
    if (dayFormats.size < 64) dayFormats.set(timeZone, format);
  }
  return dayOfIso(format.format(now));
}

// Bounded O(1) LRU cache for immutable daemon-backed /api/search responses, keyed by
// (generation, requestKey) and validated against the live published generation and daemon
// timeZone day. Keying by generation guarantees late writes from an older generation can
// never overwrite or evict a newer generation's entries.
export class DaemonSearchCache {
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly entries = new Map<string, SearchCacheEntry>();
  private readonly requestCounts = new Map<string, number>();
  private totalBytes = 0;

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

  has(requestKey: string): boolean {
    return this.requestCounts.has(requestKey);
  }

  clear(): void {
    this.entries.clear();
    this.requestCounts.clear();
    this.totalBytes = 0;
  }

  private removeEntry(compositeKey: string, entry: SearchCacheEntry): void {
    this.entries.delete(compositeKey);
    this.totalBytes -= entry.bytes.byteLength;
    const count = (this.requestCounts.get(entry.requestKey) ?? 1) - 1;
    if (count <= 0) this.requestCounts.delete(entry.requestKey);
    else this.requestCounts.set(entry.requestKey, count);
  }

  lookup(
    generation: string,
    requestKey: string,
    now = new Date(),
  ): Uint8Array<ArrayBuffer> | undefined {
    const compositeKey = `${generation}\0${requestKey}`;
    const entry = this.entries.get(compositeKey);
    if (!entry) return undefined;
    if (entry.today !== dayOfDateIn(entry.timeZone, now)) {
      this.removeEntry(compositeKey, entry);
      return undefined;
    }
    this.entries.delete(compositeKey);
    this.entries.set(compositeKey, entry);
    return entry.bytes;
  }

  store(meta: DaemonSearchMeta, requestKey: string, bytes: Uint8Array<ArrayBuffer>): void {
    if (bytes.byteLength > this.maxBytes) return;
    const compositeKey = `${meta.generation}\0${requestKey}`;
    const existing = this.entries.get(compositeKey);
    if (existing !== undefined) {
      this.removeEntry(compositeKey, existing);
    }
    while (
      this.entries.size >= this.maxEntries ||
      this.totalBytes + bytes.byteLength > this.maxBytes
    ) {
      const oldest = this.entries.entries().next().value;
      if (!oldest) break;
      this.removeEntry(oldest[0], oldest[1]);
    }
    this.entries.set(compositeKey, { ...meta, requestKey, bytes });
    this.requestCounts.set(requestKey, (this.requestCounts.get(requestKey) ?? 0) + 1);
    this.totalBytes += bytes.byteLength;
  }
}

export type CacheNamespace = "shops";

const CACHE_LIMITS: Record<CacheNamespace, CacheLimits> = {
  shops: { maxEntries: 64, maxBytes: 1 * 1024 * 1024 },
};

const SEARCH_CACHE_LIMITS: CacheLimits = {
  maxEntries: 256,
  maxBytes: 8 * 1024 * 1024,
};

const cachesByDb = new WeakMap<Db, Partial<Record<CacheNamespace, ResponseCache>>>();
const searchCachesByDb = new WeakMap<Db, DaemonSearchCache>();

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

export function daemonSearchCacheFor(db: Db): DaemonSearchCache {
  let cache = searchCachesByDb.get(db);
  if (!cache) {
    cache = new DaemonSearchCache(SEARCH_CACHE_LIMITS);
    searchCachesByDb.set(db, cache);
  }
  return cache;
}
