import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import type { PgAsyncDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { isDeepStrictEqual } from "node:util";
import { weekdays, type ShopEntry } from "@/lib/shop-file";
import { inArea, milesBetween, type Area, type LatLng } from "./geography";
import { shop, shopWeeklyEvent } from "./schema";

type Db = PgAsyncDatabase<PgQueryResultHKT>;
type ShopRow = typeof shop.$inferSelect;

export type NearbyShop = ShopRow & { distanceMiles: number };

// Listed shops within `miles` of `point`, nearest first.
export async function shopsNear(db: Db, point: LatLng, miles: number): Promise<NearbyShop[]> {
  const distance = milesBetween(shop.location, point).mapWith(Number);
  return (
    await db
      .select({ shop, distanceMiles: distance })
      .from(shop)
      .where(and(eq(shop.listed, true), inArea(shop.location, { place: point, miles })))
      .orderBy(distance, asc(shop.slug))
  ).map((row) => ({ ...row.shop, distanceMiles: row.distanceMiles }));
}

// The shops that count for a search, as a subquery: every listed shop, or only those
// inside the area when there is one (decision 74). Columns: id, slug, name, and
// distance_miles, null without an area.
export function countedShops(area: Area | undefined): SQL {
  const distance = area ? milesBetween(shop.location, area.place) : sql`NULL::double precision`;
  return sql`(
    SELECT ${shop.id} AS id, ${shop.slug} AS slug, ${shop.name} AS name, ${distance} AS distance_miles
    FROM ${shop}
    WHERE ${shop.listed}${area ? sql` AND ${inArea(shop.location, area)}` : sql``}
  )`;
}

// The shop lookup (#110; decisions 68 and 74), behind search's shop: and M5's
// as-you-type list: listed shops whose slug is the text or whose name holds it,
// ignoring case. The text is plain text, never a pattern.
export function shopNamed(text: string): SQL {
  const lower = text.toLowerCase();
  return sql`${shop.listed} AND (lower(${shop.slug}) = ${lower} OR strpos(lower(${shop.name}), ${lower}) > 0)`;
}

export interface FoundShop {
  slug: string;
  name: string;
  // Only when there's a search area.
  distanceMiles?: number;
}

// The shops the text names inside the search area, nearest first, or every listed
// shop it names, by slug, without one.
export function lookUpShops(db: Db, text: string, area?: Area): Promise<FoundShop[]> {
  return namedShops(db, text, area, area && inArea(shop.location, area));
}

// The listed shops the text names outside the search area, nearest first: why a
// shop: term matches nothing (decision 74).
export function shopsOutside(db: Db, text: string, area: Area): Promise<FoundShop[]> {
  return namedShops(db, text, area, sql`NOT ${inArea(shop.location, area)}`);
}

async function namedShops(
  db: Db,
  text: string,
  area: Area | undefined,
  where: SQL | undefined,
): Promise<FoundShop[]> {
  const distance = area && milesBetween(shop.location, area.place).mapWith(Number);
  const found = await db
    .select({ slug: shop.slug, name: shop.name, distanceMiles: distance ?? sql<null>`NULL` })
    .from(shop)
    .where(and(shopNamed(text), where))
    .orderBy(...(distance ? [distance] : []), asc(shop.slug));
  return found.map(({ distanceMiles, ...named }) =>
    distanceMiles === null ? named : { ...named, distanceMiles },
  );
}

export interface LoadSummary {
  added: string[];
  updated: string[];
  unchanged: number;
  // In the database but not in the file. Never deleted; hide them with listed: false.
  notInFile: string[];
  eventsWritten: number;
}

// Writes the shop file to the database in one transaction. Shops are matched by slug;
// only shops whose details or weekly events changed are written.
export async function loadShops(db: Db, entries: ShopEntry[]): Promise<LoadSummary> {
  return db.transaction(async (tx) => {
    const summary: LoadSummary = {
      added: [],
      updated: [],
      unchanged: 0,
      notInFile: [],
      eventsWritten: 0,
    };
    const current = new Map((await tx.select().from(shop)).map((row) => [row.slug, row]));
    const currentEvents = await tx.select().from(shopWeeklyEvent).orderBy(asc(shopWeeklyEvent.id));

    for (const entry of entries) {
      const values = shopValues(entry);
      const events = eventValues(entry);
      const existing = current.get(entry.slug);
      let shopId: number;
      let changed = false;

      if (existing) {
        shopId = existing.id;
        const keys = Object.keys(values) as (keyof typeof values)[];
        if (keys.some((key) => !isDeepStrictEqual(existing[key], values[key]))) {
          await tx
            .update(shop)
            .set({ ...values, updatedAt: sql`now()` })
            .where(eq(shop.id, shopId));
          changed = true;
        }
      } else {
        const [inserted] = await tx.insert(shop).values(values).returning({ id: shop.id });
        shopId = inserted!.id;
      }

      const stored = currentEvents
        .filter((event) => event.shopId === shopId)
        .map((event) => ({
          dayOfWeek: event.dayOfWeek,
          startsAt: event.startsAt,
          format: event.format,
          name: event.name,
          feeCents: event.feeCents,
          note: event.note,
        }));
      if (!isDeepStrictEqual(stored, events)) {
        await tx.delete(shopWeeklyEvent).where(eq(shopWeeklyEvent.shopId, shopId));
        if (events.length > 0) {
          await tx.insert(shopWeeklyEvent).values(events.map((event) => ({ ...event, shopId })));
        }
        summary.eventsWritten += events.length;
        changed = true;
      }

      if (!existing) summary.added.push(entry.slug);
      else if (changed) summary.updated.push(entry.slug);
      else summary.unchanged += 1;
    }

    const inFile = new Set(entries.map((entry) => entry.slug));
    summary.notInFile = [...current.keys()].filter((slug) => !inFile.has(slug)).sort();
    return summary;
  });
}

function shopValues(entry: ShopEntry) {
  return {
    slug: entry.slug,
    name: entry.name,
    street: entry.street,
    city: entry.city,
    state: entry.state,
    postalCode: entry.postalCode,
    phone: entry.phone ?? null,
    website: entry.website,
    location: { lat: entry.location.lat, lng: entry.location.lng },
    timeZone: entry.timeZone,
    inventoryRoute: entry.inventoryRoute,
    listed: entry.listed,
    hours: entry.hours ?? null,
    scheduleCheckedOn: entry.scheduleCheckedOn ?? null,
  };
}

// Shaped like a stored row, so the two compare directly.
function eventValues(entry: ShopEntry) {
  return (entry.weeklyEvents ?? []).map((event) => ({
    dayOfWeek: weekdays.indexOf(event.day) + 1,
    startsAt: `${event.startsAt}:00`,
    format: event.format,
    name: event.name ?? null,
    feeCents: event.feeCents ?? null,
    note: event.note ?? null,
  }));
}
