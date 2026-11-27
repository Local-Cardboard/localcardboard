import { z } from "zod";

// The shape of data/shops.json, the source of truth for shops (decision 23).

export const inventoryRoutes = [
  "none",
  "store_access",
  "scheduled_export",
  "spreadsheet_export",
] as const;

export const eventFormats = [
  "commander",
  "cedh",
  "standard",
  "pioneer",
  "modern",
  "legacy",
  "vintage",
  "pauper",
  "draft",
  "sealed",
  "other",
] as const;

// Monday first, so a day's index + 1 is its ISO day of week.
export const weekdays = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof weekdays)[number];

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "must be a 24-hour time like 18:00");

// A closing time earlier than the opening time means after midnight.
const openingSpan = z
  .tuple([time, time])
  .refine(([opens, closes]) => opens !== closes, "opening and closing times are the same");

// Every day is listed; an empty list means closed that day.
const hours = z.strictObject(
  Object.fromEntries(
    weekdays.map((day) => [
      day,
      z.array(openingSpan, {
        error: (issue) => (issue.input === undefined ? "is missing; use [] for closed" : undefined),
      }),
    ]),
  ) as Record<Weekday, z.ZodArray<typeof openingSpan>>,
);
export type Hours = z.infer<typeof hours>;

const weeklyEvent = z.strictObject({
  day: z.enum(weekdays),
  startsAt: time,
  format: z.enum(eventFormats),
  name: z.string().min(1).optional(),
  feeCents: z.int().nonnegative().optional(),
  note: z.string().min(1).max(200).optional(),
});

// IANA names a place's zone Area/Location, and it follows that place's daylight saving
// rules. Other names the runtime knows (EST, CST6CDT, +05:00, Etc/GMT+6) have no place.
const placeZone =
  /^(Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific)\//;

function isPlaceTimeZone(name: string): boolean {
  if (!placeZone.test(name)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

const shop = z
  .strictObject({
    slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "must be lowercase words joined by hyphens"),
    name: z.string().min(1),
    street: z.string().min(1),
    city: z.string().min(1),
    state: z.string().regex(/^[A-Z]{2}$/, "must be a two-letter state code"),
    postalCode: z.string().regex(/^\d{5}(-\d{4})?$/, "must be a 5-digit or ZIP+4 code"),
    phone: z
      .string()
      .regex(/^\(\d{3}\) \d{3}-\d{4}$/, "must look like (918) 555-0123")
      .optional(),
    website: z.url({ protocol: /^https?$/ }),
    location: z.strictObject({
      // A box around the 50 states; enough to catch swapped or mistyped coordinates.
      lat: z.number().min(18).max(72),
      lng: z.number().min(-180).max(-64),
      source: z.enum(["census", "manual"]),
    }),
    timeZone: z.string().refine(isPlaceTimeZone, "must be a time zone name like America/Chicago"),
    inventoryRoute: z.enum(inventoryRoutes),
    listed: z.boolean(),
    hours: hours.optional(),
    weeklyEvents: z.array(weeklyEvent).optional(),
    scheduleCheckedOn: z.iso.date().optional(),
  })
  .refine(
    (shop) =>
      shop.scheduleCheckedOn !== undefined ||
      (shop.hours === undefined && shop.weeklyEvents === undefined),
    { message: "is required when hours or weekly events are listed", path: ["scheduleCheckedOn"] },
  );

export type ShopEntry = z.infer<typeof shop>;
export type WeeklyEventEntry = z.infer<typeof weeklyEvent>;

const shopFile = z.array(shop).superRefine((shops, ctx) => {
  const seen = new Set<string>();
  shops.forEach((entry, index) => {
    if (seen.has(entry.slug)) {
      ctx.addIssue({ code: "custom", message: "is used by another shop", path: [index, "slug"] });
    }
    seen.add(entry.slug);
  });
});

// Throws one error listing every problem, each naming the shop it belongs to.
export function parseShopFile(data: unknown): ShopEntry[] {
  const result = shopFile.safeParse(data);
  if (result.success) return result.data;

  const lines = result.error.issues.map((issue) => {
    const [index, ...field] = issue.path;
    if (typeof index !== "number") return issue.message;
    const slug = (data as { slug?: unknown }[])[index]?.slug;
    const where = typeof slug === "string" ? `shop ${index + 1} (${slug})` : `shop ${index + 1}`;
    return `${where}: ${field.join(".") || "entry"} ${issue.message}`;
  });
  throw new Error(`the shop file is invalid:\n${lines.join("\n")}`);
}
