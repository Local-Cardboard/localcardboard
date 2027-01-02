"use client";

import { fetchJson, trackForeground } from "../request";
import type { CardReply, PrintingsReply } from "./load";

export type CardDetailsParams = {
  card: string;
  mode: "live" | "mock";
  printing?: string;
  cursor?: string;
  size?: string;
};

type CardPrintingsParams = {
  card: string;
  mode: "live" | "mock";
  cursor?: string;
  size?: string;
};

type FoundReply = Extract<CardReply, { status: "found" }>;
type PrintingsResult = PrintingsReply | CardReply;
type CachedPrintingsReply = Extract<PrintingsResult, { status: "printings" | "found" }>;

type CacheEntry<T> = {
  reply: T;
  storedAt: number;
};

type FlightOutcome<T> = { ok: true; reply: T | undefined } | { ok: false; error: unknown };

type InFlight<T> = {
  controller: AbortController;
  outcome: Promise<FlightOutcome<T>>;
  waiters: number;
  background: boolean;
  finished: boolean;
  epoch: number;
  expiresAt?: number;
  expiryTimer?: ReturnType<typeof setTimeout>;
};

type CacheBucket<TReply, TCached extends TReply> = {
  entries: Map<string, CacheEntry<TCached>>;
  inflight: Map<string, InFlight<TReply>>;
};

type CacheStore = {
  cards: CacheBucket<CardReply, FoundReply>;
  printings: CacheBucket<PrintingsResult, CachedPrintingsReply>;
  epoch: number;
};

const MAX_ENTRIES = 24;
const TTL_MS = 30_000;
/** Max lifetime of an unconsumed speculative flight before it is aborted and evicted. */
const SPECULATIVE_FLIGHT_TTL_MS = 10_000;

const stores = new WeakMap<object, CacheStore>();
let fallbackStore: CacheStore | undefined;

function createBucket<TReply, TCached extends TReply>(): CacheBucket<TReply, TCached> {
  return { entries: new Map(), inflight: new Map() };
}

function createStore(): CacheStore {
  return { cards: createBucket(), printings: createBucket(), epoch: 0 };
}

function clearExpiry<T>(flight: InFlight<T>) {
  if (flight.expiryTimer !== undefined) {
    clearTimeout(flight.expiryTimer);
    flight.expiryTimer = undefined;
  }
  flight.expiresAt = undefined;
}

function isFlightExpired<T>(flight: InFlight<T>): boolean {
  return flight.waiters === 0 && flight.expiresAt !== undefined && Date.now() >= flight.expiresAt;
}

function abortUnclaimedFlight<TReply, TCached extends TReply>(
  bucket: CacheBucket<TReply, TCached>,
  key: string,
  flight: InFlight<TReply>,
) {
  if (flight.waiters !== 0 || flight.finished) return;
  clearExpiry(flight);
  if (bucket.inflight.get(key) === flight) bucket.inflight.delete(key);
  flight.controller.abort();
}

function abortIdleFlights<TReply, TCached extends TReply>(bucket: CacheBucket<TReply, TCached>) {
  for (const [key, flight] of [...bucket.inflight]) {
    abortUnclaimedFlight(bucket, key, flight);
  }
}

function clearBucket<TReply, TCached extends TReply>(bucket: CacheBucket<TReply, TCached>) {
  bucket.entries.clear();
  for (const [key, flight] of [...bucket.inflight]) {
    bucket.inflight.delete(key);
    if (flight.waiters === 0 && !flight.finished) {
      clearExpiry(flight);
      flight.controller.abort();
    }
  }
}

function invalidateStore(store: CacheStore) {
  store.epoch++;
  clearBucket(store.cards);
  clearBucket(store.printings);
}

function getStore(): CacheStore {
  const scope =
    typeof document !== "undefined" ? document : typeof window !== "undefined" ? window : undefined;
  if (!scope) {
    return (fallbackStore ??= createStore());
  }
  let store = stores.get(scope);
  if (!store) {
    store = createStore();
    stores.set(scope, store);
    if (typeof addEventListener === "function") {
      const target = store;
      const invalidate = () => invalidateStore(target);
      addEventListener("return", invalidate);
      addEventListener("pageshow", (event) => {
        if ((event as PageTransitionEvent).persisted) invalidate();
      });
      // Leaving a card or navigating back cancels unconsumed speculative prefetches without
      // discarding fresh 30 s LRU cache entries used for instant modal re-opens.
      addEventListener("popstate", () => {
        abortIdleFlights(target.cards);
        abortIdleFlights(target.printings);
      });
    }
  }
  return store;
}

