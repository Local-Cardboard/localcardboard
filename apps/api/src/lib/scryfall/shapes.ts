import { z } from "zod";
import { isStorableText, UNSTORABLE_PROBLEM } from "@/lib/parse";

// Scryfall's IDs are UUIDs; guid() checks the shape without RFC version rules.
export const scryfallId = z.guid();

const HEX_CHAR = new Uint8Array(128);
for (let c = 48; c <= 57; c++) HEX_CHAR[c] = 1;
for (let c = 65; c <= 70; c++) HEX_CHAR[c] = 1;
for (let c = 97; c <= 102; c++) HEX_CHAR[c] = 1;

export function isScryfallId(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== 36) return false;
  if (
    value.charCodeAt(8) !== 45 ||
    value.charCodeAt(13) !== 45 ||
    value.charCodeAt(18) !== 45 ||
    value.charCodeAt(23) !== 45
  ) {
    return false;
  }
  for (let i = 0; i < 36; i++) {
    if (i === 8 || i === 13 || i === 18 || i === 23) continue;
    const c = value.charCodeAt(i);
    if (c >= 128 || HEX_CHAR[c] !== 1) return false;
  }
  return true;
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
export function isNameText(value: unknown): value is string {
  return typeof value === "string" && fits(value, 800);
}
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

export type BulkListing = z.infer<ReturnType<typeof bulkListingShape>>;
export type ListPage = z.infer<typeof listPageShape>;
export type ScryfallSet = z.infer<typeof setShape>;
export type Printing = z.infer<typeof printingShape>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asciiDigit(text: string, index: number): number {
  const d = text.charCodeAt(index) - 48;
  return d >= 0 && d <= 9 ? d : -1;
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== 10) return false;
  if (value.charCodeAt(4) !== 45 || value.charCodeAt(7) !== 45) return false;
  const y0 = asciiDigit(value, 0);
  const y1 = asciiDigit(value, 1);
  const y2 = asciiDigit(value, 2);
  const y3 = asciiDigit(value, 3);
  const m0 = asciiDigit(value, 5);
  const m1 = asciiDigit(value, 6);
  const d0 = asciiDigit(value, 8);
  const d1 = asciiDigit(value, 9);
  if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0) return false;
  const year = y0 * 1000 + y1 * 100 + y2 * 10 + y3;
  if (year === 0) return false;
  const month = m0 * 10 + m1;
  if (month < 1 || month > 12) return false;
  const day = d0 * 10 + d1;
  if (day < 1) return false;
  if (day <= 28) return true;
  if (month === 2) {
    return day === 29 && year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) return day <= 30;
  return day <= 31;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1;
}

function isNullishInt32(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "number" &&
      Number.isInteger(value) &&
      value >= -2147483648 &&
      value <= 2147483647)
  );
}

function isNullishSafeInt(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "number" && Number.isSafeInteger(value))
  );
}

function isSafeIntArray(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (typeof item !== "number" || !Number.isSafeInteger(item)) return false;
  }
  return true;
}

function isStringArray(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== "string") return false;
  }
  return true;
}

function isStringRecord(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  for (const key in value) {
    if (typeof value[key] !== "string") return false;
  }
  return true;
}

function isCode(value: unknown): value is string {
  return typeof value === "string" && fits(value, 100);
}

function isNonEmptyCode(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && fits(value, 100);
}

function isPartedName(value: unknown, most: number): value is string {
  return typeof value === "string" && fits(value, most) && !value.includes("\x1f");
}

function isColours(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c !== "W" && c !== "U" && c !== "B" && c !== "R" && c !== "G") return false;
  }
  return true;
}

function isProducedMana(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c !== "W" && c !== "U" && c !== "B" && c !== "R" && c !== "G" && c !== "C" && c !== "T") {
      return false;
    }
  }
  return true;
}

