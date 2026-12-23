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
  const headers = {
    ...HEADERS,
    "Cache-Control": current ? "public, max-age=31536000, immutable" : "no-cache",
  };
  return { response: new Response(symbol.svg, { headers }), late: false };
}
