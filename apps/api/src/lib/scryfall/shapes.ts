import { z } from "zod";
import { isStorableText, UNSTORABLE_PROBLEM } from "@/lib/parse";

// Scryfall's IDs are UUIDs; guid() checks the shape without RFC version rules.
export const scryfallId = z.guid();

export function isScryfallId(value: unknown): value is string {
  return scryfallId.safeParse(value).success;
}

const tcgplayerId = z.int32().nullish();

// A date Postgres can store: the ISO check alone lets year 0 through.
const date = z.iso.date().refine((value) => !value.startsWith("0000-"), "year 0 doesn't exist");

// A list of Scryfall's colour letters, and of the mana a card makes: the colours and
// C for colourless (the produced-mana lookup column has a bit for each), and T for
// Sole Performer's tap mana, which sets no bit: Scryfall's produces: finds it with no
// mana colour either.
const colours = z.array(z.enum(["W", "U", "B", "R", "G"]));
const producedMana = z.array(z.enum(["W", "U", "B", "R", "G", "C", "T"]));

// Postgres refuses an index entry of more than about 2,700 bytes and a number of more than
// 131,072 digits, and one refused row stops the whole file. A field past these limits makes
// its printing or tag one odd record instead. Each limit is several times the longest value
// known: the longest name has 141 characters.
const fits = (text: string, most: number) =>
  // A UTF-16 unit takes 3 bytes at most, so most texts needn't be measured.
  text.length * 3 <= most || Buffer.byteLength(text) <= most;
const atMost = (most: number) =>
  z.string().refine((text) => fits(text, most), `longer than ${most} bytes`);

// Folding a name splits its letters from their marks, which can make it three times as long.
export const nameText = atMost(800);
// The exact names index parts a name's faces with U+001F.
const partedName = (most: number) => atMost(most).regex(/^[^\x1f]*$/, "has U+001F");
const printingName = partedName(800);
// A card without a flavour name of its own is found by those of its faces, joined.
const faceFlavorName = partedName(500);
// One index entry (card_printing_joke_idx) holds four codes, the type line and the promo
// types. A reversible card's type line is its two sides' joined.
const code = atMost(100);
const typeLine = atMost(1000);
const faceTypeLine = atMost(500);
const PROMO_TYPES_BYTES = 800;
// Their count is stored in 16 bits.
const MOST_ARTISTS = 1000;

const stats = {
  power: code.nullish(),
  toughness: code.nullish(),
  loyalty: code.nullish(),
};
const statFields = Object.keys(stats) as (keyof typeof stats)[];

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

