import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  time,
  timestamp,
} from "drizzle-orm/pg-core";
// Relative imports: drizzle-kit loads this file without the @/ path alias.
import { eventFormats, inventoryRoutes, type Hours } from "../lib/shop-file";
import { geographyPoint } from "./geography";

// The extensions migration (written by hand) enables postgis and pg_trgm.

export const inventoryRoute = pgEnum("inventory_route", inventoryRoutes);
export const eventFormat = pgEnum("event_format", eventFormats);

export const shop = pgTable(
  "shop",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    slug: text().notNull().unique(),
    name: text().notNull(),
    street: text().notNull(),
    city: text().notNull(),
    state: char({ length: 2 }).notNull(),
    postalCode: text("postal_code").notNull(),
    phone: text(),
    website: text().notNull(),
    location: geographyPoint().notNull(),
    timeZone: text("time_zone").notNull(),
    inventoryRoute: inventoryRoute("inventory_route").notNull().default("none"),
    listed: boolean().notNull().default(true),
    // Null means the hours aren't known yet.
    hours: jsonb().$type<Hours>(),
    // When hours and weekly events were last confirmed.
    scheduleCheckedOn: date("schedule_checked_on", { mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("shop_location_idx").using("gist", table.location)],
);

export const shopWeeklyEvent = pgTable(
  "shop_weekly_event",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    shopId: integer("shop_id")
      .notNull()
      .references(() => shop.id),
    // ISO day of week: Monday is 1.
    dayOfWeek: smallint("day_of_week").notNull(),
    // The shop's local time.
    startsAt: time("starts_at").notNull(),
    format: eventFormat().notNull(),
    name: text(),
    // 0 means free; null means unknown.
    feeCents: integer("fee_cents"),
    note: text(),
  },
  (table) => [
    index("shop_weekly_event_shop_id_idx").on(table.shopId),
    check("shop_weekly_event_day_of_week", sql`${table.dayOfWeek} BETWEEN 1 AND 7`),
    check("shop_weekly_event_fee_cents", sql`${table.feeCents} >= 0`),
  ],
);
