import { isTimedOut, readsBefore, type Db } from "@/db/query";
import { readSetSymbol } from "@/db/set-symbols";
import { BUSY_SECONDS, refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";

const TIME_LIMIT_MS = 1_000;

// An SVG can hold scripts and links. A page that shows it as a picture runs none, and these
// stop them when someone opens the address itself.
const HEADERS = {
  "Content-Type": "image/svg+xml",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  "X-Content-Type-Options": "nosniff",
};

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

export async function answerSetSymbol(db: Db, request: Request, file: string): Promise<Answer> {
  const name = /^([a-z0-9_]+)\.svg$/.exec(file)?.[1];
  let symbol: Awaited<ReturnType<typeof readSetSymbol>>;
  try {
    const read = readsBefore(db, performance.now() + TIME_LIMIT_MS);
    symbol = name === undefined ? undefined : await read((tx) => readSetSymbol(tx, name));
  } catch (error) {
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
  // The address the API gives out names the version, so what it holds never changes.
  const current = new URL(request.url).searchParams.get("v") === symbol.version;
  const cacheControl = current ? "public, max-age=31536000, immutable" : "no-cache";
  const etag = `"${symbol.version}"`;
  if (
    (request.method === "GET" || request.method === "HEAD") &&
    matchesIfNoneMatch(request.headers.get("If-None-Match"), etag)
  ) {
    return {
      response: new Response(null, {
        status: 304,
        headers: { "Cache-Control": cacheControl, ETag: etag },
      }),
      late: false,
    };
  }
  const headers = {
    ...HEADERS,
    "Cache-Control": cacheControl,
    ETag: etag,
  };
  return {
    response: new Response(request.method === "HEAD" ? null : symbol.svg, { headers }),
    late: false,
  };
}
