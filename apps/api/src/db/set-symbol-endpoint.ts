import {
  AbortedError,
  DeadlineExceeded,
  isAborted,
  isTimedOut,
  readsBefore,
  type Db,
} from "@/db/query";
import { readSetSymbol, setSymbolCacheGeneration } from "@/db/set-symbols";
import { BUSY_SECONDS, clientLeft, refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";

const TIME_LIMIT_MS = 1_000;
// All ~340 Magic set symbols total ~669 KB; cap entries so memory stays bounded.
const MAX_CACHED_SYMBOLS = 1_024;
// Unversioned requests carry Cache-Control: no-cache and can see out-of-process symbol updates
// within this window without hitting Postgres on every repeated request or 304 validation.
const UNVERSIONED_TTL_MS = 30_000;

const utf8Encoder = new TextEncoder();

// An SVG can hold scripts and links. A page that shows it as a picture runs none, and these
// stop them when someone opens the address itself.
const HEADERS = {
  "Content-Type": "image/svg+xml",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  "X-Content-Type-Options": "nosniff",
};
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
const NO_CACHE_CONTROL = "no-cache";
const IMMUTABLE_HEADERS = { ...HEADERS, "Cache-Control": IMMUTABLE_CACHE_CONTROL };
const NO_CACHE_HEADERS = { ...HEADERS, "Cache-Control": NO_CACHE_CONTROL };

interface EncodedSymbol {
  version: string;
  etag: string;
  bytes: Uint8Array<ArrayBuffer>;
  immutableHeaders: Record<string, string>;
  noCacheHeaders: Record<string, string>;
  immutable304Headers: Record<string, string>;
  noCache304Headers: Record<string, string>;
}

interface UnversionedEntry {
  symbol: EncodedSymbol;
  expiresAt: number;
}

interface InFlightRead {
  promise: Promise<EncodedSymbol | undefined>;
  controller: AbortController;
  deadline: number;
  startSeq: number;
  waiters: number;
}

// Versioned set symbols are content-addressed by left(md5(svg), 8), so (name, version) -> bytes
// is immutable. Scoped per Db handle and invalidated if an in-process import updates symbols.
interface SymbolCache {
  generation: number;
  nextSeq: number;
  latestCompletedStartSeq: Map<string, number>;
  versioned: Map<string, EncodedSymbol>;
  unversioned: Map<string, UnversionedEntry>;
  inFlight: Map<string, InFlightRead>;
}
const symbolCaches = new WeakMap<Db, SymbolCache>();

function cacheFor(db: Db): SymbolCache {
  const generation = setSymbolCacheGeneration();
  let cache = symbolCaches.get(db);
  if (!cache || cache.generation !== generation) {
    cache = {
      generation,
      nextSeq: 0,
      latestCompletedStartSeq: new Map(),
      versioned: new Map(),
      unversioned: new Map(),
      inFlight: new Map(),
    };
    symbolCaches.set(db, cache);
  }
  return cache;
}

function rememberEntry<V>(entries: Map<string, V>, key: string, value: V): void {
  if (entries.has(key)) {
    entries.set(key, value);
    return;
  }
  if (entries.size >= MAX_CACHED_SYMBOLS) {
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) entries.delete(oldest);
  }
  entries.set(key, value);
}

function encodeSymbol(version: string, svg: string): EncodedSymbol {
  const etag = `"${version}"`;
  return {
    version,
    etag,
    bytes: utf8Encoder.encode(svg),
    immutableHeaders: { ...IMMUTABLE_HEADERS, ETag: etag },
    noCacheHeaders: { ...NO_CACHE_HEADERS, ETag: etag },
    immutable304Headers: { "Cache-Control": IMMUTABLE_CACHE_CONTROL, ETag: etag },
    noCache304Headers: { "Cache-Control": NO_CACHE_CONTROL, ETag: etag },
  };
}

