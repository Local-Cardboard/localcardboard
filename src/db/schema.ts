import { sql, type SQL } from "drizzle-orm";
import {
  boolean,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  time,
  timestamp,
  uuid,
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

// Scryfall objects as stored: the printing, set or symbol exactly as Scryfall sent
// it, except that printings lose `prices` and `purchase_uris` on import.
type ScryfallObject = Record<string, unknown>;

// The Scryfall tables' lookup columns are generated: Postgres works each one out
// from the stored object, with built-in functions only, so a changed formula
// reaches every stored row (decision 52). The import's shape checks accept only
// objects every formula can handle. drizzle-kit leaves NOT NULL off a generated
// column it adds or changes; test/schema.test.ts names any it missed.

// `::date` isn't allowed in a generated column; make_date is. Null stays null.
const releasedAt = sql`make_date(split_part(data->>'released_at', '-', 1)::int,
  split_part(data->>'released_at', '-', 2)::int,
  split_part(data->>'released_at', '-', 3)::int)`;

// Name folding, shared by the name lookup columns and name search, so a search folds
// what it looks for exactly as the columns fold names. normalize takes each accented
// letter apart, so the accent can be dropped (û becomes u).

// Lower-cased, without accents: for exact names.
export function unaccentedLower(text: SQL): SQL {
  return sql`lower(regexp_replace(normalize(${text}, NFD), '[\\u0300-\\u036f]', '', 'g'))`;
}

// Letters and digits only, lower-cased, without accents: for plain name words and the
// name order (decision 70). In Scryfall's names nothing else survives but a dash and a
// colon from outside ASCII, and ®.
export function foldName(text: SQL): SQL {
  return sql`regexp_replace(lower(normalize(${text}, NFD)), '[^a-z0-9]', '', 'g')`;
}

// One row per paper printing in Scryfall's Default Cards file. Never deleted:
// a printing that disappears from the file gets `missing_since` instead.
export const cardPrinting = pgTable(
  "card_printing",
  {
    scryfallId: uuid("scryfall_id")
      .primaryKey()
      .generatedAlwaysAs(sql`(data->>'id')::uuid`),
    // A reversible card has it only on each of its two sides, and takes it when the
    // sides agree (decision 47). Null only if they don't.
    oracleId: uuid("oracle_id").generatedAlwaysAs(
      sql`COALESCE((data->>'oracle_id')::uuid,
        CASE WHEN jsonb_array_length(data->'card_faces') = 2
              AND data->'card_faces'->0->>'oracle_id' = data->'card_faces'->1->>'oracle_id'
             THEN (data->'card_faces'->0->>'oracle_id')::uuid END)`,
    ),
    name: text()
      .notNull()
      .generatedAlwaysAs(sql`data->>'name'`),
    // Plain name words match inside it, and results come in its order (decision 70).
    foldedName: text("folded_name")
      .notNull()
      .generatedAlwaysAs(foldName(sql`data->>'name'`)),
    // The whole name and each face's name, for exact names (`!`). A card with several
    // faces is named after them, joined by " // " (Fire // Ice).
    exactNames: text("exact_names")
      .array()
      .notNull()
      .generatedAlwaysAs(
        sql`string_to_array(${unaccentedLower(sql`data->>'name'`)}, ' // ')
          || ${unaccentedLower(sql`data->>'name'`)}`,
      ),
    // Search leaves these printings out entirely (decision 49).
    contentWarning: boolean("content_warning")
      .notNull()
      .generatedAlwaysAs(sql`COALESCE((data->>'content_warning')::boolean, false)`),
    setCode: text("set_code")
      .notNull()
      .generatedAlwaysAs(sql`data->>'set'`),
    collectorNumber: text("collector_number")
      .notNull()
      .generatedAlwaysAs(sql`data->>'collector_number'`),
    lang: text()
      .notNull()
      .generatedAlwaysAs(sql`data->>'lang'`),
    releasedAt: date("released_at", { mode: "string" }).notNull().generatedAlwaysAs(releasedAt),
    // Scryfall's own list: no built-in function turns it into a text[].
    finishes: jsonb()
      .$type<string[]>()
      .notNull()
      .generatedAlwaysAs(sql`data->'finishes'`),
    tcgplayerId: integer("tcgplayer_id").generatedAlwaysAs(sql`(data->>'tcgplayer_id')::integer`),
    tcgplayerEtchedId: integer("tcgplayer_etched_id").generatedAlwaysAs(
      sql`(data->>'tcgplayer_etched_id')::integer`,
    ),
    data: jsonb().$type<ScryfallObject>().notNull(),
    missingSince: date("missing_since", { mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Changes only when the stored data changes.
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("card_printing_tcgplayer_id_idx").on(table.tcgplayerId),
    index("card_printing_tcgplayer_etched_id_idx").on(table.tcgplayerEtchedId),
    index("card_printing_set_number_idx").on(table.setCode, table.collectorNumber),
    index("card_printing_oracle_id_idx").on(table.oracleId),
    // Trigrams let a word match inside names without reading every row.
    index("card_printing_folded_name_idx").using("gin", table.foldedName.op("gin_trgm_ops")),
    index("card_printing_exact_names_idx").using("gin", table.exactNames),
  ],
);

// Scryfall's set list, without digital-only sets. Printings refer to sets by code,
// without a foreign key, so a set Scryfall hasn't listed yet can't block an import.
export const cardSet = pgTable("card_set", {
  scryfallId: uuid("scryfall_id")
    .primaryKey()
    .generatedAlwaysAs(sql`(data->>'id')::uuid`),
  code: text()
    .notNull()
    .unique()
    .generatedAlwaysAs(sql`data->>'code'`),
  name: text()
    .notNull()
    .generatedAlwaysAs(sql`data->>'name'`),
  setType: text("set_type")
    .notNull()
    .generatedAlwaysAs(sql`data->>'set_type'`),
  releasedAt: date("released_at", { mode: "string" }).generatedAlwaysAs(releasedAt),
  blockCode: text("block_code").generatedAlwaysAs(sql`data->>'block_code'`),
  block: text().generatedAlwaysAs(sql`data->>'block'`),
  parentSetCode: text("parent_set_code").generatedAlwaysAs(sql`data->>'parent_set_code'`),
  // TCGplayer's group ID for the set.
  tcgplayerId: integer("tcgplayer_id").generatedAlwaysAs(sql`(data->>'tcgplayer_id')::integer`),
  iconSvgUri: text("icon_svg_uri")
    .notNull()
    .generatedAlwaysAs(sql`data->>'icon_svg_uri'`),
  data: jsonb().$type<ScryfallObject>().notNull(),
  missingSince: date("missing_since", { mode: "string" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Scryfall's card symbols ({T}, {W}, {2/G}, ...), with alt text for each.
export const cardSymbol = pgTable("card_symbol", {
  symbol: text()
    .primaryKey()
    .generatedAlwaysAs(sql`data->>'symbol'`),
  english: text()
    .notNull()
    .generatedAlwaysAs(sql`data->>'english'`),
  svgUri: text("svg_uri").generatedAlwaysAs(sql`data->>'svg_uri'`),
  representsMana: boolean("represents_mana")
    .notNull()
    .generatedAlwaysAs(sql`(data->>'represents_mana')::boolean`),
  data: jsonb().$type<ScryfallObject>().notNull(),
  missingSince: date("missing_since", { mode: "string" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const importStatus = pgEnum("import_status", ["succeeded", "unchanged", "failed"]);

// One row per run of any import job, including skipped and failed runs.
export const importRun = pgTable(
  "import_run",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    source: text().notNull(),
    status: importStatus().notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }).notNull(),
    fileUri: text("file_uri"),
    fileUpdatedAt: timestamp("file_updated_at", { withTimezone: true }),
    counts: jsonb().$type<Record<string, unknown>>().notNull(),
    error: text(),
  },
  (table) => [index("import_run_source_finished_at_idx").on(table.source, table.finishedAt)],
);

// How a printing's surface is made (glossary: Finish), in Scryfall's words.
export type Finish = "nonfoil" | "foil" | "etched";

// The latest price for each printing, provider and finish (M3: TCGplayer's Market
// Price only, via MTGJSON). Never deleted: a price that drops out of MTGJSON's file
// keeps its old `price_date`, and screens decide when it's too old to show.
export const cardPrice = pgTable(
  "card_price",
  {
    scryfallId: uuid("scryfall_id")
      .notNull()
      .references(() => cardPrinting.scryfallId),
    // The marketplace the price comes from, in MTGJSON's word: `tcgplayer`.
    provider: text().notNull(),
    finish: text().$type<Finish>().notNull(),
    price: numeric({ precision: 10, scale: 2 }).notNull(),
    currency: text().notNull(),
    // MTGJSON's date for the price.
    priceDate: date("price_date", { mode: "string" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Changes only when the price changes.
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.scryfallId, table.provider, table.finish] }),
    check("card_price_finish", sql`${table.finish} IN ('nonfoil', 'foil', 'etched')`),
    check("card_price_price", sql`${table.price} > 0`),
  ],
);
