import { sql } from "drizzle-orm";
import { geodesicMetres, METRES_PER_MILE, milesFromMetres, type Area } from "@/db/geography";
import { goPath } from "@/db/go-endpoint";
import { isAborted, isTimedOut, readsBefore, rows, type Db } from "@/db/query";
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
  let found: { shops: string; arrivals: string; madeUp: string } | undefined;
  try {
    const read = readsBefore(db, performance.now() + timeLimitMs, undefined, request.signal);
    [found] = await read((tx) => rows<NonNullable<typeof found>>(tx, SHOPS_QUERY));
  } catch (error) {
    if (isAborted(error)) return clientLeft();
    if (!isTimedOut(error)) throw error;
    return refuse(
      {
        refusal: "timed-out",
        message: "The shop list took too long to load. Try again in a second.",
        retryAfterSeconds: BUSY_SECONDS,
      },
      true,
    );
  }
  const allDetails = readShopDetails(found!.shops);
  const matched = asked.area ? filterByArea(allDetails, asked.area) : allDetails;
  const reported = stockArrivals.mark(found!.arrivals, matched);
  const shops = madeUpShops.mark(found!.madeUp, reported);
  const body = { ok: true, shops: shops.map((details) => answered(details, now)) };
  return { response: Response.json(body, { headers: NOT_KEPT }), late: false };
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
