import { sql } from "drizzle-orm";
import { isDistance, isOnEarth, type Area } from "@/db/geography";
import { goPath } from "@/db/go-endpoint";
import { rows, type Db } from "@/db/query";
import { countedShopDetailsJson, readShopDetails, type ShopDetails } from "@/db/shops";
import { stockArrivals, type NoStockYet } from "@/db/stock";
import type { Answer } from "@/lib/request-log";
import { eventsThisWeek, openAt, type DatedEvent } from "@/lib/schedule";

const NOT_KEPT = { "Cache-Control": "no-store" };

const BAD_PLACE =
  "place takes a latitude from -90 to 90 and a longitude from -180 to 180, such as 36.154,-95.9928";
const BAD_MILES = "miles takes a distance above 0, such as 8";

type AnsweredShop = ShopDetails &
  NoStockYet & {
    goPath: string;
    openNow: ReturnType<typeof openAt>;
    eventsThisWeek: DatedEvent[];
  };

type ShopsResponse = { shops: AnsweredShop[] } | { error: string };

const answer = (body: ShopsResponse, status = 200): Answer => ({
  response: Response.json(body, { status, headers: NOT_KEPT }),
  late: false,
});

// `now` is the moment of the request. Each shop is judged open or closed at it, and its
// weekly events are dated from it, both in the shop's own time zone.
export async function answerShops(db: Db, request: Request, now: Date): Promise<Answer> {
  const asked = askedArea(new URL(request.url).searchParams);
  if ("error" in asked) return answer(asked, 400);
  const [found] = await rows<{ shops: string; arrivals: string }>(
    db,
    sql`SELECT ${countedShopDetailsJson(asked)} AS shops, ${stockArrivals.json} AS arrivals`,
  );
  const shops = stockArrivals.mark(found!.arrivals, readShopDetails(found!.shops));
  return answer({ shops: shops.map((details) => answered(details, now)) });
}

function answered(details: ShopDetails & NoStockYet, now: Date): AnsweredShop {
  const { timeZone, hours, weeklyEvents } = details;
  const schedule = { timeZone, hours: hours ?? undefined, weeklyEvents };
  return {
    ...details,
    goPath: goPath(details.slug),
    openNow: openAt(schedule, now),
    eventsThisWeek: eventsThisWeek(schedule, now),
  };
}

function askedArea(search: URLSearchParams): { area?: Area } | { error: string } {
  const place = search.get("place");
  const miles = search.get("miles");
  if (place === null && miles === null) return {};
  const parts = (place ?? "").split(",").map((part) => (part.trim() === "" ? NaN : Number(part)));
  const [lat = NaN, lng = NaN] = parts;
  if (parts.length !== 2 || !isOnEarth({ lat, lng })) return { error: BAD_PLACE };
  const distance = Number(miles ?? "");
  if (!isDistance(distance)) return { error: BAD_MILES };
  return { area: { place: { lat, lng }, miles: distance } };
}
