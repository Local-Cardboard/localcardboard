import { sql } from "drizzle-orm";
import { geodesicMetres, METRES_PER_MILE, milesFromMetres, type Area } from "@/db/geography";
import { goPath } from "@/db/go-endpoint";
import { isAborted, isTimedOut, readsBefore, rows, type Db } from "@/db/query";
import { isCacheableDb, readShopsFreshness, responseCacheFor } from "@/db/response-cache";
import { countedShopDetailsJson, readShopDetails, type ShopDetails } from "@/db/shops";
import { madeUpShops, stockArrivals, type NoStockYet } from "@/db/stock";
import type { ListedShop } from "@/lib/contract";
import { moneyFromCents } from "@/lib/money";
import { BUSY_SECONDS, clientLeft, refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";
import { eventsThisWeek, openAt } from "@/lib/schedule";
import { readUrlArea } from "@/lib/search-area";
import type { WeeklyEventEntry } from "@/lib/shop-file";

const TIME_LIMIT_MS = 1_000;
const NOT_KEPT = { "Cache-Control": "no-store" };
const SHOPS_TIMED_OUT = {
  refusal: "timed-out",
  message: "The shop list took too long to load. Try again in a second.",
  retryAfterSeconds: BUSY_SECONDS,
} as const;

const BAD_AREA = {
  place:
    "place takes a latitude from -90 to 90 and a longitude from -180 to 180, such as 36.154,-95.9928",
  miles: "miles takes a distance above 0, such as 8",
};

type Marked = ShopDetails & NoStockYet & { madeUpStock?: true };

// Always reads listed shops without PostGIS ST_DWithin/ST_Distance so every request sees
// immediate DB writes while avoiding spatial_ref_sys setup and geodesic SQL overhead.
const SHOPS_QUERY = sql`SELECT ${countedShopDetailsJson()} AS shops,
  ${stockArrivals.json} AS arrivals, ${madeUpShops.json} AS "madeUp"`;

function filterByArea(shops: ShopDetails[], area: Area): ShopDetails[] {
  const maxMetres = area.miles * METRES_PER_MILE;
  const inside: ShopDetails[] = [];
  for (const details of shops) {
    const distanceMetres = geodesicMetres(details.location, area.place);
    if (distanceMetres <= maxMetres) {
      inside.push({ ...details, distanceMiles: milesFromMetres(distanceMetres) });
    }
  }
  inside.sort(
    (a, b) =>
      a.distanceMiles! - b.distanceMiles! || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0),
  );
  return inside;
}

async function loadShopsBody(
  db: Db,
  area: Area | undefined,
  now: Date,
  deadline: number,
  signal: AbortSignal,
): Promise<{ ok: true; shops: ListedShop[] }> {
  const read = readsBefore(db, deadline, undefined, signal);
  const [found] = await read((tx) =>
    rows<{ shops: string; arrivals: string; madeUp: string }>(tx, SHOPS_QUERY),
  );
  const allDetails = readShopDetails(found!.shops);
  const matched = area ? filterByArea(allDetails, area) : allDetails;
  const reported = stockArrivals.mark(found!.arrivals, matched);
  const shops = madeUpShops.mark(found!.madeUp, reported);
  return { ok: true, shops: shops.map((details) => answered(details, now)) };
}

// `now` is the moment of the request. Each shop is judged open or closed at it, and its
// weekly events are dated from it, both in the shop's own time zone.
export async function answerShops(
  db: Db,
  request: Request,
  now: Date,
  { timeLimitMs = TIME_LIMIT_MS }: { timeLimitMs?: number } = {},
): Promise<Answer> {
  const asked = readUrlArea(new URL(request.url).searchParams);
  if ("invalid" in asked) {
    return refuse({ refusal: "bad-request", message: BAD_AREA[asked.invalid] });
  }
  if (request.signal.aborted) return clientLeft();
  const deadline = performance.now() + timeLimitMs;
  try {
    if (timeLimitMs > 0 && isCacheableDb(db)) {
      const freshness = await readShopsFreshness(db, deadline, request.signal);
      if (freshness !== null) {
        const minuteBucket = Math.floor(now.getTime() / 60_000);
        const areaKey = asked.area
          ? `${asked.area.place.lat},${asked.area.place.lng},${asked.area.miles}`
          : "";
        const cacheKey = `${freshness.revision}\0${freshness.generation}\0${freshness.shopsFp}\0${minuteBucket}\0${areaKey}`;
        return await responseCacheFor(db, "shops").getOrLoad({
          epoch: freshness,
          key: cacheKey,
          deadline,
          signal: request.signal,
          compute: async (groupSignal, groupDeadline) => ({
            cacheable: true,
            body: await loadShopsBody(db, asked.area, now, groupDeadline, groupSignal),
          }),
        });
      }
    }
    const body = await loadShopsBody(db, asked.area, now, deadline, request.signal);
    return { response: Response.json(body, { headers: NOT_KEPT }), late: false };
  } catch (error) {
    if (isAborted(error)) return clientLeft();
    if (!isTimedOut(error)) throw error;
    return refuse(SHOPS_TIMED_OUT, true);
  }
}

const priced = ({ feeCents, ...event }: WeeklyEventEntry) =>
  feeCents === undefined ? event : { ...event, fee: moneyFromCents(feeCents) };

function answered(details: Marked, now: Date): ListedShop {
  const { timeZone, hours, weeklyEvents } = details;
  const schedule = { timeZone, hours: hours ?? undefined, weeklyEvents };
  return {
    ...details,
    weeklyEvents: weeklyEvents.map(priced),
    goPath: goPath(details.slug, "shop"),
    openNow: openAt(schedule, now),
    eventsThisWeek: eventsThisWeek(schedule, now).map(({ date, ...event }) => ({
      date,
      ...priced(event),
    })),
  };
}