function isFastUrl(value: unknown): boolean {
  if (typeof value !== "string" || value.length < 16 || !value.startsWith("https://")) return false;
  let slash = -1;
  let hasDot = false;
  for (let i = 8; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (slash === -1) {
      if (c === 47) {
        if (!hasDot || i === 8 || value.charCodeAt(i - 1) === 46) return false;
        slash = i;
      } else if (c === 46) {
        if (i === 8 || value.charCodeAt(i - 1) === 46) return false;
        hasDot = true;
      } else if (!((c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45)) {
        return false;
      }
    } else if (
      !(
        (c >= 97 && c <= 122) ||
        (c >= 65 && c <= 90) ||
        (c >= 48 && c <= 57) ||
        c === 45 ||
        c === 46 ||
        c === 47 ||
        c === 95 ||
        c === 63 ||
        c === 38 ||
        c === 61 ||
        c === 37 ||
        c === 126 ||
        c === 35
      )
    ) {
      return false;
    }
  }
  return slash !== -1 && slash + 1 < value.length;
}

function isFaceManaCost(value: string): boolean {
  let i = 0;
  while (i < value.length) {
    if (value.charCodeAt(i) !== 123) return false;
    i++;
    const start = i;
    while (i < value.length) {
      const c = value.charCodeAt(i);
      if (c === 123) return false;
      if (c === 125) break;
      i++;
    }
    if (i === start || i >= value.length) return false;
    i++;
  }
  return true;
}

function isCardManaCost(value: string): boolean {
  let i = 0;
  while (i < value.length) {
    const c = value.charCodeAt(i);
    if (c === 123) {
      i++;
      const start = i;
      while (i < value.length) {
        const ch = value.charCodeAt(i);
        if (ch === 123) return false;
        if (ch === 125) break;
        i++;
      }
      if (i === start || i >= value.length) return false;
      i++;
    } else if (
      c === 32 &&
      i + 3 < value.length &&
      value.charCodeAt(i + 1) === 47 &&
      value.charCodeAt(i + 2) === 47 &&
      value.charCodeAt(i + 3) === 32
    ) {
      i += 4;
    } else {
      return false;
    }
  }
  return true;
}

function isPictureLinks(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  return isFastUrl(value.thumb) && isFastUrl(value.grid) && isFastUrl(value.display);
}

function isKeywords(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (typeof item !== "string" || !fits(item, 200)) return false;
    for (let j = 0; j < item.length; j++) {
      const c = item.charCodeAt(j);
      if (c <= 0x1f || c === 124 || c === 34 || c === 92) return false;
    }
  }
  return true;
}

function isCardFace(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false;
  let hasName = false;
  for (const key in value) {
    const field = value[key];
    switch (key) {
      case "__proto__":
        return false;
      case "name":
        if (!isPartedName(field, 800) || field.length === 0) return false;
        hasName = true;
        break;
      case "layout":
        if (!isNonEmptyString(field)) return false;
        break;
      case "oracle_id":
      case "illustration_id":
        if (field !== null && !isScryfallId(field)) return false;
        break;
      case "colors":
      case "color_indicator":
        if (field !== null && !isColours(field)) return false;
        break;
      case "cmc":
        if (field !== null && (typeof field !== "number" || !Number.isFinite(field))) return false;
        break;
      case "mana_cost":
        if (
          field !== null &&
          (typeof field !== "string" || (field.length > 0 && !isFaceManaCost(field)))
        ) {
          return false;
        }
        break;
      case "type_line":
        if (field !== null && (typeof field !== "string" || !fits(field, 500))) return false;
        break;
      case "oracle_text":
      case "flavor_text":
      case "artist":
      case "printed_name":
      case "printed_text":
        if (field !== null && typeof field !== "string") return false;
        break;
      case "watermark":
      case "power":
      case "toughness":
      case "loyalty":
        if (field !== null && !isCode(field)) return false;
        break;
      case "flavor_name":
        if (field !== null && !isPartedName(field, 500)) return false;
        break;
      case "image_uris":
        if (field !== null && !isPictureLinks(field)) return false;
        break;
      default:
        break;
    }
  }
  return hasName;
}

const ALL_REQUIRED_PRINTING_FIELDS = (1 << 17) - 1;

/**
 * Sound fast-path validator for canonical Scryfall printings matching `printingShape`.
 * Iterates only present keys to avoid megamorphic absent-property lookups in V8, and
 * returns `undefined` on any unexpected, invalid, or edge-case input so the caller falls
 * back to `printingShape.safeParse` for exact Zod semantics and error formatting.
 */
