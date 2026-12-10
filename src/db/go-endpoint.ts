import { recordShopClick } from "@/db/clicks";
import { isTimedOut, readsBefore, type Db } from "@/db/query";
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
  const read = readsBefore(db, performance.now() + timeLimitMs);
  let website: string | undefined;
  try {
    website = await read((tx) => countedShopWebsite(tx, slug));
  } catch (error) {
    if (!isTimedOut(error)) throw error;
    return refused(503, "finding the shop took too long, try again", true);
  }
  if (website === undefined) return refused(404, "shop takes the slug of a listed shop", false);
  if (isClick(request)) {
    const page = asked.get("from") ?? undefined;
    const scryfallId = asked.get("printing") ?? undefined;
    await read((tx) => recordShopClick(tx, { slug, page, scryfallId })).catch(() => undefined);
  }
  return {
    response: new Response(null, { status: 302, headers: { ...NOT_KEPT, Location: website } }),
    late: false,
  };
}

function isClick({ method, headers }: Request): boolean {
  const prefetch =
    headers.get("Sec-Purpose")?.includes("prefetch") ||
    headers.get("Purpose") === "prefetch" ||
    headers.has("Next-Router-Prefetch");
  return method === "GET" && !prefetch && !isCrawler(headers.get("User-Agent"));
}
