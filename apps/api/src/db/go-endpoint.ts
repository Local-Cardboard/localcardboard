import { recordShopClick } from "@/db/clicks";
import { isAborted, isTimedOut, readsBefore, writeBefore, type Db } from "@/db/query";
import type { ClickPage } from "@/db/schema";
import { countedShopWebsite } from "@/db/shops";
import { isCrawler } from "@/lib/crawler";
import { clientLeft, refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";

const TIME_LIMIT_MS = 1_000;
const NOT_KEPT = { "Cache-Control": "no-store" };

// A complete shop link: the page the player clicks on, and the printing they looked at
// there when the page shows one.
export function goPath(slug: string, from: ClickPage, printing?: string): string {
  const link = `/api/go?shop=${encodeURIComponent(slug)}&from=${from}`;
  return printing ? `${link}&printing=${printing}` : link;
}

const notListed = () =>
  refuse({
    refusal: "not-found",
    message: "No listed shop has this slug. Refresh the shop list or the page the link came from.",
  });

export async function answerGo(
  db: Db,
  request: Request,
  { timeLimitMs = TIME_LIMIT_MS }: { timeLimitMs?: number } = {},
): Promise<Answer> {
  const asked = new URL(request.url).searchParams;
  const slug = asked.get("shop") ?? "";
  // Postgres refuses text with a NUL byte, and no listed shop's slug has one.
  if (slug.includes("\0")) return notListed();
  if (request.signal.aborted) return clientLeft();
  const deadline = performance.now() + timeLimitMs;
  let website: string | undefined;
  try {
    website = await readsBefore(
      db,
      deadline,
      undefined,
      request.signal,
    )((tx) => countedShopWebsite(tx, slug), { single: true });
  } catch (error) {
    if (isAborted(error)) return clientLeft();
    if (!isTimedOut(error)) throw error;
    return refuse(
      { refusal: "timed-out", message: "Finding the shop took too long. Try the link again." },
      true,
    );
  }
  if (website === undefined) return notListed();
  const headers = { ...NOT_KEPT, Location: new URL(website).href };
  const response = new Response(null, { status: 302, headers });
  if (!isClick(request)) return { response, late: false };
  const page = asked.get("from") ?? undefined;
  const scryfallId = asked.get("printing") ?? undefined;
  const click = (tx: Db) => recordShopClick(tx, { slug, page, scryfallId });
  // The player still goes to the shop when the click can't be stored, or the shop went off
  // the list after the lookup. The log counts a click Postgres didn't confirm as lost.
  const stored = await writeBefore(db, deadline, click).catch(() => false);
  return stored ? { response, late: false } : { response, late: false, clickLost: true };
}

function isClick({ method, headers }: Request): boolean {
  const prefetch =
    headers.get("Sec-Purpose")?.toLowerCase().includes("prefetch") ||
    headers.get("Purpose")?.trim().toLowerCase() === "prefetch" ||
    headers.has("Next-Router-Prefetch");
  // A Next.js <Link> first fetches the link with "RSC: 1". The shop's own site refuses
  // that fetch, so the browser then loads the link in full. Only that load is counted.
  const routerFetch = headers.has("RSC");
  return method === "GET" && !prefetch && !routerFetch && !isCrawler(headers.get("User-Agent"));
}
