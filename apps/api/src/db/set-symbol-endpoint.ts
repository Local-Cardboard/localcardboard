import { isAborted, isTimedOut, readsBefore, type Db } from "@/db/query";
import { readSetSymbol, setSymbolCacheGeneration } from "@/db/set-symbols";
import { BUSY_SECONDS, clientLeft, refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";

const TIME_LIMIT_MS = 1_000;
// All ~340 Magic set symbols total ~669 KB; cap entries so memory stays bounded.
const MAX_CACHED_SYMBOLS = 1_024;

// An SVG can hold scripts and links. A page that shows it as a picture runs none, and these
// stop them when someone opens the address itself.
const HEADERS = {
  "Content-Type": "image/svg+xml",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  "X-Content-Type-Options": "nosniff",
};
const IMMUTABLE_HEADERS = { ...HEADERS, "Cache-Control": "public, max-age=31536000, immutable" };
const NO_CACHE_HEADERS = { ...HEADERS, "Cache-Control": "no-cache" };

// Versioned set symbols are content-addressed by left(md5(svg), 8), so (name, version) -> svg
// is immutable. Scoped per Db handle and invalidated if an in-process import updates symbols.
interface SymbolCache {
  generation: number;
  entries: Map<string, string>;
}
const symbolCaches = new WeakMap<Db, SymbolCache>();

function cacheFor(db: Db): Map<string, string> {
  const generation = setSymbolCacheGeneration();
  let cache = symbolCaches.get(db);
  if (!cache || cache.generation !== generation) {
    cache = { generation, entries: new Map() };
    symbolCaches.set(db, cache);
  }
  return cache.entries;
}

function rememberSymbol(cache: Map<string, string>, key: string, svg: string): void {
  if (cache.has(key)) return;
  if (cache.size >= MAX_CACHED_SYMBOLS) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, svg);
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
function symbolReply(request: Request, version: string, svg: string, current: boolean): Answer {
  const etag = `"${version}"`;
  const headers = { ...(current ? IMMUTABLE_HEADERS : NO_CACHE_HEADERS), ETag: etag };
  if (
    (request.method === "GET" || request.method === "HEAD") &&
    matchesIfNoneMatch(request.headers.get("If-None-Match"), etag)
  ) {
    return {
      response: new Response(null, {
        status: 304,
        headers: { "Cache-Control": headers["Cache-Control"], ETag: etag },
      }),
      late: false,
    };
  }
  return {
    response: new Response(request.method === "HEAD" ? null : svg, { headers }),
    late: false,
  };
}

export async function answerSetSymbol(db: Db, request: Request, file: string): Promise<Answer> {
  if (request.signal.aborted) return clientLeft();
  const name = /^([a-z0-9_]+)\.svg$/.exec(file)?.[1];
  if (name === undefined) {
    return refuse({ refusal: "not-found", message: "We have no such set symbol." });
  }
  const requestedVersion = new URL(request.url).searchParams.get("v");
  const cache = cacheFor(db);
  if (requestedVersion !== null) {
    const cached = cache.get(`${name}\0${requestedVersion}`);
    if (cached !== undefined) return symbolReply(request, requestedVersion, cached, true);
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
  rememberSymbol(cache, `${name}\0${symbol.version}`, symbol.svg);
  return symbolReply(request, symbol.version, symbol.svg, requestedVersion === symbol.version);
}