/** Parses `/card-details` query params from a card tile's href. */
export function cardDetailsParamsFromHref(
  href: string,
  fallbackMode: "live" | "mock" = "live",
): CardDetailsParams | undefined {
  let url: URL;
  try {
    url = new URL(href, typeof location !== "undefined" ? location.href : "http://local");
  } catch {
    return undefined;
  }
  const card = url.searchParams.get("card");
  if (!card) return undefined;
  const printing = url.searchParams.get("printing") ?? undefined;
  const mode = url.searchParams.get("mode") === "mock" ? "mock" : fallbackMode;
  return { card, mode, ...(printing && { printing }) };
}

/** Canonical `/card-details` URL used both for requests and as the exact-params cache key. */
export function cardDetailsPath(params: CardDetailsParams): string {
  const query = new URLSearchParams();
  query.set("card", params.card);
  query.set("mode", params.mode);
  if (params.printing) query.set("printing", params.printing);
  if (params.cursor) query.set("cursor", params.cursor);
  if (params.size) query.set("size", params.size);
  return `/card-details?${query}`;
}

/** Canonical slim `/card-details?printingsOnly=1` URL for remaining-printings requests and cache keys. */
function cardPrintingsPath(params: CardPrintingsParams): string {
  const query = new URLSearchParams();
  query.set("card", params.card);
  query.set("mode", params.mode);
  if (params.cursor) query.set("cursor", params.cursor);
  if (params.size) query.set("size", params.size);
  query.set("printingsOnly", "1");
  return `/card-details?${query}`;
}

function readEntry<TReply, TCached extends TReply>(
  bucket: CacheBucket<TReply, TCached>,
  key: string,
): TCached | undefined {
  const entry = bucket.entries.get(key);
  if (!entry) return undefined;
  const age = Date.now() - entry.storedAt;
  if (age < 0 || age >= TTL_MS) {
    bucket.entries.delete(key);
    return undefined;
  }
  // Refresh LRU recency.
  bucket.entries.delete(key);
  bucket.entries.set(key, entry);
  return entry.reply;
}

function writeEntry<TReply, TCached extends TReply>(
  bucket: CacheBucket<TReply, TCached>,
  key: string,
  reply: TCached,
) {
  bucket.entries.delete(key);
  bucket.entries.set(key, { reply, storedAt: Date.now() });
  while (bucket.entries.size > MAX_ENTRIES) {
    const oldest = bucket.entries.keys().next().value;
    if (oldest === undefined) break;
    bucket.entries.delete(oldest);
  }
}

/** Synchronously checks for a fresh cached `/card-details` reply so modals can paint immediately. */
export function peekCardDetails(params: CardDetailsParams): FoundReply | undefined {
  return readEntry(getStore().cards, cardDetailsPath(params));
}

/** Stores a freshly loaded or refreshed `found` reply in the bounded LRU cache. */
export function storeCardDetails(params: CardDetailsParams, reply: FoundReply) {
  writeEntry(getStore().cards, cardDetailsPath(params), reply);
}

/** Evicts an entry when a refresh learns that the card or printing is gone or missing. */
export function evictCardDetails(params: CardDetailsParams) {
  getStore().cards.entries.delete(cardDetailsPath(params));
}

/**
 * Cancels an unclaimed speculative `/card-details` flight (or all unclaimed flights if `params` is
 * omitted) without aborting flights already joined by a modal or discarding fresh 30 s LRU entries.
 */
export function cancelSpeculativeCardDetails(params?: CardDetailsParams) {
  const store = getStore();
  if (!params) {
    abortIdleFlights(store.cards);
    return;
  }
  const key = cardDetailsPath(params);
  const flight = store.cards.inflight.get(key);
  if (flight) abortUnclaimedFlight(store.cards, key, flight);
}

function startFlight<TReply, TCached extends TReply>(
  store: CacheStore,
  bucket: CacheBucket<TReply, TCached>,
  key: string,
  isCacheable: (reply: TReply | undefined) => reply is TCached,
  background: boolean,
  register: boolean,
): InFlight<TReply> {
  const controller = new AbortController();
  const epoch = store.epoch;
  const flight: InFlight<TReply> = {
    controller,
    outcome: Promise.resolve({ ok: true, reply: undefined }),
    waiters: 0,
    background,
    finished: false,
    epoch,
  };
  if (background) {
    flight.expiresAt = Date.now() + SPECULATIVE_FLIGHT_TTL_MS;
    flight.expiryTimer = setTimeout(
      () => abortUnclaimedFlight(bucket, key, flight),
      SPECULATIVE_FLIGHT_TTL_MS,
    );
  }
  // Always capture the raw outcome without foreground tracking here; foreground callers attach
  // their own AbortSignal via trackForeground() so joined prefetches recover on bfcache restore
  // and closing a failed modal clears its lost-request entry cleanly.
  flight.outcome = (async (): Promise<FlightOutcome<TReply>> => {
    try {
      const reply = await fetchJson<TReply>(key, controller.signal);
      if (!controller.signal.aborted && isCacheable(reply) && store.epoch === epoch) {
        writeEntry(bucket, key, reply);
      }
      return { ok: true, reply };
    } catch (error) {
      return { ok: false, error };
    }
  })().finally(() => {
    clearExpiry(flight);
    flight.finished = true;
    if (register && bucket.inflight.get(key) === flight) {
      bucket.inflight.delete(key);
    }
  });
  if (register) bucket.inflight.set(key, flight);
  return flight;
}

