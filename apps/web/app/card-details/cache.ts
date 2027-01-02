"use client";

import { fetchJson, trackForeground } from "../request";
import type { CardReply } from "./load";

export type CardDetailsParams = {
  card: string;
  mode: "live" | "mock";
  printing?: string;
  cursor?: string;
  size?: string;
};

type FoundReply = Extract<CardReply, { status: "found" }>;

type CacheEntry = {
  reply: FoundReply;
  storedAt: number;
};

type FlightOutcome = { ok: true; reply: CardReply | undefined } | { ok: false; error: unknown };

type InFlight = {
  controller: AbortController;
  outcome: Promise<FlightOutcome>;
  waiters: number;
  background: boolean;
  finished: boolean;
  epoch: number;
  expiresAt?: number;
  expiryTimer?: ReturnType<typeof setTimeout>;
};

type CacheStore = {
  entries: Map<string, CacheEntry>;
  inflight: Map<string, InFlight>;
  epoch: number;
};

const MAX_ENTRIES = 24;
const TTL_MS = 30_000;
/** Max lifetime of an unconsumed speculative flight before it is aborted and evicted. */
const SPECULATIVE_FLIGHT_TTL_MS = 10_000;

const stores = new WeakMap<object, CacheStore>();
let fallbackStore: CacheStore | undefined;

function createStore(): CacheStore {
  return { entries: new Map(), inflight: new Map(), epoch: 0 };
}

function clearExpiry(flight: InFlight) {
  if (flight.expiryTimer !== undefined) {
    clearTimeout(flight.expiryTimer);
    flight.expiryTimer = undefined;
  }
  flight.expiresAt = undefined;
}

function isFlightExpired(flight: InFlight): boolean {
  return flight.waiters === 0 && flight.expiresAt !== undefined && Date.now() >= flight.expiresAt;
}

function abortUnclaimedFlight(store: CacheStore, key: string, flight: InFlight) {
  if (flight.waiters !== 0 || flight.finished) return;
  clearExpiry(flight);
  if (store.inflight.get(key) === flight) store.inflight.delete(key);
  flight.controller.abort();
}

function abortIdleFlights(store: CacheStore) {
  for (const [key, flight] of [...store.inflight]) {
    abortUnclaimedFlight(store, key, flight);
  }
}

function invalidateStore(store: CacheStore) {
  store.epoch++;
  store.entries.clear();
  for (const [key, flight] of [...store.inflight]) {
    store.inflight.delete(key);
    if (flight.waiters === 0 && !flight.finished) {
      clearExpiry(flight);
      flight.controller.abort();
    }
  }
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
      addEventListener("popstate", () => abortIdleFlights(target));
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

function readEntry(store: CacheStore, key: string): FoundReply | undefined {
  const entry = store.entries.get(key);
  if (!entry) return undefined;
  const age = Date.now() - entry.storedAt;
  if (age < 0 || age >= TTL_MS) {
    store.entries.delete(key);
    return undefined;
  }
  // Refresh LRU recency.
  store.entries.delete(key);
  store.entries.set(key, entry);
  return entry.reply;
}

function writeEntry(store: CacheStore, key: string, reply: FoundReply) {
  store.entries.delete(key);
  store.entries.set(key, { reply, storedAt: Date.now() });
  while (store.entries.size > MAX_ENTRIES) {
    const oldest = store.entries.keys().next().value;
    if (oldest === undefined) break;
    store.entries.delete(oldest);
  }
}

/** Synchronously checks for a fresh cached `/card-details` reply so modals can paint immediately. */
export function peekCardDetails(params: CardDetailsParams): FoundReply | undefined {
  return readEntry(getStore(), cardDetailsPath(params));
}

/** Stores a freshly loaded or refreshed `found` reply in the bounded LRU cache. */
export function storeCardDetails(params: CardDetailsParams, reply: FoundReply) {
  writeEntry(getStore(), cardDetailsPath(params), reply);
}

/** Evicts an entry when a refresh learns that the card or printing is gone or missing. */
export function evictCardDetails(params: CardDetailsParams) {
  getStore().entries.delete(cardDetailsPath(params));
}

/**
 * Cancels an unclaimed speculative `/card-details` flight (or all unclaimed flights if `params` is
 * omitted) without aborting flights already joined by a modal or discarding fresh 30 s LRU entries.
 */
export function cancelSpeculativeCardDetails(params?: CardDetailsParams) {
  const store = getStore();
  if (!params) {
    abortIdleFlights(store);
    return;
  }
  const key = cardDetailsPath(params);
  const flight = store.inflight.get(key);
  if (flight) abortUnclaimedFlight(store, key, flight);
}

function startFlight(
  store: CacheStore,
  key: string,
  background: boolean,
  register: boolean,
): InFlight {
  const controller = new AbortController();
  const epoch = store.epoch;
  const flight: InFlight = {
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
      () => abortUnclaimedFlight(store, key, flight),
      SPECULATIVE_FLIGHT_TTL_MS,
    );
  }
  // Always capture the raw outcome without foreground tracking here; foreground callers attach
  // their own AbortSignal via trackForeground() so joined prefetches recover on bfcache restore
  // and closing a failed modal clears its lost-request entry cleanly.
  flight.outcome = (async (): Promise<FlightOutcome> => {
    try {
      const reply = await fetchJson<CardReply>(key, controller.signal);
      if (!controller.signal.aborted && reply?.status === "found" && store.epoch === epoch) {
        writeEntry(store, key, reply);
      }
      return { ok: true, reply };
    } catch (error) {
      return { ok: false, error };
    }
  })().finally(() => {
    clearExpiry(flight);
    flight.finished = true;
    if (register && store.inflight.get(key) === flight) {
      store.inflight.delete(key);
    }
  });
  if (register) store.inflight.set(key, flight);
  return flight;
}