function waitOnFlight(
  cache: SymbolCache,
  flightKey: string,
  active: InFlightRead,
  signal: AbortSignal,
  deadline: number,
): Promise<EncodedSymbol | undefined> {
  active.waiters++;
  return new Promise<EncodedSymbol | undefined>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const detach = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      active.waiters--;
    };
    const releaseIfLast = () => {
      if (active.waiters === 0) {
        if (cache.inFlight.get(flightKey) === active) cache.inFlight.delete(flightKey);
        active.controller.abort();
      }
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      detach();
      releaseIfLast();
      reject(new AbortedError());
    };
    const onTimeout = () => {
      if (settled) return;
      settled = true;
      detach();
      // Remove an expired shared flight immediately so a late waiter retries on a fresh
      // flight at active.deadline instead of waiting out Postgres cancellation grace.
      if (active.deadline < deadline && cache.inFlight.get(flightKey) === active) {
        cache.inFlight.delete(flightKey);
      }
      releaseIfLast();
      reject(new DeadlineExceeded());
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    const waitUntil = Math.min(deadline, active.deadline);
    const remaining = waitUntil - performance.now();
    if (remaining <= 0) {
      onTimeout();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    if (deadline !== active.deadline) {
      timer = setTimeout(onTimeout, Math.ceil(remaining));
    }
    active.promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        detach();
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        detach();
        reject(error);
      },
    );
  });
}

// Coalesces concurrent cold reads for the same (name, requestedVersion) into one Postgres
// query while keeping per-request abort and deadline isolation: dropping one caller does not
// cancel others, dropping the last waiter cancels the shared query cleanly, and a late waiter
// detaches at the earlier flight's deadline to retry within its own remaining budget.
async function loadSymbolShared(
  db: Db,
  name: string,
  requestedVersion: string | null,
  signal: AbortSignal,
  deadline: number,
): Promise<{ cache: SymbolCache; startSeq: number; symbol: EncodedSymbol | undefined }> {
  const flightKey = requestedVersion === null ? name : `${name}\0${requestedVersion}`;
  for (;;) {
    if (signal.aborted) throw new AbortedError();
    const now = performance.now();
    if (now >= deadline) throw new DeadlineExceeded();
    const cache = cacheFor(db);
    let entry = cache.inFlight.get(flightKey);
    const superseded =
      entry !== undefined && entry.startSeq < (cache.latestCompletedStartSeq.get(name) ?? 0);
    if (entry && (entry.deadline <= now || superseded)) {
      cache.inFlight.delete(flightKey);
      entry = undefined;
    }
    if (!entry) {
      const controller = new AbortController();
      const read = readsBefore(db, deadline, undefined, controller.signal);
      const created: InFlightRead = {
        controller,
        deadline,
        startSeq: ++cache.nextSeq,
        waiters: 0,
        promise: read((tx) => readSetSymbol(tx, name))
          .then((found) => (found ? encodeSymbol(found.version, found.svg) : undefined))
          .finally(() => {
            if (cache.inFlight.get(flightKey) === created) cache.inFlight.delete(flightKey);
          }),
      };
      // Prevent unhandled rejection if all waiters leave before Postgres finishes cancelling.
      created.promise.catch(() => {});
      cache.inFlight.set(flightKey, created);
      entry = created;
    }
    try {
      const symbol = await waitOnFlight(cache, flightKey, entry, signal, deadline);
      return { cache, startSeq: entry.startSeq, symbol };
    } catch (error) {
      if (
        isTimedOut(error) &&
        entry.deadline < deadline &&
        !signal.aborted &&
        performance.now() < deadline
      ) {
        if (cache.inFlight.get(flightKey) === entry) cache.inFlight.delete(flightKey);
        continue;
      }
      throw error;
    }
  }
}

// RFC 9110 §13.1.2: If-None-Match compares entity-tags weakly against "*" or a
// comma-separated list of quoted tags (optionally prefixed with case-sensitive "W/").
function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false;
  const trimmed = header.trim();
  if (trimmed === "*") return true;
  let i = 0;
  while (i < trimmed.length) {
    while (
      i < trimmed.length &&
      (trimmed[i] === " " || trimmed[i] === "\t" || trimmed[i] === ",")
    ) {
      i++;
    }
    if (i >= trimmed.length) break;
    if (trimmed.startsWith("W/", i)) i += 2;
    if (trimmed[i] !== '"') {
      const comma = trimmed.indexOf(",", i);
      if (comma === -1) break;
      i = comma + 1;
      continue;
    }
    const end = trimmed.indexOf('"', i + 1);
    if (end === -1) break;
    const tag = trimmed.slice(i, end + 1);
    i = end + 1;
    while (i < trimmed.length && (trimmed[i] === " " || trimmed[i] === "\t")) i++;
    if (i < trimmed.length && trimmed[i] !== ",") {
      const comma = trimmed.indexOf(",", i);
      if (comma === -1) break;
      i = comma + 1;
      continue;
    }
    if (tag === etag) return true;
  }
  return false;
}