const isFoundCard = (reply: CardReply | undefined): reply is FoundReply =>
  reply?.status === "found";

const isCacheablePrintings = (reply: PrintingsResult | undefined): reply is CachedPrintingsReply =>
  reply?.status === "printings" || reply?.status === "found";

/**
 * Starts a single-flight speculative `/card-details` fetch if not already cached or in flight.
 * Caps concurrent unclaimed speculative flights to 1 without aborting modal-joined flights.
 */
export function prefetchCardDetails(params: CardDetailsParams) {
  if (typeof fetch !== "function") return;
  const store = getStore();
  const key = cardDetailsPath(params);
  const existing = store.cards.inflight.get(key);
  if (existing && isFlightExpired(existing)) {
    abortUnclaimedFlight(store.cards, key, existing);
  }
  if (readEntry(store.cards, key)) return;
  const active = store.cards.inflight.get(key);
  if (active && !active.controller.signal.aborted) return;
  abortIdleFlights(store.cards);
  void startFlight(store, store.cards, key, isFoundCard, true, true);
}

async function fetchFromBucket<TReply extends { status: string }, TCached extends TReply>(
  store: CacheStore,
  bucket: CacheBucket<TReply, TCached>,
  key: string,
  isCacheable: (reply: TReply | undefined) => reply is TCached,
  fallback: TReply,
  options?: { signal?: AbortSignal; bypassCache?: boolean },
): Promise<TReply> {
  const { signal, bypassCache = false } = options ?? {};
  if (signal?.aborted) return fallback;

  let flight: InFlight<TReply>;

  if (bypassCache) {
    bucket.entries.delete(key);
    const existing = bucket.inflight.get(key);
    if (existing) abortUnclaimedFlight(bucket, key, existing);
    // Register the retry flight when no other active waiter owns the slot.
    const canRegister = !bucket.inflight.has(key);
    flight = startFlight(store, bucket, key, isCacheable, false, canRegister);
  } else {
    const hit = readEntry(bucket, key);
    if (hit) return hit;
    const existing = bucket.inflight.get(key);
    if (existing && isFlightExpired(existing)) {
      abortUnclaimedFlight(bucket, key, existing);
    }
    const active = bucket.inflight.get(key);
    if (active && !active.controller.signal.aborted) {
      // Once a foreground modal joins a prefetch, clear the speculative deadline and promote it
      // so the foreground caller's AbortSignal owns its lifecycle.
      clearExpiry(active);
      active.background = false;
      flight = active;
    } else {
      flight = startFlight(store, bucket, key, isCacheable, false, true);
    }
  }

  flight.waiters++;
  const waiter = new Promise<TReply>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      flight.waiters--;
      if (flight.waiters === 0 && !flight.background && !flight.finished) {
        clearExpiry(flight);
        if (bucket.inflight.get(key) === flight) bucket.inflight.delete(key);
        flight.controller.abort();
      }
      resolve(fallback);
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    void flight.outcome.then((outcome) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      flight.waiters--;
      if (!outcome.ok) {
        reject(outcome.error);
        return;
      }
      resolve(outcome.reply ?? fallback);
    });
  });

  try {
    return await trackForeground(key, waiter, signal);
  } catch {
    // Also when the player moved on, and then nobody reads this.
    return fallback;
  }
}

/**
 * Loads `/card-details` through the 30 s LRU + single-flight cache.
 * Never caches failed, aborted, gone, or missing responses; `bypassCache` forces a fresh fetch.
 */
export function fetchCardDetails(
  params: CardDetailsParams,
  options?: { signal?: AbortSignal; bypassCache?: boolean },
): Promise<CardReply> {
  const store = getStore();
  return fetchFromBucket(
    store,
    store.cards,
    cardDetailsPath(params),
    isFoundCard,
    { status: "failed" },
    options,
  );
}

/**
 * Loads remaining printings (`/card-details?printingsOnly=1`) through the same 30 s LRU,
 * single-flight, `return`/bfcache invalidation, and foreground Safari bfcache tracking.
 */
export function fetchCardPrintings(
  params: CardPrintingsParams,
  options?: { signal?: AbortSignal; bypassCache?: boolean },
): Promise<PrintingsResult> {
  const store = getStore();
  return fetchFromBucket(
    store,
    store.printings,
    cardPrintingsPath(params),
    isCacheablePrintings,
    { status: "failed" },
    options,
  );
}
