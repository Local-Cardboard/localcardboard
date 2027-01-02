import { isAborted, isTimedOut, readsBefore, type Db } from "@/db/query";
import { readSetSymbol, setSymbolCacheGeneration } from "@/db/set-symbols";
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
interface SymbolCache {
  generation: number;
  entries: Map<string, EncodedSymbol>;
}
const symbolCaches = new WeakMap<Db, SymbolCache>();

function cacheFor(db: Db): SymbolCache {
  const generation = setSymbolCacheGeneration();
  let cache = symbolCaches.get(db);
  if (!cache || cache.generation !== generation) {
    cache = { generation, entries: new Map() };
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
    const cached = cache.entries.get(`${name}\0${requestedVersion}`);
    if (cached !== undefined) return symbolReply(request, cached, true);
  }
  let symbol: Awaited<ReturnType<typeof readSetSymbol>>;
  try {
    const read = readsBefore(db, performance.now() + TIME_LIMIT_MS, undefined, request.signal);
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
