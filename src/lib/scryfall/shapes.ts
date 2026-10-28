import { z } from "zod";

// What we rely on in Scryfall's objects. Fields we don't name here pass through
// untouched and are stored as they are, so Scryfall adding a field changes nothing.

// Scryfall's IDs are UUIDs; guid() checks the shape without RFC version rules.
const id = z.guid();

export function isScryfallId(value: unknown): value is string {
  return id.safeParse(value).success;
}

export const bulkListingShape = z.looseObject({
  type: z.literal("default_cards"),
  updated_at: z.iso.datetime({ offset: true }),
  jsonl_download_uri: z.url(),
  compressed_size: z.int().positive(),
});

export const listPageShape = z.looseObject({
  data: z.array(z.unknown()),
  has_more: z.boolean(),
  next_page: z.url().nullish(),
});

export const cardShape = z
  .looseObject({
    id,
    oracle_id: id.nullish(),
    layout: z.string().min(1),
    name: z.string().min(1),
    set: z.string().min(1),
    collector_number: z.string().min(1),
    lang: z.string().min(1),
    released_at: z.iso.date(),
    finishes: z.array(z.string()),
    games: z.array(z.string()),
    digital: z.boolean(),
    tcgplayer_id: z.int().nullish(),
    tcgplayer_etched_id: z.int().nullish(),
  })
  .refine((card) => card.layout === "reversible_card" || card.oracle_id != null, {
    message: "missing (only reversible_card may leave it out)",
    path: ["oracle_id"],
  });

export const setShape = z.looseObject({
  id,
  code: z.string().min(1),
  name: z.string().min(1),
  set_type: z.string().min(1),
  released_at: z.iso.date().nullish(),
  block_code: z.string().nullish(),
  block: z.string().nullish(),
  parent_set_code: z.string().nullish(),
  tcgplayer_id: z.int().nullish(),
  icon_svg_uri: z.url(),
  digital: z.boolean(),
});

export const symbolShape = z.looseObject({
  symbol: z.string().min(1),
  english: z.string().min(1),
  svg_uri: z.url().nullish(),
  represents_mana: z.boolean(),
});

export type BulkListing = z.infer<typeof bulkListingShape>;
export type ListPage = z.infer<typeof listPageShape>;
export type ScryfallCard = z.infer<typeof cardShape>;
export type ScryfallSet = z.infer<typeof setShape>;
export type ScryfallSymbol = z.infer<typeof symbolShape>;

// "collector_number: Invalid input: expected string, received undefined"
export function describeProblem(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(object)"}: ${issue.message}`)
    .join("; ");
}

// Parses or throws an error naming what broke, e.g.
// "Scryfall bulk listing: jsonl_download_uri: Invalid input: expected string, received undefined".
export function parseOrThrow<T>(shape: z.ZodType<T>, value: unknown, what: string): T {
  const result = shape.safeParse(value);
  if (!result.success) throw new Error(`${what}: ${describeProblem(result.error)}`);
  return result.data;
}