export function fastValidatePrinting(value: unknown): Printing | undefined {
  if (!isPlainObject(value)) return undefined;

  let required = 0;
  let layout: string | undefined;
  let oracleIdPresent = false;
  let cmcPresent = false;
  let colorsPresent = false;
  let typeLinePresent = false;
  let oracleTextPresent = false;
  let flavorText: string | undefined;
  let faces: Record<string, unknown>[] | undefined;

  for (const key in value) {
    const field = value[key];
    switch (key) {
      case "__proto__":
        return undefined;
      case "id":
        if (!isScryfallId(field)) return undefined;
        required |= 1 << 0;
        break;
      case "oracle_id":
        if (field !== null) {
          if (!isScryfallId(field)) return undefined;
          oracleIdPresent = true;
        }
        break;
      case "layout":
        if (!isNonEmptyCode(field)) return undefined;
        layout = field;
        required |= 1 << 1;
        break;
      case "name":
        if (!isPartedName(field, 800) || field.length === 0) return undefined;
        required |= 1 << 2;
        break;
      case "set":
        if (!isNonEmptyCode(field)) return undefined;
        required |= 1 << 3;
        break;
      case "set_id":
        if (!isScryfallId(field)) return undefined;
        required |= 1 << 4;
        break;
      case "collector_number":
        if (!isNonEmptyCode(field)) return undefined;
        required |= 1 << 5;
        break;
      case "lang":
        if (!isNonEmptyString(field)) return undefined;
        required |= 1 << 6;
        break;
      case "released_at":
        if (!isValidDate(field)) return undefined;
        required |= 1 << 7;
        break;
      case "rarity":
        if (!isNonEmptyString(field)) return undefined;
        required |= 1 << 8;
        break;
      case "edhrec_rank":
      case "penny_rank":
      case "tcgplayer_id":
      case "tcgplayer_etched_id":
        if (!isNullishInt32(field)) return undefined;
        break;
      case "preview":
        if (field !== null) {
          if (!isPlainObject(field)) return undefined;
          const previewedAt = field.previewed_at;
          if (previewedAt != null && !isValidDate(previewedAt)) return undefined;
        }
        break;
      case "finishes":
        if (!isStringArray(field)) return undefined;
        required |= 1 << 9;
        break;
      case "legalities":
        if (!isStringRecord(field)) return undefined;
        required |= 1 << 10;
        break;
      case "games":
        if (!isStringArray(field)) return undefined;
        required |= 1 << 11;
        break;
      case "artist":
      case "resource_id":
      case "printed_text":
        if (field !== null && typeof field !== "string") return undefined;
        break;
      case "artist_ids":
        if (!Array.isArray(field) || field.length > MOST_ARTISTS) return undefined;
        for (let i = 0; i < field.length; i++) {
          if (!isScryfallId(field[i])) return undefined;
        }
        break;
      case "watermark":
      case "security_stamp":
      case "power":
      case "toughness":
      case "loyalty":
        if (field !== null && !isCode(field)) return undefined;
        break;
      case "border_color":
        if (!isNonEmptyCode(field)) return undefined;
        required |= 1 << 12;
        break;
      case "frame":
        if (!isNonEmptyString(field)) return undefined;
        required |= 1 << 13;
        break;
      case "frame_effects":
        if (field !== null && !isStringArray(field)) return undefined;
        break;
      case "all_parts":
        if (field !== null) {
          if (!Array.isArray(field)) return undefined;
          for (let i = 0; i < field.length; i++) {
            const part = field[i];
            if (
              !isPlainObject(part) ||
              !isScryfallId(part.id) ||
              typeof part.name !== "string" ||
              typeof part.component !== "string"
            ) {
              return undefined;
            }
          }
        }
        break;
      case "game_changer":
      case "reserved":
      case "booster":
      case "promo":
      case "story_spotlight":
      case "reprint":
      case "full_art":
      case "highres_image":
      case "textless":
      case "oversized":
      case "variation":
      case "content_warning":
        if (field !== null && typeof field !== "boolean") return undefined;
        break;
      case "digital":
        if (typeof field !== "boolean") return undefined;
        required |= 1 << 14;
        break;
      case "promo_types":
        if (
          !isStringArray(field) ||
          (field.length > 0 && !fits(JSON.stringify(field), PROMO_TYPES_BYTES))
        ) {
          return undefined;
        }
        break;
      case "image_uris":
        if (field !== null && !isPictureLinks(field)) return undefined;
        break;
      case "color_indicator":
        if (field !== null && !isColours(field)) return undefined;
        break;
      case "multiverse_ids":
      case "attraction_lights":
        if (field !== null && !isSafeIntArray(field)) return undefined;
        break;
      case "arena_id":
      case "mtgo_id":
      case "cardmarket_id":
        if (!isNullishSafeInt(field)) return undefined;
        break;
      case "illustration_id":
      case "card_back_id":
        if (field !== null && !isScryfallId(field)) return undefined;
        break;
      case "flavor_name":
        if (field !== null && !isPartedName(field, 800)) return undefined;
        break;
      case "printed_name":
        if (field !== null && !isNameText(field)) return undefined;
        break;
      case "colors":
        if (!isColours(field)) return undefined;
        colorsPresent = true;
        break;
      case "color_identity":
        if (!isColours(field)) return undefined;
        required |= 1 << 15;
        break;
      case "produced_mana":
        if (field !== null && !isProducedMana(field)) return undefined;
        break;
      case "cmc":
        if (typeof field !== "number" || !Number.isFinite(field)) return undefined;
        cmcPresent = true;
        break;
      case "mana_cost":
        if (
          field !== null &&
          (typeof field !== "string" || (field.length > 0 && !isCardManaCost(field)))
        ) {
          return undefined;
        }
        break;
      case "type_line":
        if (field !== null) {
          if (typeof field !== "string" || !fits(field, 1000)) return undefined;
          typeLinePresent = true;
        }
        break;
      case "oracle_text":
        if (field !== null) {
          if (typeof field !== "string") return undefined;
          oracleTextPresent = true;
        }
        break;
      case "flavor_text":
        if (field !== null) {
          if (typeof field !== "string") return undefined;
          flavorText = field;
        }
        break;
      case "keywords":
        if (!isKeywords(field)) return undefined;
        required |= 1 << 16;
        break;
      case "card_faces":
        if (!Array.isArray(field) || field.length < 1 || field.length > MOST_FACES) {
          return undefined;
        }
        for (let i = 0; i < field.length; i++) {
          if (!isCardFace(field[i])) return undefined;
        }
        faces = field as Record<string, unknown>[];
        break;
      default:
        break;
    }
  }

  if (required !== ALL_REQUIRED_PRINTING_FIELDS) return undefined;

  // The eight cross-field refinements of printingShape.
  if (!cmcPresent && !(faces?.length === 2 && faces[0]!.cmc != null && faces[1]!.cmc != null)) {
    return undefined;
  }
  if (faces && faces.length > 2) {
    for (let i = 2; i < faces.length; i++) {
      const face = faces[i]!;
      if (face.power != null || face.toughness != null || face.loyalty != null) return undefined;
    }
  }
  if (!colorsPresent && !(faces?.length === 2 && faces[0]!.colors && faces[1]!.colors)) {
    return undefined;
  }
  if (
    !typeLinePresent &&
    !(faces?.length === 2 && faces[0]!.type_line != null && faces[1]!.type_line != null)
  ) {
    return undefined;
  }
  if (faces) {
    for (let i = 0; i < faces.length; i++) {
      if (faces[i]!.oracle_text == null) return undefined;
    }
  } else if (!oracleTextPresent) {
    return undefined;
  }
  if (flavorText !== undefined && faces) {
    let matched = false;
    for (let i = 0; i < faces.length; i++) {
      if (faces[i]!.flavor_text === flavorText) {
        matched = true;
        break;
      }
    }
    if (!matched) return undefined;
  }
  if (layout !== "reversible_card" && !oracleIdPresent) return undefined;
  if (layout === "reversible_card" && faces?.length !== 2) return undefined;

  return value as Printing;
}