// One reply for a symbol from the cache above or from Postgres, so both validate alike.
// The address the API gives out names the version, so what it holds never changes. The
// ETag is that version, which names the SVG's content: a 304 only ever confirms a copy of
// the same SVG, also after an import changed the symbol.
function symbolReply(request: Request, symbol: EncodedSymbol, current: boolean): Answer {
  if (matchesIfNoneMatch(request.headers.get("If-None-Match"), symbol.etag)) {
    return {
      response: new Response(null, {
        status: 304,
        headers: current ? symbol.immutable304Headers : symbol.noCache304Headers,
      }),
      late: false,
    };
  }
  return {
    response: new Response(request.method === "HEAD" ? null : symbol.bytes, {
      headers: current ? symbol.immutableHeaders : symbol.noCacheHeaders,
    }),
    late: false,
  };
}

export async function answerSetSymbol(db: Db, request: Request, file: string): Promise<Answer> {
  if (request.signal.aborted) return clientLeft();
  const name = /^([a-z0-9_]+)\.svg$/.exec(file)?.[1];
  if (name === undefined) {
    return refuse({ refusal: "not-found", message: "We have no such set symbol." });
  }
  const requestedVersion = request.url.includes("?")
    ? new URL(request.url).searchParams.get("v")
    : null;
  const cache = cacheFor(db);
  if (requestedVersion !== null) {
    const cached = cache.versioned.get(`${name}\0${requestedVersion}`);
    if (cached !== undefined) return symbolReply(request, cached, true);
  } else {
    const cached = cache.unversioned.get(name);
    if (cached !== undefined) {
      if (performance.now() < cached.expiresAt) return symbolReply(request, cached.symbol, false);
      cache.unversioned.delete(name);
    }
  }
  const deadline = performance.now() + TIME_LIMIT_MS;
  let loaded: { cache: SymbolCache; startSeq: number; symbol: EncodedSymbol | undefined };
  try {
    loaded = await loadSymbolShared(db, name, requestedVersion, request.signal, deadline);
  } catch (error) {
    if (isAborted(error)) return clientLeft();
    if (!isTimedOut(error)) throw error;
    return refuse(
      {
        refusal: "timed-out",
        message: "The set symbol took too long to load. Try again in a second.",
        retryAfterSeconds: BUSY_SECONDS,
      },
      true,
    );
  }
  const { cache: loadedCache, startSeq, symbol } = loaded;
  if (!symbol) return refuse({ refusal: "not-found", message: "We have no such set symbol." });
  rememberEntry(loadedCache.versioned, `${name}\0${symbol.version}`, symbol);
  const newestSeq = loadedCache.latestCompletedStartSeq.get(name) ?? 0;
  if (startSeq >= newestSeq) {
    rememberEntry(loadedCache.latestCompletedStartSeq, name, startSeq);
    const pendingUnversioned = loadedCache.inFlight.get(name);
    if (pendingUnversioned !== undefined && pendingUnversioned.startSeq < startSeq) {
      loadedCache.inFlight.delete(name);
    }
    if (requestedVersion === null) {
      rememberEntry(loadedCache.unversioned, name, {
        symbol,
        expiresAt: performance.now() + UNVERSIONED_TTL_MS,
      });
    } else {
      const cachedUnversioned = loadedCache.unversioned.get(name);
      if (cachedUnversioned !== undefined && cachedUnversioned.symbol.version !== symbol.version) {
        loadedCache.unversioned.delete(name);
      }
    }
  }
  return symbolReply(request, symbol, requestedVersion === symbol.version);
}
