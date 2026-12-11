import { recordShopClick } from "@/db/clicks";
import { isTimedOut, readsBefore, writeBefore, type Db } from "@/db/query";
import { countedShopWebsite } from "@/db/shops";
import { isCrawler } from "@/lib/crawler";
import type { Answer } from "@/lib/request-log";

const TIME_LIMIT_MS = 1_000;
const NOT_KEPT = { "Cache-Control": "no-store" };

export const goPath = (slug: string): string => `/api/go?${new URLSearchParams({ shop: slug })}`;

const refused = (status: number, error: string, late: boolean): Answer => ({
  response: Response.json({ error }, { status, headers: NOT_KEPT }),
  late,
});

export async function answerGo(
  db: Db,
  request: Request,
  { timeLimitMs = TIME_LIMIT_MS }: { timeLimitMs?: number } = {},
): Promise<Answer> {
  const asked = new URL(request.url).searchParams;
  const slug = asked.get("shop") ?? "";
  // Postgres refuses text with a NUL byte, and no listed shop's slug has one.
  if (slug.includes("\0")) return refused(404, "shop takes the slug of a listed shop", false);
  const deadline = performance.now() + timeLimitMs;
  let website: string | undefined;
  try {
    website = await readsBefore(db, deadline)((tx) => countedShopWebsite(tx, slug));
  } catch (error) {
    if (!isTimedOut(error)) throw error;
    return refused(503, "finding the shop took too long, try again", true);
  }
  if (website === undefined) return refused(404, "shop takes the slug of a listed shop", false);
  const headers = { ...NOT_KEPT, Location: new URL(website).href };
  const response = new Response(null, { status: 302, headers });
  if (!isClick(request)) return { response, late: false };
  const page = asked.get("from") ?? undefined;
  const scryfallId = asked.get("printing") ?? undefined;
  const click = (tx: Db) => recordShopClick(tx, { slug, page, scryfallId });
  // The player still goes to the shop when the click can't be stored, or the shop went off
  // the list after the lookup. The log counts it.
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
