import { recordShopClickWithWebsite } from "@/db/clicks";
import { DeadlineExceeded, isTimedOut, readsBefore, writeBefore, type Db } from "@/db/query";
import type { ClickPage } from "@/db/schema";
import { countedShopWebsite } from "@/db/shops";
import { isCrawler } from "@/lib/crawler";
import { refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";

const TIME_LIMIT_MS = 1_000;
const FALLBACK_RESERVE_MS = 200;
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

const timedOut = () =>
  refuse(
    { refusal: "timed-out", message: "Finding the shop took too long. Try the link again." },
    true,
  );

const redirect = (website: string, clickLost?: true): Answer => ({
  response: new Response(null, {
    status: 302,
    headers: { ...NOT_KEPT, Location: new URL(website).href },
  }),
  late: false,
  ...(clickLost && { clickLost }),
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
  const deadline = performance.now() + timeLimitMs;
  if (!isClick(request)) {
    let website: string | undefined;
    try {
      website = await readsBefore(db, deadline)((tx) => countedShopWebsite(tx, slug));
    } catch (error) {
      if (!isTimedOut(error)) throw error;
      return timedOut();
    }
    return website === undefined ? notListed() : redirect(website);
  }
  const page = asked.get("from") ?? undefined;
  const scryfallId = asked.get("printing") ?? undefined;
  // Combine lookup and click insert into one CTE so a normal click takes one transaction.
  // Reserve a slice of the time limit for a read-only lookup if shop_click is locked or
  // fails, so the player still reaches the shop and the log records clickLost.
  const writeDeadline =
    timeLimitMs > FALLBACK_RESERVE_MS ? deadline - FALLBACK_RESERVE_MS : deadline;
  try {
    const found = await writeBefore(db, writeDeadline, (tx) =>
      recordShopClickWithWebsite(tx, { slug, page, scryfallId }),
    );
    if (found === undefined) return notListed();
    return redirect(found.website, found.stored ? undefined : true);
  } catch (error) {
    if (error instanceof DeadlineExceeded) return timedOut();
    let website: string | undefined;
    try {
      website = await readsBefore(db, deadline)((tx) => countedShopWebsite(tx, slug));
    } catch (readError) {
      if (!isTimedOut(readError)) throw readError;
      return timedOut();
    }
    return website === undefined ? notListed() : redirect(website, true);
  }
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
