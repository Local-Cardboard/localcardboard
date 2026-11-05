import { z } from "zod";

// What we rely on in Scryfall's objects. Fields we don't name here pass through
// untouched and are stored as they are, so Scryfall adding a field changes nothing.

// Scryfall's IDs are UUIDs; guid() checks the shape without RFC version rules.
export const scryfallId = z.guid();

export function isScryfallId(value: unknown): value is string {
  return scryfallId.safeParse(value).success;
}

// TCGplayer's product and group IDs, which must fit their integer columns.
const tcgplayerId = z.int32().nullish();

// A date Postgres can store: the ISO check alone lets year 0 through.
const date = z.iso.date().refine((value) => !value.startsWith("0000-"), "year 0 doesn't exist");

// A list of Scryfall's colour letters, and of the mana a card makes: the colours and
// C for colourless (the produced-mana lookup column has a bit for each), and T for
// Sole Performer's tap mana, which sets no bit: Scryfall's produces: finds it with no
// mana colour either.
const colours = z.array(z.enum(["W", "U", "B", "R", "G"]));
const producedMana = z.array(z.enum(["W", "U", "B", "R", "G", "C", "T"]));

// The stat lookup columns read these as text (decision 52), on the card and on its
// first two faces.
const stats = {
  power: z.string().nullish(),
  toughness: z.string().nullish(),
  loyalty: z.string().nullish(),
};
const statFields = Object.keys(stats) as (keyof typeof stats)[];

// The mana cost lookup columns read a face's cost as braced symbols ({2}{R}), and a
// card's as the same, its faces' costs joined by " // " (decision 52). Devotion reads
// type lines as text.
const faceManaCost = z.string().regex(/^(\{[^{}]+\})*$/, "not braced card symbols");
const cardManaCost = z
  .string()
  .regex(/^(\{[^{}]+\})*( \/\/ (\{[^{}]+\})*)*$/, "not braced card symbols");

// Scryfall's most faces on one card (Who // What // When // Where // Why); the rules
// text and illustration IDs lookup columns read that many.
export const MOST_FACES = 5;

// A printing's picture links: pictures are shown from the WebP ones, which replace the
// JPEG links after Scryfall's January 2027 image change (research note §2.4 and §6).
const pictureLinks = z.looseObject({ thumb: z.url(), grid: z.url(), display: z.url() });

