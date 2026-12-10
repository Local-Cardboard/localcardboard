import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import {
  fromStoredSchedule,
  toStoredSchedule,
  type Schedule,
  type StoredSchedule,
  type StoredWeeklyEvent,
} from "@/lib/schedule";
import { weekdays, type Hours, type ShopEntry, type WeeklyEventEntry } from "@/lib/shop-file";
import { inArea, milesBetween, type Area, type LatLng } from "./geography";
import { jsonObject, rows, type Db } from "./query";
import { shop, shopWeeklyEvent } from "./schema";

export interface CountedShopFilter {
  area?: Area;
  name?: string;
}

export interface FoundShop {
  slug: string;
  name: string;
  distanceMiles?: number;
}

function foundShopFields(distance: SQL): Record<keyof FoundShop, SQL> {
  return { slug: sql`${shop.slug}`, name: sql`${shop.name}`, distanceMiles: distance };
}

export type FoundShopJson = Omit<FoundShop, "distanceMiles"> & { distanceMiles: number | null };

export function readFoundShop({ distanceMiles, ...found }: FoundShopJson): FoundShop {
  return distanceMiles === null ? found : { ...found, distanceMiles };
}

export const countedShopOrder: SQL = sql`distance_miles, slug`;

// Every shop, as the search daemon's snapshot holds them (decision 159).
export const snapshotShopsQuery: SQL = sql`SELECT ${shop.id} AS id, ${shop.slug} AS slug,
  ${shop.name} AS name, ST_Y(${shop.location}::geometry) AS lat,
  ST_X(${shop.location}::geometry) AS lng, ${shop.listed} AS listed
  FROM ${shop} ORDER BY ${shop.id}`;

export function countedShops({ area, name }: CountedShopFilter = {}): SQL {
  return shopsWhere(area, area && inArea(shop.location, area), name);
}

export function listCountedShops(db: Db, filter: CountedShopFilter = {}): Promise<FoundShop[]> {
  return listShops(db, countedShops(filter));
}

export async function countedShopWebsite(db: Db, slug: string): Promise<string | undefined> {
  const [found] = await rows<{ website: string }>(
    db,
    sql`SELECT ${shop.website} AS website FROM ${countedShops()} AS listed
      JOIN ${shop} ON ${shop.id} = listed.id WHERE listed.slug = ${slug}`,
  );
  return found?.website;
}

export function countedShopsJson(filter: CountedShopFilter = {}): SQL {
  const counted = countedShops(filter);
  return sql`(SELECT COALESCE(json_agg(found ORDER BY ${countedShopOrder}), '[]')::text
    FROM ${counted} AS listed)`;
}

export function readCountedShops(json: string): FoundShop[] {
  return (JSON.parse(json) as FoundShopJson[]).map(readFoundShop);
}

export function shopsOutside(db: Db, name: string, area: Area): Promise<FoundShop[]> {
  const inside = inArea(shop.location, area);
  return listShops(db, shopsWhere(area, sql`NOT ${inside}`, name));
}

function shopsWhere(area: Area | undefined, where: SQL | undefined, name?: string): SQL {
  const distance = area ? milesBetween(shop.location, area.place) : sql`NULL::double precision`;
  const conditions = [sql`${shop.listed}`];
  if (where) conditions.push(where);
  if (name !== undefined) {
    const lower = name.toLowerCase();
    conditions.push(
      sql`(lower(${shop.slug}) = ${lower} OR strpos(lower(${shop.name}), ${lower}) > 0)`,
    );
  }
  const found = jsonObject(foundShopFields(distance));
  const matching = sql.join(conditions, sql` AND `);
  return sql`(
    SELECT ${shop.id} AS id, ${shop.slug} AS slug, ${distance} AS distance_miles,
      ${found} AS found
    FROM ${shop}
    WHERE ${matching}
  )`;
}

async function listShops(db: Db, shops: SQL): Promise<FoundShop[]> {
  const found = await rows<{ found: string }>(
    db,
    sql`SELECT found::text AS found FROM ${shops} AS listed ORDER BY ${countedShopOrder}`,
  );
  return found.map((row) => readFoundShop(JSON.parse(row.found) as FoundShopJson));
}

const storedEventFields = {
  dayOfWeek: shopWeeklyEvent.dayOfWeek,
  startsAt: shopWeeklyEvent.startsAt,
  format: shopWeeklyEvent.format,
  name: shopWeeklyEvent.name,
  feeCents: shopWeeklyEvent.feeCents,
  note: shopWeeklyEvent.note,
};

// @internal
export async function shopSchedule(db: Db, slug: string): Promise<Schedule | undefined> {
  const [found] = await db
    .select({ id: shop.id, timeZone: shop.timeZone, hours: shop.hours })
    .from(shop)
    .where(and(eq(shop.slug, slug), eq(shop.listed, true)));
  if (!found) return undefined;
  const weeklyEvents = await db
    .select(storedEventFields)
    .from(shopWeeklyEvent)
    .where(eq(shopWeeklyEvent.shopId, found.id))
    .orderBy(asc(shopWeeklyEvent.id));
  return fromStoredSchedule({ timeZone: found.timeZone, hours: found.hours, weeklyEvents });
}

