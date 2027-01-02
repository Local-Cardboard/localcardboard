import {
  AbortedError,
  DeadlineExceeded,
  isAborted,
  isTimedOut,
  readsBefore,
  type Db,
} from "@/db/query";
import { readAllSetSymbols, readSetSymbol, setSymbolCacheGeneration } from "@/db/set-symbols";
import { BUSY_SECONDS, clientLeft, refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";

const TIME_LIMIT_MS = 1_000;
// All ~340 Magic set symbols total ~669 KB; cap entries so memory stays bounded.
const MAX_CACHED_SYMBOLS = 1_024;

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

// Versioned set symbols are content-addressed by left(md5(svg), 8), so (name, version) -> bytes
// is immutable. Scoped per Db handle and invalidated if an in-process import updates symbols.
// The first cold versioned miss coalesces concurrent callers into one bounded table preload
// (~340 rows, ~669 KB total) so multi-set pages avoid N queued single-row lookups.
interface SymbolPreload {
  controller: AbortController;
  deadline: number;
  waiters: number;
  rows: Promise<Map<string, EncodedSymbol>>;
}

interface SymbolCache {
  generation: number;
  entries: Map<string, EncodedSymbol>;
  preloaded: boolean;
  preloading: SymbolPreload | undefined;
}
const symbolCaches = new WeakMap<Db, SymbolCache>();

function cacheFor(db: Db): SymbolCache {
  const generation = setSymbolCacheGeneration();
  let cache = symbolCaches.get(db);
  if (!cache || cache.generation !== generation) {
    cache = { generation, entries: new Map(), preloaded: false, preloading: undefined };
    symbolCaches.set(db, cache);
  }
  return cache;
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

function rememberSymbol(cache: SymbolCache, key: string, symbol: EncodedSymbol): void {
  if (cache.generation !== setSymbolCacheGeneration()) return;
  if (cache.entries.has(key)) return;
  if (cache.entries.size >= MAX_CACHED_SYMBOLS) {
    const oldest = cache.entries.keys().next().value;
    if (oldest !== undefined) cache.entries.delete(oldest);
  }
  cache.entries.set(key, symbol);
}

function startPreload(
  db: Db,
  cache: SymbolCache,
  deadline: number,
): { preload: SymbolPreload; started: boolean } {
  if (
    cache.preloading &&
    !cache.preloading.controller.signal.aborted &&
    cache.preloading.deadline > performance.now()
  ) {
    return { preload: cache.preloading, started: false };
  }
  const controller = new AbortController();
  const read = readsBefore(db, deadline, undefined, controller.signal);
  const rows = read((tx) => readAllSetSymbols(tx, MAX_CACHED_SYMBOLS))
    .then((loaded) => {
      const byName = new Map<string, EncodedSymbol>();
      const stillCurrent = cache.generation === setSymbolCacheGeneration();
      for (const row of loaded) {
        const encoded = encodeSymbol(row.version, row.svg);
        byName.set(row.name, encoded);
        if (stillCurrent) {
          rememberSymbol(cache, `${row.name}\0${encoded.version}`, encoded);
        }
      }
      if (stillCurrent && loaded.length > 0 && cache.generation === setSymbolCacheGeneration()) {
        cache.preloaded = true;
      }
      return byName;
    })
    .finally(() => {
      if (cache.preloading === preload) cache.preloading = undefined;
    });
  // Keep an all-aborted preload from surfacing an unhandled rejection after every caller left.
  rows.catch(() => {});
  const preload: SymbolPreload = { controller, deadline, waiters: 0, rows };
  cache.preloading = preload;
  return { preload, started: true };
}

// Follow a shared preload for one caller. If this caller leaves or hits its own deadline while
// siblings remain, only this caller stops waiting; when the last caller leaves, cancel Postgres.
// Late callers also detach at `preload.deadline` so they fall through immediately instead of
// waiting out Postgres's 250 ms direct-read cancellation grace.
function followPreload(
  cache: SymbolCache,
  preload: SymbolPreload,
  signal: AbortSignal,
  deadline: number,
): Promise<Map<string, EncodedSymbol>> {
  const waitUntil = Math.min(deadline, preload.deadline);
  const left = waitUntil - performance.now();
  if (signal.aborted || left <= 0) {
    if (!signal.aborted && preload.deadline <= performance.now() && cache.preloading === preload) {
      cache.preloading = undefined;
    }
    if (preload.waiters === 0) {
      if (cache.preloading === preload) cache.preloading = undefined;
      preload.controller.abort();
    }
    return Promise.reject(signal.aborted ? new AbortedError() : new DeadlineExceeded());
  }
  preload.waiters++;
  return new Promise<Map<string, EncodedSymbol>>((resolve, reject) => {
    let settled = false;
    const leave = (preloadExpired: boolean) => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      if (preloadExpired && cache.preloading === preload) {
        cache.preloading = undefined;
      }
      if (--preload.waiters === 0) {
        if (cache.preloading === preload) cache.preloading = undefined;
        preload.controller.abort();
      }
      return true;
    };
    const onAbort = () => {
      if (leave(false)) reject(new AbortedError());
    };
    const timer = setTimeout(() => {
      if (leave(preload.deadline <= deadline)) reject(new DeadlineExceeded());
    }, Math.ceil(left));
    signal.addEventListener("abort", onAbort, { once: true });
    preload.rows.then(
      (byName) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        preload.waiters--;
        resolve(byName);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        preload.waiters--;
        reject(error);
      },
    );
  });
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
  const deadline = performance.now() + TIME_LIMIT_MS;
  const requestedVersion = request.url.includes("?")
    ? new URL(request.url).searchParams.get("v")
    : null;
  let cache = cacheFor(db);
  if (requestedVersion !== null) {
    const cached = cache.entries.get(`${name}\0${requestedVersion}`);
    if (cached !== undefined) return symbolReply(request, cached, true);
    if (!cache.preloaded) {
      const { preload, started } = startPreload(db, cache, deadline);
      try {
        const loaded = await followPreload(cache, preload, request.signal, deadline);
        const found = loaded.get(name);
        if (found !== undefined && found.version === requestedVersion) {
          return symbolReply(request, found, true);
        }
        // Only the caller that started this preload is guaranteed its Postgres snapshot began
        // after arrival; joined callers with a mismatched ?v= or missing row fall through to a
        // fresh single-row read so an external import committed mid-preload is never hidden.
        if (started) {
          if (found !== undefined) {
            return symbolReply(request, found, false);
          }
          if (loaded.size < MAX_CACHED_SYMBOLS) {
            return refuse({ refusal: "not-found", message: "We have no such set symbol." });
          }
        }
      } catch (error) {
        if (request.signal.aborted) return clientLeft();
        if (!isAborted(error)) {
          if (!isTimedOut(error)) throw error;
          if (performance.now() >= deadline) {
            return refuse(
              {
                refusal: "timed-out",
                message: "The set symbol took too long to load. Try again in a second.",
                retryAfterSeconds: BUSY_SECONDS,
              },
              true,
            );
          }
        }
      }
      // Recheck the current generation's cache before falling back to a single-row read in
      // case another request populated this exact version while we waited on an expiring preload.
      cache = cacheFor(db);
      const hit = cache.entries.get(`${name}\0${requestedVersion}`);
      if (hit !== undefined) return symbolReply(request, hit, true);
    }
  }
  let symbol: Awaited<ReturnType<typeof readSetSymbol>>;
  try {
    const read = readsBefore(db, deadline, undefined, request.signal);
    symbol = await read((tx) => readSetSymbol(tx, name));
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
  if (!symbol) return refuse({ refusal: "not-found", message: "We have no such set symbol." });
  const encoded = encodeSymbol(symbol.version, symbol.svg);
  rememberSymbol(cache, `${name}\0${encoded.version}`, encoded);
  return symbolReply(request, encoded, requestedVersion === encoded.version);
}
