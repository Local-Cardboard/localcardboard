import type { NextRequest } from "next/server";
import { headersForApi } from "../../../uncompressed";

const FILE_NAME = /^[a-z0-9_]+\.svg$/;
const VERSION = /^[a-zA-Z0-9_-]{1,64}$/;
// All ~340 Magic set symbols total ~669 KB; cap both entry count and single-SVG size.
const MAX_CACHED_SYMBOLS = 1_024;
const MAX_SVG_BYTES = 256 * 1024;

// Same safety headers as the API: scripts and links never run if someone opens the URL directly.
const SVG_HEADERS = {
  "Content-Type": "image/svg+xml",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  "X-Content-Type-Options": "nosniff",
};
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
const NO_STORE = { "Cache-Control": "no-store" };

type CachedSymbol = {
  body: string;
  etag: string;
};

// Bounded LRU cache for versioned immutable SVGs, keyed by (origin, file, version).
const cache = new Map<string, CachedSymbol>();

function getCached(key: string): CachedSymbol | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function remember(key: string, value: CachedSymbol): void {
  if (cache.has(key)) cache.delete(key);
  else if (cache.size >= MAX_CACHED_SYMBOLS) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

// RFC 9110 §13.1.2: If-None-Match compares entity-tags weakly against "*" or a
// comma-separated list of quoted tags (optionally prefixed with case-sensitive "W/").
function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false;
  const trimmed = header.trim();
  if (trimmed === "*") return true;
  const target = etag.startsWith("W/") ? etag.slice(2) : etag;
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
    if (tag === target) return true;
  }
  return false;
}

function respondSvg(
  request: NextRequest,
  body: string | null,
  etag: string | null,
  immutable: boolean,
): Response {
  const cacheControl = immutable ? IMMUTABLE_CACHE_CONTROL : "no-cache";
  const headers: Record<string, string> = {
    ...SVG_HEADERS,
    "Cache-Control": cacheControl,
    ...(etag && { ETag: etag }),
  };
  if (etag && matchesIfNoneMatch(request.headers.get("If-None-Match"), etag)) {
    return new Response(null, {
      status: 304,
      headers: { "Cache-Control": cacheControl, ETag: etag },
    });
  }
  return new Response(request.method === "HEAD" ? null : body, { status: 200, headers });
}

function plain(
  request: NextRequest,
  status: number,
  text: string,
  extra?: Record<string, string>,
): Response {
  return new Response(request.method === "HEAD" ? null : text, {
    status,
    headers: { ...NO_STORE, ...extra },
  });
}

async function handle(
  request: NextRequest,
  context: { params: Promise<{ file: string }> },
): Promise<Response> {
  const { file } = await context.params;
  if (!FILE_NAME.test(file)) return plain(request, 404, "Not Found");

  const origin = process.env.API_BASE_URL?.trim();
  const url = origin ? URL.parse(`/api/set-symbols/${file}`, origin) : null;
  if (!origin || !url) return plain(request, 503, "Set symbols are unavailable");

  const version = request.nextUrl.searchParams.get("v");
  const cacheKey = version && VERSION.test(version) ? `${origin}\0${file}\0${version}` : undefined;
  if (cacheKey) {
    const cached = getCached(cacheKey);
    if (cached) return respondSvg(request, cached.body, cached.etag, true);
  }

  if (version !== null) url.searchParams.set("v", version);

  const ifNoneMatch = request.headers.get("If-None-Match");
  const headers: Record<string, string> = {
    ...headersForApi(origin),
    ...(ifNoneMatch && { "If-None-Match": ifNoneMatch }),
  };

  const timeout = AbortSignal.timeout(8000);
  let upstream: Response;
  try {
    upstream = await fetch(url, {
      method: request.method === "HEAD" ? "HEAD" : "GET",
      cache: "no-store",
      headers,
      signal: AbortSignal.any([request.signal, timeout]),
    });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    const timedOut =
      timeout.aborted || (error instanceof DOMException && error.name === "TimeoutError");
    return plain(
      request,
      timedOut ? 504 : 502,
      timedOut ? "Set symbol timed out" : "Set symbols are unavailable",
    );
  }

  if (upstream.status === 304) {
    await upstream.body?.cancel().catch(() => {});
    const outHeaders: Record<string, string> = {};
    const cc = upstream.headers.get("Cache-Control");
    const etag = upstream.headers.get("ETag");
    if (cc) outHeaders["Cache-Control"] = cc;
    if (etag) outHeaders.ETag = etag;
    return new Response(null, { status: 304, headers: outHeaders });
  }

  if (upstream.status === 404) {
    await upstream.body?.cancel().catch(() => {});
    return plain(request, 404, "Not Found");
  }

  if (upstream.status === 503) {
    await upstream.body?.cancel().catch(() => {});
    const retryAfter = upstream.headers.get("Retry-After");
    return plain(
      request,
      503,
      "Set symbols are unavailable",
      retryAfter ? { "Retry-After": retryAfter } : undefined,
    );
  }

  if (!upstream.ok) {
    await upstream.body?.cancel().catch(() => {});
    return plain(request, 502, "Set symbols are unavailable");
  }

  const contentType = upstream.headers.get("Content-Type") ?? "";
  if (!contentType.toLowerCase().startsWith("image/svg+xml")) {
    await upstream.body?.cancel().catch(() => {});
    return plain(request, 502, "Set symbols are unavailable");
  }

  const etag = upstream.headers.get("ETag");
  const cacheControl = upstream.headers.get("Cache-Control") ?? "";
  const isImmutable = cacheControl
    .split(",")
    .some((directive) => directive.trim().toLowerCase() === "immutable");
  const immutable = Boolean(cacheKey) && isImmutable;

  if (request.method === "HEAD") {
    await upstream.body?.cancel().catch(() => {});
    return respondSvg(request, null, etag, immutable);
  }

  let body: string;
  try {
    body = await upstream.text();
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    const timedOut =
      timeout.aborted || (error instanceof DOMException && error.name === "TimeoutError");
    return plain(
      request,
      timedOut ? 504 : 502,
      timedOut ? "Set symbol timed out" : "Set symbols are unavailable",
    );
  }

  if (cacheKey && immutable && etag && Buffer.byteLength(body) <= MAX_SVG_BYTES) {
    remember(cacheKey, { body, etag });
  }

  return respondSvg(request, body, etag, immutable);
}

export const GET = handle;
export const HEAD = handle;