export type ShopDetails = Pick<
  ShopEntry,
  "slug" | "name" | "street" | "city" | "state" | "postalCode" | "website" | "timeZone"
> & {
  phone: string | null;
  location: LatLng;
  scheduleCheckedOn: string | null;
  hours: Hours | null;
  weeklyEvents: WeeklyEventEntry[];
  distanceMiles?: number;
};

type ShopDetailsJson = Omit<ShopDetails, keyof Schedule | "distanceMiles"> &
  StoredSchedule & { distanceMiles: number | null };

export function countedShopDetailsJson(filter: CountedShopFilter = {}): SQL {
  const eventFields = Object.fromEntries(
    Object.entries(storedEventFields).map(([key, column]) => [key, sql`${column}`]),
  );
  const weeklyEvents = sql`(SELECT COALESCE(json_agg(${jsonObject(eventFields)} ORDER BY ${shopWeeklyEvent.id}), '[]')
    FROM ${shopWeeklyEvent} WHERE ${shopWeeklyEvent.shopId} = ${shop.id})`;
  const details: Record<keyof ShopDetailsJson, SQL | Record<keyof LatLng, SQL>> = {
    slug: sql`${shop.slug}`,
    name: sql`${shop.name}`,
    street: sql`${shop.street}`,
    city: sql`${shop.city}`,
    state: sql`${shop.state}`,
    postalCode: sql`${shop.postalCode}`,
    phone: sql`${shop.phone}`,
    website: sql`${shop.website}`,
    location: {
      lat: sql`ST_Y(${shop.location}::geometry)`,
      lng: sql`ST_X(${shop.location}::geometry)`,
    },
    scheduleCheckedOn: sql`${shop.scheduleCheckedOn}`,
    timeZone: sql`${shop.timeZone}`,
    hours: sql`${shop.hours}`,
    weeklyEvents,
    distanceMiles: sql`listed.distance_miles`,
  };
  return sql`(SELECT COALESCE(json_agg(${jsonObject(details)} ORDER BY listed.distance_miles, listed.slug), '[]')::text
    FROM ${countedShops(filter)} AS listed JOIN ${shop} ON ${shop.id} = listed.id)`;
}

export function readShopDetails(json: string): ShopDetails[] {
  return (JSON.parse(json) as ShopDetailsJson[]).map(
    ({ timeZone, hours, weeklyEvents, distanceMiles, ...found }) => {
      const schedule = fromStoredSchedule({ timeZone, hours, weeklyEvents });
      const details = {
        ...found,
        timeZone,
        hours: hours && (Object.fromEntries(weekdays.map((day) => [day, hours[day]])) as Hours),
        weeklyEvents: schedule.weeklyEvents ?? [],
      };
      return distanceMiles === null ? details : { ...details, distanceMiles };
    },
  );
}

export type ShopLosses = {
  hours: string[];
  weeklyEvents: string[];
  listing: string[];
};

// A type, not an interface, so it can be an import run's counts.
export type LoadSummary = {
  added: string[];
  updated: string[];
  unchanged: number;
  notInFile: string[];
  eventsWritten: number;
  lost: ShopLosses;
};

export async function loadShops(db: Db, entries: ShopEntry[]): Promise<LoadSummary> {
  return db.transaction(async (tx) => {
    const summary: LoadSummary = {
      added: [],
      updated: [],
      unchanged: 0,
      notInFile: [],
      eventsWritten: 0,
      lost: { hours: [], weeklyEvents: [], listing: [] },
    };
    const current = new Map((await tx.select().from(shop)).map((row) => [row.slug, row]));
    const currentEvents = new Map<number, StoredWeeklyEvent[]>();
    const eventRows = await tx
      .select({ shopId: shopWeeklyEvent.shopId, event: storedEventFields })
      .from(shopWeeklyEvent)
      .orderBy(asc(shopWeeklyEvent.id));
    for (const { shopId, event } of eventRows) {
      currentEvents.set(shopId, [...(currentEvents.get(shopId) ?? []), event]);
    }

    for (const entry of entries) {
      const schedule = toStoredSchedule(entry);
      const values = shopValues(entry, schedule);
      const events = schedule.weeklyEvents;
      const existing = current.get(entry.slug);
      const previousEvents = existing ? (currentEvents.get(existing.id) ?? []) : [];
      let shopId: number;
      let changed = false;

      if (existing) {
        shopId = existing.id;
        if (existing.hours !== null && values.hours === null) summary.lost.hours.push(entry.slug);
        if (previousEvents.length > 0 && events.length === 0) {
          summary.lost.weeklyEvents.push(entry.slug);
        }
        if (existing.listed && !values.listed) summary.lost.listing.push(entry.slug);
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

      if (!isDeepStrictEqual(previousEvents, events)) {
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

function shopValues(entry: ShopEntry, { timeZone, hours }: StoredSchedule) {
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
    timeZone,
    inventoryRoute: entry.inventoryRoute,
    listed: entry.listed,
    hours,
    scheduleCheckedOn: entry.scheduleCheckedOn ?? null,
  };
}