/**
 * Starts a single-flight speculative `/card-details` fetch if not already cached or in flight.
 * Caps concurrent unclaimed speculative flights to 1 without aborting modal-joined flights.
 */
export function prefetchCardDetails(params: CardDetailsParams) {
  if (typeof fetch !== "function") return;
  const store = getStore();
  const key = cardDetailsPath(params);
  const existing = store.inflight.get(key);
  if (existing && isFlightExpired(existing)) {
    abortUnclaimedFlight(store, key, existing);
  }
  if (readEntry(store, key)) return;
  const active = store.inflight.get(key);
  if (active && !active.controller.signal.aborted) return;
  abortIdleFlights(store);
  void startFlight(store, key, true, true);
}

/**
 * Loads `/card-details` through the 30 s LRU + single-flight cache.
 * Never caches failed, aborted, gone, or missing responses; `bypassCache` forces a fresh fetch.
 */
export async function fetchCardDetails(
  params: CardDetailsParams,
  options?: { signal?: AbortSignal; bypassCache?: boolean },
): Promise<CardReply> {
  const { signal, bypassCache = false } = options ?? {};
  if (signal?.aborted) return { status: "failed" };

  const store = getStore();
  const key = cardDetailsPath(params);
  let flight: InFlight;

  if (bypassCache) {
    store.entries.delete(key);
    const existing = store.inflight.get(key);
    if (existing) abortUnclaimedFlight(store, key, existing);
    // Register the retry flight when no other active waiter owns the slot.
    const canRegister = !store.inflight.has(key);
    flight = startFlight(store, key, false, canRegister);
  } else {
    const hit = readEntry(store, key);
    if (hit) return hit;
    const existing = store.inflight.get(key);
    if (existing && isFlightExpired(existing)) {
      abortUnclaimedFlight(store, key, existing);
    }
    const active = store.inflight.get(key);
    if (active && !active.controller.signal.aborted) {
      // Once a foreground modal joins a prefetch, clear the speculative deadline and promote it
      // so the foreground caller's AbortSignal owns its lifecycle.
      clearExpiry(active);
      active.background = false;
      flight = active;
    } else {
      flight = startFlight(store, key, false, true);
    }
  }

  flight.waiters++;
  const waiter = new Promise<CardReply>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      flight.waiters--;
      if (flight.waiters === 0 && !flight.background && !flight.finished) {
        clearExpiry(flight);
        if (store.inflight.get(key) === flight) store.inflight.delete(key);
        flight.controller.abort();
      }
      resolve({ status: "failed" });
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
      resolve(outcome.reply ?? { status: "failed" });
    });
  });

  try {
    return await trackForeground(key, waiter, signal);
  } catch {
    // Also when the player moved on, and then nobody reads this.
    return { status: "failed" };
  }
}
