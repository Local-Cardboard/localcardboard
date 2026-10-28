import { and, asc, eq, sql } from "drizzle-orm";
import type { PgAsyncDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { isDeepStrictEqual } from "node:util";
import { weekdays, type ShopEntry } from "@/lib/shop-file";
import { pointSql, type LatLng } from "./geography";
import { shop, shopWeeklyEvent } from "./schema";

type Db = PgAsyncDatabase<PgQueryResultHKT>;
type ShopRow = typeof shop.$inferSelect;

const METRES_PER_MILE = 1609.344;

export type NearbyShop = ShopRow & { distanceMiles: number };

// Listed shops within `miles` of `point`, nearest first.
export async function shopsNear(db: Db, point: LatLng, miles: number): Promise<NearbyShop[]> {
  const origin = pointSql(point);
  const distance = sql<number>`ST_Distance(${shop.location}, ${origin})`.mapWith(Number);
  const rows = await db
    .select({ shop, distanceMetres: distance })
    .from(shop)
    .where(
      and(
        eq(shop.listed, true),
        sql`ST_DWithin(${shop.location}, ${origin}, ${miles * METRES_PER_MILE}::double precision)`,
      ),
    )
    .orderBy(distance, asc(shop.slug));
  return rows.map((row) => ({ ...row.shop, distanceMiles: row.distanceMetres / METRES_PER_MILE }));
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