// The folded keywords column reads the list's JSON text, where these mark or escape a keyword.
const keyword = atMost(200).regex(
  /^[^|"\\\x00-\x1f]*$/,
  "has a bar, quote, backslash or control character",
);

export type TagKind = "function" | "art";
export const TAG_KINDS = ["function", "art"] as const satisfies readonly TagKind[];

export type BulkFileType = "default_cards" | "oracle_tags" | "art_tags" | "rulings";

// Text Postgres can store, for a field stored as text: half of a surrogate pair would be
// stored as U+FFFD without a word, and U+0000 refused.
const storable = <T extends z.ZodType<string>>(text: T) =>
  text.refine(isStorableText, UNSTORABLE_PROBLEM);

export function bulkListingShape(type: BulkFileType) {
  return z.looseObject({
    type: z.literal(type),
    updated_at: z.iso.datetime({ offset: true }),
    jsonl_download_uri: storable(z.url()),
    compressed_size: z.int().positive(),
  });
}

export const listPageShape = z.looseObject({
  data: z.array(z.unknown()),
  has_more: z.boolean(),
  next_page: z.url().nullish(),
});

export const catalogShape = z
  .looseObject({
    object: z.literal("catalog"),
    total_values: z.int(),
    data: z
      .array(
        storable(z.string().min(1)).refine(
          (name) => name === name.trim(),
          "has spaces at its ends",
        ),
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
    layout: code.min(1),
    name: printingName.min(1),
    set: code.min(1),
    set_id: scryfallId,
    collector_number: code.min(1),
    lang: z.string().min(1),
    released_at: date,
    rarity: z.string().min(1),
    edhrec_rank: z.int32().nullish(),
    penny_rank: z.int32().nullish(),
    preview: z.looseObject({ previewed_at: date.nullish() }).nullish(),
    finishes: z.array(z.string()),
    legalities: z.record(z.string(), z.string()),
    games: z.array(z.string()),
    artist: z.string().nullish(),
    // The artist count column counts the list, which fails on a null one and with it the
    // whole night's insert. So it may be left out but not null.
    artist_ids: z.array(scryfallId).max(MOST_ARTISTS).optional(),
    watermark: code.nullish(),
    border_color: code.min(1),
    security_stamp: code.nullish(),
    frame: z.string().min(1),
    frame_effects: z.array(z.string()).nullish(),
    all_parts: z
      .array(z.looseObject({ id: scryfallId, name: z.string(), component: z.string() }))
      .nullish(),
    game_changer: z.boolean().nullish(),
    reserved: z.boolean().nullish(),
    booster: z.boolean().nullish(),
    promo: z.boolean().nullish(),
    story_spotlight: z.boolean().nullish(),
    reprint: z.boolean().nullish(),
    // The ff nickname word reads the list's entries, which fails on a null one and with it
    // every is:ff search. So it may be left out but not null.
    promo_types: z
      .array(z.string())
      .refine(
        (types) => types.length === 0 || fits(JSON.stringify(types), PROMO_TYPES_BYTES),
        `longer than ${PROMO_TYPES_BYTES} bytes`,
      )
      .optional(),
    full_art: z.boolean().nullish(),
    highres_image: z.boolean().nullish(),
    textless: z.boolean().nullish(),
    oversized: z.boolean().nullish(),
    variation: z.boolean().nullish(),
    // On the printing, or on each face of a two-picture printing; a printing with no
    // pictures yet has neither.
    image_uris: pictureLinks.nullish(),
    color_indicator: colours.nullish(),
    multiverse_ids: z.array(z.int()).nullish(),
    arena_id: z.int().nullish(),
    mtgo_id: z.int().nullish(),
    cardmarket_id: z.int().nullish(),
    resource_id: z.string().nullish(),
    illustration_id: scryfallId.nullish(),
    flavor_name: printingName.nullish(),
    printed_name: nameText.nullish(),
    printed_text: z.string().nullish(),
    card_back_id: scryfallId.nullish(),
    attraction_lights: z.array(z.int()).nullish(),
    digital: z.boolean(),
    tcgplayer_id: tcgplayerId,
    tcgplayer_etched_id: tcgplayerId,
    content_warning: z.boolean().nullish(),
    // The faceColors column falls back to the faces only when colors is absent.
    // A present field can't be null.
    colors: colours.optional(),
    color_identity: colours,
    produced_mana: producedMana.nullish(),
    // The mana value column reads it as a number; a reversible card has one on each
    // side instead. As with colors, it may be left out but not null.
    cmc: z.number().optional(),
    mana_cost: cardManaCost.nullish(),
    type_line: typeLine.nullish(),
    ...stats,
    oracle_text: z.string().nullish(),
    flavor_text: z.string().nullish(),
    keywords: z.array(keyword),
    // A reversible card has its oracle ID on each side instead. The rules
    // text, flavour text and mana cost columns read the faces whenever the field is
    // there, so it may be left out but not null or empty.
    card_faces: z
      .array(
        z.looseObject({
          name: printingName.min(1),
          // The face layouts column lists it, which only a reversible printing's faces have.
          layout: z.string().min(1).optional(),
          oracle_id: scryfallId.nullish(),
          colors: colours.nullish(),
          cmc: z.number().nullish(),
          mana_cost: faceManaCost.nullish(),
          type_line: faceTypeLine.nullish(),
          oracle_text: z.string().nullish(),
          flavor_text: z.string().nullish(),
          watermark: code.nullish(),
          color_indicator: colours.nullish(),
          illustration_id: scryfallId.nullish(),
          artist: z.string().nullish(),
          flavor_name: faceFlavorName.nullish(),
          printed_name: z.string().nullish(),
          printed_text: z.string().nullish(),
          image_uris: pictureLinks.nullish(),
          ...stats,
        }),
      )
      .min(1)
      .max(MOST_FACES)
      .optional(),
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
export type ScryfallSet = z.infer<typeof setShape>;
export type ScryfallSymbol = z.infer<typeof symbolShape>;
