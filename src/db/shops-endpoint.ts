import { sql } from "drizzle-orm";
import { isDistance, isOnEarth, type Area } from "@/db/geography";
import { goPath } from "@/db/go-endpoint";
import { rows, type Db } from "@/db/query";
import { countedShopDetailsJson, readShopDetails, type ShopDetails } from "@/db/shops";
import { stockArrivals, type NoStockYet } from "@/db/stock";
import type { Answer } from "@/lib/request-log";

const NOT_KEPT = { "Cache-Control": "no-store" };

const BAD_PLACE =
  "place takes a latitude from -90 to 90 and a longitude from -180 to 180, such as 36.154,-95.9928";
const BAD_MILES = "miles takes a distance above 0, such as 8";

type ShopsResponse =
  | { shops: (ShopDetails & NoStockYet & { goPath: string })[] }
  | { error: string };

const answer = (body: ShopsResponse, status = 200): Answer => ({
  response: Response.json(body, { status, headers: NOT_KEPT }),
  late: false,
});

export async function answerShops(db: Db, request: Request): Promise<Answer> {
  const asked = askedArea(new URL(request.url).searchParams);
  if ("error" in asked) return answer(asked, 400);
  const [found] = await rows<{ shops: string; arrivals: string }>(
    db,
    sql`SELECT ${countedShopDetailsJson(asked)} AS shops, ${stockArrivals.json} AS arrivals`,
  );
  const shops = stockArrivals.mark(found!.arrivals, readShopDetails(found!.shops));
  return answer({ shops: shops.map((details) => ({ ...details, goPath: goPath(details.slug) })) });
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