// The keyword column folds the list's JSON text, splitting it where an entry ends:
// a bar, a quote or a backslash inside a keyword would upset that.
const keyword = z.string().regex(/^[^|"\\]*$/, "has a bar, quote or backslash");

// The two kinds of tag, one per tag file (tags.ts). Here, not there, so the schema
// can name them.
export type TagKind = "function" | "art";
export const TAG_KINDS = ["function", "art"] as const satisfies readonly TagKind[];

// The bulk files we load, by their type in Scryfall's bulk-data list.
export type BulkFileType = "default_cards" | "oracle_tags" | "art_tags";

// One file's entry in the bulk-data list, which must be the type asked for.
export function bulkListingShape(type: BulkFileType) {
  return z.looseObject({
    type: z.literal(type),
    updated_at: z.iso.datetime({ offset: true }),
    jsonl_download_uri: z.url(),
    compressed_size: z.int().positive(),
  });
}

export const listPageShape = z.looseObject({
  data: z.array(z.unknown()),
  has_more: z.boolean(),
  next_page: z.url().nullish(),
});

// One of Scryfall's catalogs: a list of names, never empty, each written without
// spaces at its ends and listed once, as many as Scryfall says it holds. One that
// isn't fails the run, with no odd records allowed (decision 39).
export const catalogShape = z
  .looseObject({
    object: z.literal("catalog"),
    total_values: z.int(),
    data: z
      .array(
        z
          .string()
          .min(1)
          .refine((name) => name === name.trim(), "has spaces at its ends"),
      )
      .min(1, "no types")
      .superRefine((names, context) => {
        const twice = names.find((name, index) => names.indexOf(name) !== index);
        if (twice !== undefined)
          context.addIssue({ code: "custom", message: `lists ${twice} twice` });
      }),
  })
  .refine((catalog) => catalog.data.length === catalog.total_values, {
    message: "holds a different number of entries than total_values says",
  });

export const printingShape = z
  .looseObject({
    id: scryfallId,
    oracle_id: scryfallId.nullish(),
    layout: z.string().min(1),
    name: z.string().min(1),
    set: z.string().min(1),
    collector_number: z.string().min(1),
    lang: z.string().min(1),
    released_at: date,
    // The rarity and EDHREC rank lookup columns read these as text and as an integer.
    rarity: z.string().min(1),
    edhrec_rank: z.int32().nullish(),
    // The penny rank and preview date lookup columns read these as an integer and as a
    // day (#146).
    penny_rank: z.int32().nullish(),
    preview: z.looseObject({ previewed_at: date.nullish() }).nullish(),
    finishes: z.array(z.string()),
    // The legalities and games lookup columns keep these as Scryfall's own JSON: each
    // format's legality ("legal", "banned", …) and the games the printing is in.
    legalities: z.record(z.string(), z.string()),
    games: z.array(z.string()),
    // The artist lookup columns fold the artist as text and count the artist IDs.
    artist: z.string().nullish(),
    artist_ids: z.array(scryfallId).nullish(),
    // The watermark, border and stamp lookup columns read these as text; every
    // printing has a border colour.
    watermark: z.string().nullish(),
    border_color: z.string().min(1),
    security_stamp: z.string().nullish(),
    // The frame lookup columns read the frame edition as text, which every printing
    // has, and test the frame effects list for a name.
    frame: z.string().min(1),
    frame_effects: z.array(z.string()).nullish(),
    // The meld role column reads the component of the printing's own entry in its
    // related cards, found by its name. The flag columns read true or false, and the
    // promo types column keeps the list of names.
    all_parts: z
      .array(z.looseObject({ id: scryfallId, name: z.string(), component: z.string() }))
      .nullish(),
    game_changer: z.boolean().nullish(),
    reserved: z.boolean().nullish(),
    booster: z.boolean().nullish(),
    promo: z.boolean().nullish(),
    story_spotlight: z.boolean().nullish(),
    reprint: z.boolean().nullish(),
    promo_types: z.array(z.string()).nullish(),
    // The picture flag columns read these as true or false.
    full_art: z.boolean().nullish(),
    highres_image: z.boolean().nullish(),
    textless: z.boolean().nullish(),
    oversized: z.boolean().nullish(),
    variation: z.boolean().nullish(),
    // On the printing, or on each face of a two-picture printing; a printing with no
    // pictures yet has neither.
    image_uris: pictureLinks.nullish(),
    // The present-fields column lists each of these the printing has, on the card or
    // on a face, and the card back column reads its back's ID. Each must be what
    // Scryfall documents, so a field of the wrong kind can't count as present.
    color_indicator: colours.nullish(),
    multiverse_ids: z.array(z.int()).nullish(),
    arena_id: z.int().nullish(),
    mtgo_id: z.int().nullish(),
    cardmarket_id: z.int().nullish(),
    resource_id: z.string().nullish(),
    // And the illustration IDs column, which reads it and each face's as a UUID (#116).
    illustration_id: scryfallId.nullish(),
    flavor_name: z.string().nullish(),
    printed_name: z.string().nullish(),
    printed_text: z.string().nullish(),
    card_back_id: scryfallId.nullish(),
    attraction_lights: z.array(z.int()).nullish(),
    digital: z.boolean(),
    tcgplayer_id: tcgplayerId,
    tcgplayer_etched_id: tcgplayerId,
    // The content-warning lookup column reads it as true or false.
    content_warning: z.boolean().nullish(),
    // The colour lookup columns read these lists as colour letters (decision 52);
    // a card without its own colours has them on each of its two faces instead. The
    // column takes the card's own whenever the field is there, so it may not be null.
    colors: colours.optional(),
    color_identity: colours,
    produced_mana: producedMana.nullish(),
    // The mana value column reads it as a number; a reversible card has one on each
    // side instead. As with colors, it may be left out but not null.
    cmc: z.number().optional(),
    mana_cost: cardManaCost.nullish(),
    type_line: z.string().nullish(),
    ...stats,
    // The rules text columns read it from the card, or from each face (decision 52).
    oracle_text: z.string().nullish(),
    // And the flavour text column, which not every card or face has.
    flavor_text: z.string().nullish(),
    keywords: z.array(keyword),
    // A reversible card has its oracle ID on each side instead (decision 47).
    card_faces: z
      .array(
        z.looseObject({
          // The rules text columns with ~ write each face's name as ~.
          name: z.string().min(1),
          // The face layouts column lists it, which only a reversible printing's faces have.
          layout: z.string().min(1).optional(),
          oracle_id: scryfallId.nullish(),
          colors: colours.nullish(),
          cmc: z.number().nullish(),
          mana_cost: faceManaCost.nullish(),
          type_line: z.string().nullish(),
          oracle_text: z.string().nullish(),
          flavor_text: z.string().nullish(),
          // And the watermark column, which reads each face's too.
          watermark: z.string().nullish(),
          // And the present-fields column, for those Scryfall puts on a face.
          color_indicator: colours.nullish(),
          illustration_id: scryfallId.nullish(),
          artist: z.string().nullish(),
          flavor_name: z.string().nullish(),
          printed_name: z.string().nullish(),
          printed_text: z.string().nullish(),
          // And a two-picture card's picture links.
          image_uris: pictureLinks.nullish(),
          ...stats,
        }),
      )
      // The rules text and illustration IDs columns read the first five faces only.
      .max(MOST_FACES)
      .nullish(),
  })
  .refine(
    (printing) =>
      printing.cmc != null ||
      (printing.card_faces?.length === 2 && printing.card_faces.every((face) => face.cmc != null)),
    {
      message: "missing (only a card with two faces, each with its mana value, may leave it out)",
      path: ["cmc"],
    },
  )
  // The stat columns read the first two faces only.
  .refine(
    (printing) =>
      (printing.card_faces ?? [])
        .slice(2)
        .every((face) => statFields.every((field) => face[field] == null)),
    { message: "only the first two faces may have stats", path: ["card_faces"] },
  )
  .refine(
    (printing) =>
      printing.colors != null ||
      (printing.card_faces?.length === 2 && printing.card_faces.every((face) => face.colors)),
    {
      message: "missing (only a card with two faces, each with its colours, may leave it out)",
      path: ["colors"],
    },
  )
  // The type line column takes the card's own, else joins its two sides'.
  .refine(
    (printing) =>
      printing.type_line != null ||
      (printing.card_faces?.length === 2 &&
        printing.card_faces.every((face) => face.type_line != null)),
    {
      message: "missing (only a card with two faces, each with its type line, may leave it out)",
      path: ["type_line"],
    },
  )
  // The rules text columns take each face's text, else the card's.
  .refine(
    (printing) =>
      printing.card_faces
        ? printing.card_faces.every((face) => face.oracle_text != null)
        : printing.oracle_text != null,
    {
      message: "missing (on the card, or on each face of a card with faces)",
      path: ["oracle_text"],
    },
  )
  // The flavour text column reads each face's text on a card with faces, so flavour
  // text on such a card must be on a face too. An adventure card repeats its
  // creature's there.
  .refine(
    (printing) =>
      printing.flavor_text == null ||
      !printing.card_faces ||
      printing.card_faces.some((face) => face.flavor_text === printing.flavor_text),
    { message: "on a card with faces, but on none of its faces", path: ["flavor_text"] },
  )
  .refine((printing) => printing.layout === "reversible_card" || printing.oracle_id != null, {
    message: "missing (only reversible_card may leave it out)",
    path: ["oracle_id"],
  })
  // The oracle ID formula compares the two sides, so it can't drop one quietly.
  .refine(
    (printing) => printing.layout !== "reversible_card" || printing.card_faces?.length === 2,
    {
      message: "reversible_card must have exactly two sides",
      path: ["card_faces"],
    },
  );

export const setShape = z.looseObject({
  id: scryfallId,
  code: z.string().min(1),
  name: z.string().min(1),
  set_type: z.string().min(1),
  released_at: date.nullish(),
  block_code: z.string().nullish(),
  block: z.string().nullish(),
  parent_set_code: z.string().nullish(),
  tcgplayer_id: tcgplayerId,
  icon_svg_uri: z.url(),
  digital: z.boolean(),
});

export const symbolShape = z.looseObject({
  symbol: z.string().min(1),
  english: z.string().min(1),
  svg_uri: z.url().nullish(),
  represents_mana: z.boolean(),
});

export type BulkListing = z.infer<ReturnType<typeof bulkListingShape>>;
export type ListPage = z.infer<typeof listPageShape>;
export type ScryfallPrinting = z.infer<typeof printingShape>;
export type ScryfallSet = z.infer<typeof setShape>;
export type ScryfallSymbol = z.infer<typeof symbolShape>;
