import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import {
  fromStoredSchedule,
  toStoredSchedule,
  type Schedule,
  type StoredSchedule,
  type StoredWeeklyEvent,
} from "@/lib/schedule";
import type { ShopEntry } from "@/lib/shop-file";
import { inArea, milesBetween, type Area } from "./geography";
import { jsonObject, rows, type Db } from "./query";
import { shop, shopWeeklyEvent } from "./schema";

// Which shops count (decisions 26 and 74; glossary, "counted shop"): listed shops,
// inside the search area when there is one. A name narrows them as the shop lookup
// does (#110; decisions 68 and 74), for search's shop: and M5's as-you-type list:
// shops whose slug is the name or whose name holds it, ignoring case; the name is
// plain text, never a pattern.
export interface CountedShopFilter {
  area?: Area;
  name?: string;
}

// What a counted shop carries, for search results and pages. Each field's lookup sits
// beside its place, here and nowhere else: adding one (an address, a last updated) is its
// type in FoundShop and its lookup in foundShopFields. Search carries only each shop's ID
// and looks these up for the shown page's shops alone, in the last step of its one
// statement, as it does a result's display fields (shown-printings.ts; decision 71).
export interface FoundShop {
  slug: string;
  name: string;
  // Only when there's a search area.
  distanceMiles?: number;
}

// A lookup for each field, read through shop, given the distance from the area's middle:
// null without an area.
function foundShopFields(distance: SQL): Record<keyof FoundShop, SQL> {
  return { slug: sql`${shop.slug}`, name: sql`${shop.name}`, distanceMiles: distance };
}

// A found shop as countedShops' `found` column holds it, its distance null without an
// area.
export type FoundShopJson = Omit<FoundShop, "distanceMiles"> & { distanceMiles: number | null };

export function readFoundShop({ distanceMiles, ...found }: FoundShopJson): FoundShop {
  return distanceMiles === null ? found : { ...found, distanceMiles };
}

// The order counted shops come in, over countedShops' columns: nearest first with an
// area, else by slug.
export const countedShopOrder: SQL = sql`distance_miles, slug`;

// The counted shops as a subquery, for search and the stock module. Columns: id; slug and
// distance_miles (null without an area), which countedShopOrder sorts by; and found, the
// shop's fields as JSON (FoundShopJson).
export function countedShops({ area, name }: CountedShopFilter = {}): SQL {
  return shopsWhere(area, area && inArea(shop.location, area), name);
}

// The counted shops as a list, for the shop lookup and pages: nearest first with an
// area, else by slug.
export function listCountedShops(db: Db, filter: CountedShopFilter = {}): Promise<FoundShop[]> {
  return listShops(db, countedShops(filter));
}

// The counted shops as JSON text, for readCountedShops, in the counted shops' order: for a
// statement that reads them with more.
export function countedShopsJson(filter: CountedShopFilter = {}): SQL {
  const counted = countedShops(filter);
  return sql`(SELECT COALESCE(json_agg(found ORDER BY ${countedShopOrder}), '[]')::text
    FROM ${counted} AS listed)`;
}

export function readCountedShops(json: string): FoundShop[] {
  return (JSON.parse(json) as FoundShopJson[]).map(readFoundShop);
}

// The listed shops the name names outside the search area, nearest first: why a shop:
// term matches nothing (decision 74).
export function shopsOutside(db: Db, name: string, area: Area): Promise<FoundShop[]> {
  const inside = inArea(shop.location, area);
  return listShops(db, shopsWhere(area, sql`NOT ${inside}`, name));
}

// Listed shops meeting `where` and the name, with each one's distance from the area's
// middle when there's an area.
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

// A shop_weekly_event row's columns in the schedule module's stored form.
const storedEventFields = {
  dayOfWeek: shopWeeklyEvent.dayOfWeek,
  startsAt: shopWeeklyEvent.startsAt,
  format: shopWeeklyEvent.format,
  name: shopWeeklyEvent.name,
  feeCents: shopWeeklyEvent.feeCents,
  note: shopWeeklyEvent.note,
};

// A listed shop's schedule by slug, as the shop file gave it, for M5's shop page; none
// for a hidden shop or a slug not loaded (decision 26).
// @internal Only tests call it until the shop page does (LOC-213).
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

// Slugs of shops already in the database that had hours, weekly events or a listing
// before this run and have none after it.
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
  // In the database but not in the file. Never deleted; hide them with listed: false.
  notInFile: string[];
  eventsWritten: number;
  lost: ShopLosses;
};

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
