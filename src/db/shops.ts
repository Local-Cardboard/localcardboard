import { asc, eq, sql, type SQL } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import { weekdays, type ShopEntry } from "@/lib/shop-file";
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

// The found shop, with a distance only when there's an area.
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

// The listed shops the name names outside the search area, nearest first: why a shop:
// term matches nothing (decision 74).
export function shopsOutside(db: Db, name: string, area: Area): Promise<FoundShop[]> {
  return listShops(db, shopsWhere(area, sql`NOT ${inArea(shop.location, area)}`, name));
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
  return sql`(
    SELECT ${shop.id} AS id, ${shop.slug} AS slug, ${distance} AS distance_miles,
      ${found} AS found
    FROM ${shop}
    WHERE ${sql.join(conditions, sql` AND `)}
  )`;
}

async function listShops(db: Db, shops: SQL): Promise<FoundShop[]> {
  const found = await rows<{ found: string }>(
    db,
    sql`SELECT found::text AS found FROM ${shops} AS listed ORDER BY ${countedShopOrder}`,
  );
  return found.map((row) => readFoundShop(JSON.parse(row.found) as FoundShopJson));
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
