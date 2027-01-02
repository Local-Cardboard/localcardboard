import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import {
  bigint,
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
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { Ruling } from "@/lib/contract";
import { scryfallLanguages } from "@/lib/scryfall/languages";
import { MOST_FACES, TAG_KINDS, type TagKind } from "@/lib/scryfall/shapes";
import { COLOUR_BITS, COLOURLESS_MANA_BIT } from "@/lib/search/colours";
import { eventFormats, inventoryRoutes, type Hours } from "@/lib/shop-file";
import { foldLettersAndDigits, foldName, nameAsMatched, unaccentedLower } from "./fold";
import { geographyPoint } from "./geography";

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
    hours: jsonb().$type<Hours>(),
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
    dayOfWeek: smallint("day_of_week").notNull(),
    startsAt: time("starts_at").notNull(),
    format: eventFormat().notNull(),
    name: text(),
    feeCents: integer("fee_cents"),
    note: text(),
  },
  (table) => [
    index("shop_weekly_event_shop_id_idx").on(table.shopId),
    check("shop_weekly_event_day_of_week", sql`${table.dayOfWeek} BETWEEN 1 AND 7`),
    check("shop_weekly_event_fee_cents", sql`${table.feeCents} >= 0`),
  ],
);

type ScryfallObject = Record<string, unknown>;

// `::date` isn't allowed in a generated column; make_date is. Null stays null.
function isoDate(field: string): SQL {
  const value = sql.raw(field);
  return sql`make_date(split_part(${value}, '-', 1)::int,
  split_part(${value}, '-', 2)::int,
  split_part(${value}, '-', 3)::int)`;
}
const releasedAt = isoDate("data->>'released_at'");

const UUID_PATTERN = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

// A true-or-false field of the stored object; false when Scryfall leaves it out.
function flag(field: string): SQL {
  const value = sql.raw(`data->>'${field}'`);
  return sql`COALESCE((${value})::boolean, false)`;
}

// Its own part in a meld: meld_part or meld_result, the component of the entry in its
// related cards that has its name; null when it isn't one. A reprint's related cards
// list the first printing's IDs (sld 1336b lists emn 15b's), so its name finds its
// entry and its ID wouldn't.
const ownMeldEntry = sql.raw(
  `'$.all_parts[*] ? (@.name == $name && (@.component == "meld_part" || @.component == "meld_result")).component'`,
);
const ownName = sql`jsonb_object(ARRAY['name', data->>'name'])`;
const meldRole = sql`jsonb_path_query_first(data, ${ownMeldEntry}, ${ownName}) #>> '{}'`;

export const PRESENT_FIELD_NAMES = [
  "color_indicator",
  "watermark",
  "multiverse_ids",
  "arena_id",
  "mtgo_id",
  "tcgplayer_id",
  "cardmarket_id",
  "resource_id",
  "illustration_id",
  "artist",
  "flavor_text",
  "flavor_name",
  "printed_name",
  "printed_text",
  "all_parts",
  "card_back_id",
  "attraction_lights",
  "security_stamp",
] as const;
export type PresentField = (typeof PRESENT_FIELD_NAMES)[number];

// A value that counts: not null and not "", and, in a list, each entry (lax mode reads
// a list's entries, so an empty list has none). Scryfall writes no artist as "". Each kind
// is tested on its own, as comparing a number with "" is neither true nor false.
const COUNTS = `@.type() != "null" && !(@.type() == "string" && @ == "")`;

// The fields among those the printing has, on the card or on any face, in the order
// listed. Each is picked by name, as no built-in function filters a JSON object's keys
// into a text[] without a subquery.
const fieldChecks = PRESENT_FIELD_NAMES.map((field) => {
  const onCardOrFace = `'$ ? (exists(@.${field} ? (${COUNTS})) || exists(@.card_faces[*].${field} ? (${COUNTS})))'`;
  return `CASE WHEN jsonb_path_exists(data, ${onCardOrFace}) THEN '${field}' END`;
});
const presentFields = sql.raw(`array_remove(ARRAY[${fieldChecks.join(", ")}], NULL)`);

// The printing's illustration ID, then each face's, each kept only where it first
// appears: a split, flip or adventure card repeats its own on its first face, and some
// two-faced tokens and art cards show one picture on both.
// array_position finds an ID among those before it, and a missing one among missing
// ones, so each appears once and array_remove drops the missing. Each face is picked by
// number, as no built-in function maps a JSON list to a uuid[] without a subquery.
const illustrationIdsInOrder = [
  "data",
  ...Array.from({ length: MOST_FACES }, (_, face) => `data->'card_faces'->${face}`),
].map((object) => `(${object}->>'illustration_id')::uuid`);
const firstAppearances = illustrationIdsInOrder.map((id, n) => {
  if (n === 0) return id;
  const before = illustrationIdsInOrder.slice(0, n).join(", ");
  return `CASE WHEN array_position(ARRAY[${before}], ${id}) IS NULL THEN ${id} END`;
});
const illustrationIds = sql.raw(`array_remove(ARRAY[${firstAppearances.join(", ")}], NULL)`);

function colourBits(list: SQL, bits: Record<string, number>): SQL {
  const terms = Object.entries(bits).map(([letter, bit]) => {
    const quotedLetter = sql.raw(`'${letter}'`);
    const bitValue = sql.raw(String(bit));
    return sql`(${list} ? ${quotedLetter})::int * ${bitValue}`;
  });
  const sum = sql.join(terms, sql` + `);
  return sql`(${sum})::smallint`;
}

const faceColours = (face: number) =>
  colourBits(sql.raw(`data->'card_faces'->${face}->'colors'`), COLOUR_BITS);
const cardColours = colourBits(sql`data->'colors'`, COLOUR_BITS);
const frontColours = faceColours(0);
const backColours = faceColours(1);
const colourIdentity = colourBits(sql`data->'color_identity'`, COLOUR_BITS);
const producedManaBits = colourBits(sql`data->'produced_mana'`, {
  ...COLOUR_BITS,
  C: COLOURLESS_MANA_BIT,
});

// A stat as Scryfall prints it, as a number search can compare. Values that aren't
// numbers follow one rule, worked out from Scryfall's own search:
// - the marks *, X, ? and ² count for nothing, and so does a sign they leave at the
//   end: *, X, ? and *² are 0, 1+* is 1, 7-* is 7 and *+1 is 1;
// - ∞ is infinity, above every number;
// - signs and halves count as written: +1 is 1, -1 is -1, .5 is a half;
// - anything else, such as 1d4+1, is no number: it matches no comparison, so a
//   negated stat word keeps the card.
// A face without the stat is null, and matches no comparison either.
function statNumber(text: string): SQL {
  const marksGone = `regexp_replace(translate(${text}, '*X?²', ''), '[+-]$', '')`;
  return sql.raw(`CASE WHEN ${text} = '∞' THEN 'Infinity'::numeric
    WHEN ${marksGone} = '' THEN 0
    WHEN ${marksGone} ~ ${STAT_NUMBER} THEN (${marksGone})::numeric END`);
}

const STAT_NUMBER = "'^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$'";

function faceStats(field: string): SQL {
  const card = statNumber(`data->>'${field}'`);
  const front = statNumber(`data->'card_faces'->0->>'${field}'`);
  const back = statNumber(`data->'card_faces'->1->>'${field}'`);
  return sql`ARRAY[${card}, ${front},
    ${back}]`;
}

// The mana costs of the faces that pass `filter` (a JSON path filter on one face, or
// on a card without faces), or one empty cost when none does. JSON path functions are
// the built-in ones that pick list entries without a subquery.
function costsOf(filter: string): SQL {
  const faces = `'$.card_faces[*] ? (${filter}).mana_cost'`;
  const card = `'$ ? (!exists(@.card_faces) && ${filter}).mana_cost'`;
  return sql.raw(`CASE WHEN jsonb_path_exists(data, ${faces}) THEN jsonb_path_query_array(data, ${faces})
    WHEN jsonb_path_exists(data, ${card}) THEN jsonb_path_query_array(data, ${card})
    ELSE '[""]'::jsonb END`);
}

// Reminder text: a stretch in brackets, one bracket inside another included, and the
// space before it, as Scryfall drops them.
const REMINDER_TEXT = String.raw`' ?\((?:[^()]|\([^()]*\))*\)'`;

// A text field of each face, or of the card when it has no faces, after `edit`
// (which is also given the face's JSON object): one entry per face, as rules text is
// searched one face at a time (research note §2, q38). Each face is picked by number,
// as no built-in function maps a JSON list to a text[] without a subquery.
function faceTexts(
  field: string,
  edit: (text: string, face: string) => string = (text) => text,
): SQL {
  const faces = Array.from({ length: MOST_FACES }, (_, number) => {
    const face = `data->'card_faces'->${number}`;
    return edit(`${face}->>'${field}'`, face);
  });
  return sql.raw(`CASE WHEN data ? 'card_faces' THEN array_remove(ARRAY[${faces.join(", ")}], NULL)
    ELSE ARRAY[${edit(`data->>'${field}'`, "data")}] END`);
}

const withoutReminderText = (text: string) => `regexp_replace(${text}, ${REMINDER_TEXT}, '', 'g')`;

// The words that make "this <word>" the card itself, as ~ matches it on Scryfall. Other
// words, such as planeswalker, room and emblem, don't.
const SELF_WORDS = [
  ...["creature", "land", "artifact", "enchantment", "battle", "spell", "card", "permanent"],
  ...["token", "aura", "equipment", "vehicle", "saga", "siege", "class", "case", "mount"],
  ...["attraction", "contraption", "spacecraft", "planet", "dungeon"],
];

// One more choice for the pattern that finds the card's name in its rules text: "|"
// and the name with every mark backslashed, so it matches literally. A name holding
// "." or "!" is left out, as Scryfall leaves it (Kaboom! isn't found by its name).
const orName = (name: string) =>
  String.raw`CASE WHEN ${name} ~ '[.!]' THEN '' ELSE '|' || regexp_replace(${name}, '[^[:alnum:][:space:]]', '\\\&', 'g') END`;

// Rules text with the card itself written ~, as ~ in o: and fo: matches it (research
// note §2, q16 and q39): the card's full name, the face's own name and the part of it
// before the first ", ", " of " or " the " ("Alirios" for Alirios, Enraptured), as
// whole words with their capitals as written, and "this <word>" for
// the words above. Any other short name stays as written (Edgar Markov's "Whenever
// Edgar attacks"). The pattern's first choice is ~ itself, so it holds at least one.
const withCardAsTilde = (text: string, face: string) => {
  const names = [
    `data->>'name'`,
    `${face}->>'name'`,
    `regexp_replace(${face}->>'name', '(?:, | of | the ).*$', '')`,
  ]
    .map(orName)
    .join(" || ");
  const named = `regexp_replace(${text}, '(?<![[:alnum:]])(?:~' || ${names} || ')(?![[:alnum:]])', '~', 'g')`;
  return `regexp_replace(${named}, '\\mthis (?:${SELF_WORDS.join("|")})\\M', '~', 'gi')`;
};

const permanentTypes = ["Artifact", "Battle", "Creature", "Enchantment", "Land", "Planeswalker"];
const anyPermanentType = permanentTypes.join("|");
const permanentWithCost = `@.mana_cost != "" && @.type_line like_regex "^[^—]*(${anyPermanentType})"`;

const keywordsLowered = unaccentedLower(sql`data->>'keywords'`);
const flavorTexts = faceTexts("flavor_text");

// A printing's flavour name as Scryfall's name words read it (#614; research note §2,
// "Flavour names"). The flavour name index is built on `folded` where `present`,
// so a condition that spells either any other way misses it. `folded`
// tests `present` first, from the row: Postgres may compute it, leaving `present` out,
// for every printing another index returns.
export function flavorNameOf(printing: { data: SQLWrapper; presentFields: SQLWrapper }) {
  const { data, presentFields } = printing;
  const faces = Array.from({ length: MOST_FACES }, (_, number) => {
    const face = sql.raw(String(number));
    return sql`COALESCE(' // ' || (${data}->'card_faces'->${face}->>'flavor_name'), '')`;
  });
  const joinedFaces = sql`NULLIF(substr(${sql.join(faces, sql` || `)}, 5), '')`;
  const own = sql`NULLIF(${data}->>'flavor_name', '')`;
  const whole = sql`COALESCE(${own}, ${joinedFaces})`;
  const present = sql`${presentFields} @> ARRAY['flavor_name']::text[]`;
  const foldedOf = (name: SQL) => sql`CASE WHEN ${present} THEN ${foldName(name)} END`;
  return {
    present,
    whole,
    front: sql`COALESCE(${own}, ${data}->'card_faces'->0->>'flavor_name')`,
    folded: foldedOf(whole),
    // As it was before an empty name of the card's own gave way to its faces' names.
    foldedBefore: foldedOf(sql`COALESCE(${data}->>'flavor_name', ${joinedFaces})`),
  };
}

const FACE_BREAK = sql.raw("E'\\x1f'");
const FACE_SEPARATOR = sql.raw("' // '");

export function hasOnlyWholeName(name: SQL): SQL {
  return sql`strpos(${name}, ${FACE_SEPARATOR}) = 0 AND strpos(${name}, ${FACE_BREAK}) = 0`;
}

// A face can itself contain " // " on a printing with more than one face.
// Read the face JSON only for names with at least two separators, so scans for
// negated exact names usually need only the stored name.
//
// A card name's index holds the pieces between separators too. A flavour name is split
// only between faces: not at all on a card without them, and into the faces' own names
// when those make up the whole. Otherwise only its separators can show its faces.
export function exactNamesOf(
  printing: { name: SQLWrapper; data: SQLWrapper },
  faceField: "name" | "flavor_name" = "name",
): SQL {
  const { name, data } = printing;
  const field = sql.raw(`'${faceField}'`);
  const parts = sql`replace(${name}, ${FACE_SEPARATOR}, ${FACE_BREAK})`;
  const recordedFaces = sql.join(
    Array.from({ length: MOST_FACES }, (_, number) => {
      const face = sql.raw(String(number));
      return sql`COALESCE(${FACE_BREAK} || (${data}->'card_faces'->${face}->>${field}), '')`;
    }),
    sql` || `,
  );
  let faces = sql`${parts} || CASE WHEN ${name} LIKE '% // % // %'
        THEN ${recordedFaces} ELSE '' END`;
  if (faceField === "flavor_name") {
    const recorded = sql`substr(${recordedFaces}, 2)`;
    faces = sql`CASE WHEN NOT ${data} ? 'card_faces' THEN ${name}
      WHEN replace(${recorded}, ${FACE_BREAK}, ${FACE_SEPARATOR}) = ${name} THEN ${recorded}
      ELSE ${faces} END`;
  }
  return sql`(string_to_array(${nameAsMatched(faces)}, ${FACE_BREAK}) || ${nameAsMatched(sql`${printing.name}`)})`;
}

export const STANDARD_CARD_BACK = "0aeebaf5-8c7d-4636-9e82-8c27447861f7";

export function indexedRulesText(printing: { faceOracleText: SQLWrapper }): SQL {
  const faces = Array.from({ length: MOST_FACES }, (_, number) => {
    const index = sql.raw(String(number + 1));
    return sql`coalesce((${printing.faceOracleText})[${index}], '')`;
  });
  return sql`(${sql.join(faces, sql` || ' ' || `)})`;
}

export function indexedFullRulesText(printing: { faceFullOracleText: SQLWrapper }): SQL {
  const faces = Array.from({ length: MOST_FACES }, (_, number) => {
    const index = sql.raw(String(number + 1));
    return sql`coalesce((${printing.faceFullOracleText})[${index}], '')`;
  });
  return sql`(${sql.join(faces, sql` || ' ' || `)})`;
}

export function indexedFlavorText(printing: { faceFlavorText: SQLWrapper }): SQL {
  const faces = Array.from({ length: MOST_FACES }, (_, number) => {
    const index = sql.raw(String(number + 1));
    return sql`coalesce((${printing.faceFlavorText})[${index}], '')`;
  });
  return sql`(${sql.join(faces, sql` || ' ' || `)})`;
}

export function isFinalFantasy(printing: { promoTypes: SQLWrapper }): SQL {
  return sql`jsonb_path_exists(${printing.promoTypes}, '$[*] ? (@ like_regex "^ff[ivx]+$")')`;
}

export function hasRestrictedLegality(printing: { legalities: SQLWrapper }): SQL {
  return sql`jsonb_path_exists(${printing.legalities}, '$.* ? (@ == "banned" || @ == "restricted")')`;
}

export function mightGiveType(printing: { faceTildeOracleText: SQLWrapper }): SQL {
  const faces = Array.from({ length: MOST_FACES }, (_, number) => {
    const index = sql.raw(String(number + 1));
    return sql`(${printing.faceTildeOracleText})[${index}] LIKE '%~ is also a%'`;
  });
  return sql`(${sql.join(faces, sql` OR `)})`;
}

// A Phyrexian symbol ends in /P ({W/P}, {G/U/P}), which the paw print {P} doesn't.
// Expanded across each face so card_printing_phyrexian_idx can index it directly.
export function isPhyrexian(printing: {
  faceManaCost: SQLWrapper;
  faceFullOracleText: SQLWrapper;
}): SQL {
  const frontCost = sql`COALESCE(${printing.faceManaCost}->>0, '') ~* '/P\\}'`;
  const faces = Array.from({ length: MOST_FACES }, (_, number) => {
    const index = sql.raw(String(number + 1));
    return sql`COALESCE((${printing.faceFullOracleText})[${index}], '') ~* '/P\\}'`;
  });
  return sql`(${frontCost} OR ${sql.join(faces, sql` OR `)})`;
}

// Highest stat value across the card and its first two faces (shapes.ts restricts stats to
// those two faces, so face_power/face_toughness/face_loyalty always have three entries).
export function maxStat(stats: SQLWrapper): SQL {
  return sql`GREATEST((${stats})[1], (${stats})[2], (${stats})[3])`;
}

// A mode line in a card's rules text: a bullet, Spree's + cost, or any number of paw prints.
// Joining the faces into one regex keeps the top-level operator `~` (so Postgres estimates
// ~0.5% selectivity instead of 97% for five OR'd COALESCE expressions) while staying non-null.
const MODE_LINE = String.raw`(^|\n)(•|\+ \{|(\{P\})+ —)`;

export function isModal(printing: { faceFullOracleText: SQLWrapper }): SQL {
  const faces = Array.from({ length: MOST_FACES }, (_, number) => {
    const index = sql.raw(String(number + 1));
    return sql`COALESCE((${printing.faceFullOracleText})[${index}], '')`;
  });
  return sql`((${sql.join(faces, sql` || E'\\n' || `)}) ~ '${sql.raw(MODE_LINE)}')`;
}

// A face mana cost that isn't in canonical single-generic-first form: a numeric symbol after
// another symbol ({X}{1}{B}, {1}{1}, {2}{C}{C}{C}{2}), a leading zero ({01}), or {0} beside
// another symbol ({0}{W}). Only ~173 paper printings match, so exact m= queries with one
// symbol kind combine the face_mana_cost GIN index with this tiny partial index.
const NON_CANONICAL_MANA_COST = String.raw`(\}[^\x1f]*\{[0-9]+\}|\{0[0-9]+\}|\{0\}\{|\}\{0\})`;

export function hasNonCanonicalManaCost(printing: { faceManaCost: SQLWrapper }): SQL {
  const faces = Array.from({ length: MOST_FACES }, (_, number) => {
    const face = sql.raw(String(number));
    return sql`COALESCE(${printing.faceManaCost}->>${face}, '')`;
  });
  return sql`((${sql.join(faces, sql` || E'\\x1f' || `)}) ~ '${sql.raw(NON_CANONICAL_MANA_COST)}')`;
}

// The importer skips unchanged Scryfall objects. Change lookup formulas in a
// migration so Postgres recomputes the generated columns for existing rows too.
export const cardPrinting = pgTable(
  "card_printing",
  {
    scryfallId: uuid("scryfall_id")
      .primaryKey()
      .generatedAlwaysAs(sql`(data->>'id')::uuid`),
    // A reversible card has it only on each of its two sides, and takes it when the
    // sides agree. Null only if they don't.
    oracleId: uuid("oracle_id").generatedAlwaysAs(
      sql`COALESCE((data->>'oracle_id')::uuid,
        CASE WHEN jsonb_array_length(data->'card_faces') = 2
              AND data->'card_faces'->0->>'oracle_id' = data->'card_faces'->1->>'oracle_id'
             THEN (data->'card_faces'->0->>'oracle_id')::uuid END)`,
    ),
    name: text()
      .notNull()
      .generatedAlwaysAs(sql`data->>'name'`),
    foldedName: text("folded_name")
      .notNull()
      .generatedAlwaysAs(foldName(sql`data->>'name'`)),
    contentWarning: boolean("content_warning").notNull().generatedAlwaysAs(flag("content_warning")),
    // The colours of each face, as bits, so a colour word can match either face
    // (research note §7): one entry when Scryfall gives the whole card's colours, as
    // it does for a split card, else one per face.
    faceColors: smallint("face_colors")
      .array()
      .notNull()
      .generatedAlwaysAs(
        sql`CASE WHEN data ? 'colors' THEN ARRAY[${cardColours}]
          ELSE ARRAY[${frontColours}, ${backColours}] END`,
      ),
    colorIdentity: smallint("color_identity").notNull().generatedAlwaysAs(colourIdentity),
    producedMana: smallint("produced_mana")
      .notNull()
      .generatedAlwaysAs(sql`COALESCE(${producedManaBits}, 0)`),
    // The mana value: one entry, the whole card's, as for a split card (research note
    // §7, q37); one per face only for a reversible card, whose sides each have their own.
    faceManaValue: numeric("face_mana_value")
      .array()
      .notNull()
      .generatedAlwaysAs(
        sql`CASE WHEN data ? 'cmc' THEN ARRAY[(data->>'cmc')::numeric]
          ELSE ARRAY[(data->'card_faces'->0->>'cmc')::numeric, (data->'card_faces'->1->>'cmc')::numeric] END`,
      ),
    // The mana cost of each face that has one, as Scryfall prints it ({2}{R}), so a
    // mana word can match either face (research note §7): a transform card's back has
    // no cost of its own. A card with no cost on any face has one empty cost, which
    // Scryfall counts as less than {0} (Wasteland is m<{0}, not m={0}).
    // A JSON list, since no built-in function makes a text[] from a JSON one.
    faceManaCost: jsonb("face_mana_cost")
      .$type<string[]>()
      .notNull()
      .generatedAlwaysAs(costsOf('@.mana_cost != ""')),
    // The mana cost of each face that is a permanent, for devotion; a face that isn't
    // one gives none (Bonecrusher Giant is devotion={R} though Stomp costs {1}{R}).
    permanentManaCost: jsonb("permanent_mana_cost")
      .$type<string[]>()
      .notNull()
      .generatedAlwaysAs(costsOf(permanentWithCost)),
    // The type line across faces, as t: matches it (research note §2, q12): the card's
    // own, which joins its faces' with " // " (Land // Legendary Creature — Demon). A
    // reversible card has one only on each side, so its sides' are joined the same way.
    typeLine: text("type_line")
      .notNull()
      .generatedAlwaysAs(
        sql`COALESCE(data->>'type_line',
          (data->'card_faces'->0->>'type_line') || ' // ' || (data->'card_faces'->1->>'type_line'))`,
      ),
    faceOracleText: text("face_oracle_text")
      .array()
      .notNull()
      .generatedAlwaysAs(faceTexts("oracle_text", withoutReminderText)),
    faceFullOracleText: text("face_full_oracle_text")
      .array()
      .notNull()
      .generatedAlwaysAs(faceTexts("oracle_text")),
    faceTildeOracleText: text("face_tilde_oracle_text")
      .array()
      .notNull()
      .generatedAlwaysAs(
        faceTexts("oracle_text", (text, face) => withCardAsTilde(withoutReminderText(text), face)),
      ),
    faceTildeFullOracleText: text("face_tilde_full_oracle_text")
      .array()
      .notNull()
      .generatedAlwaysAs(faceTexts("oracle_text", withCardAsTilde)),
    // Flavour text, one entry per face that has it, as an ft: word reads it: one face
    // at a time, like rules text (spec #35, Matching rules). An ft: pattern reads the
    // front face only, from data.
    faceFlavorText: text("face_flavor_text")
      .array()
      .notNull()
      .generatedAlwaysAs(sql`array_remove(${flavorTexts}, NULL)`),
    // The card's keyword abilities, from every face, folded as kw: matches them and
    // set between bars: |flying|firststrike|. Scryfall ignores spaces and marks in a
    // keyword (kw:firststrike finds First strike). Folded from the
    // list's JSON text, as no built-in function folds each entry of a JSON list without
    // a subquery: the ", " between entries becomes a bar, and the shape check keeps
    // bars, quotes, backslashes and control characters out of keywords.
    foldedKeywords: text("folded_keywords")
      .notNull()
      .generatedAlwaysAs(
        sql`'|' || regexp_replace(regexp_replace(${keywordsLowered},
          '", "', '|', 'g'), '[^a-z0-9|]', '', 'g') || '|'`,
      ),
    // Power, toughness and loyalty, so a stat word can match either face (research
    // note §7, q13). Scryfall has no defense word, so there is no defense column.
    facePower: numeric("face_power").array().notNull().generatedAlwaysAs(faceStats("power")),
    faceToughness: numeric("face_toughness")
      .array()
      .notNull()
      .generatedAlwaysAs(faceStats("toughness")),
    faceLoyalty: numeric("face_loyalty").array().notNull().generatedAlwaysAs(faceStats("loyalty")),
    setCode: text("set_code")
      .notNull()
      .generatedAlwaysAs(sql`data->>'set'`),
    // The printing's own set. A missing set keeps its row and its code,
    // which a new set may take, so the code alone can name two sets. Null when the stored
    // object has no set ID that reads as one, which only older imports
    // could store (ownSetIsOne in src/db/search/set-lookup.ts).
    setId: uuid("set_id").generatedAlwaysAs(
      sql`CASE WHEN data->>'set_id' ~* ${sql.raw(`'${UUID_PATTERN}'`)} THEN (data->>'set_id')::uuid END`,
    ),
    collectorNumber: text("collector_number")
      .notNull()
      .generatedAlwaysAs(sql`data->>'collector_number'`),
    collectorDigits: numeric("collector_digits").generatedAlwaysAs(
      sql`nullif(regexp_replace(data->>'collector_number', '[^0-9]', '', 'g'), '')::numeric`,
    ),
    collectorPlain: text("collector_plain")
      .notNull()
      .generatedAlwaysAs(sql`regexp_replace(data->>'collector_number', '[^0-9A-Za-z-]', ' ', 'g')`),
    lang: text()
      .notNull()
      .generatedAlwaysAs(sql`data->>'lang'`),
    releasedAt: date("released_at", { mode: "string" }).notNull().generatedAlwaysAs(releasedAt),
    rarity: text()
      .notNull()
      .generatedAlwaysAs(sql`data->>'rarity'`),
    // Null for a card EDHREC doesn't rank, a basic land among them.
    edhrecRank: integer("edhrec_rank").generatedAlwaysAs(sql`(data->>'edhrec_rank')::integer`),
    pennyRank: integer("penny_rank").generatedAlwaysAs(sql`(data->>'penny_rank')::integer`),
    previewedAt: date("previewed_at", { mode: "string" }).generatedAlwaysAs(
      isoDate("data->'preview'->>'previewed_at'"),
    ),
    // Previewed by Scryfall on a card page of its own, stored so is:scryfallpreview
    // doesn't read TOASTed card data for every previewed printing.
    scryfallPreview: boolean("scryfall_preview")
      .notNull()
      .generatedAlwaysAs(
        sql`COALESCE(data->'preview'->>'previewed_at' IS NOT NULL
          AND data->'preview'->>'source' = 'Scryfall'
          AND data->'preview'->>'source_uri' LIKE 'https://scryfall.com/card/%', false)`,
      ),
    // Creature (non-land) whose every rules-text line starts with a keyword ability
    // other than Plot, computed by public.is_french_vanilla(data) on write so
    // is:frenchvanilla probes a tiny partial index instead of splitting lines per row.
    frenchVanilla: boolean("french_vanilla")
      .notNull()
      .generatedAlwaysAs(sql`is_french_vanilla(data)`),
    // Scryfall's own list: no built-in function turns it into a text[].
    finishes: jsonb()
      .$type<string[]>()
      .notNull()
      .generatedAlwaysAs(sql`data->'finishes'`),
    legalities: jsonb()
      .$type<Record<string, string>>()
      .notNull()
      .generatedAlwaysAs(sql`data->'legalities'`),
    games: jsonb()
      .$type<string[]>()
      .notNull()
      .generatedAlwaysAs(sql`data->'games'`),
    // Who drew the printing, folded as a name is, so a: matches inside it ignoring
    // capitals, accents, spaces and punctuation (research note §2). Scryfall names
    // every face's artist in the printing's own, joined by " & " ("Clint Lockwood &
    // Eddie Mendoza"), so a: matches either face; empty when it names no artist.
    foldedArtist: text("folded_artist")
      .notNull()
      .generatedAlwaysAs(foldName(sql`COALESCE(data->>'artist', '')`)),
    artistCount: smallint("artist_count")
      .notNull()
      .generatedAlwaysAs(sql`COALESCE(jsonb_array_length(data->'artist_ids'), 0)`),
    watermarks: text("watermarks")
      .array()
      .notNull()
      .generatedAlwaysAs(
        sql`array_remove(ARRAY[lower(data->>'watermark'), lower(data->'card_faces'->0->>'watermark'),
    lower(data->'card_faces'->1->>'watermark'), lower(data->'card_faces'->2->>'watermark'),
    lower(data->'card_faces'->3->>'watermark'), lower(data->'card_faces'->4->>'watermark')], NULL)`,
      ),
    borderColor: text("border_color")
      .notNull()
      .generatedAlwaysAs(sql`data->>'border_color'`),
    securityStamp: text("security_stamp").generatedAlwaysAs(sql`data->>'security_stamp'`),
    frame: text("frame")
      .notNull()
      .generatedAlwaysAs(sql`data->>'frame'`),
    frameEffects: jsonb("frame_effects")
      .notNull()
      .generatedAlwaysAs(sql`COALESCE(data->'frame_effects', '[]'::jsonb)`),
    layout: text("layout")
      .notNull()
      .generatedAlwaysAs(sql`data->>'layout'`),
    meldRole: text("meld_role").$type<"meld_part" | "meld_result">().generatedAlwaysAs(meldRole),
    // Its faces' own layouts, as Scryfall's list (#103): only a reversible printing's faces
    // have one (adventure for the reversible Omens), which the layout words read too.
    // Empty when none has.
    faceLayouts: jsonb("face_layouts")
      .$type<string[]>()
      .notNull()
      .generatedAlwaysAs(sql`jsonb_path_query_array(data, '$.card_faces[*].layout')`),
    gameChanger: boolean("game_changer").notNull().generatedAlwaysAs(flag("game_changer")),
    reserved: boolean("reserved").notNull().generatedAlwaysAs(flag("reserved")),
    booster: boolean("booster").notNull().generatedAlwaysAs(flag("booster")),
    promo: boolean("promo").notNull().generatedAlwaysAs(flag("promo")),
    storySpotlight: boolean("story_spotlight").notNull().generatedAlwaysAs(flag("story_spotlight")),
    reprint: boolean("reprint").notNull().generatedAlwaysAs(flag("reprint")),
    promoTypes: jsonb("promo_types")
      .$type<string[]>()
      .notNull()
      .generatedAlwaysAs(sql`COALESCE(data->'promo_types', '[]'::jsonb)`),
    fullArt: boolean("full_art").notNull().generatedAlwaysAs(flag("full_art")),
    highresImage: boolean("highres_image").notNull().generatedAlwaysAs(flag("highres_image")),
    textless: boolean("textless").notNull().generatedAlwaysAs(flag("textless")),
    oversized: boolean("oversized").notNull().generatedAlwaysAs(flag("oversized")),
    variation: boolean("variation").notNull().generatedAlwaysAs(flag("variation")),
    // Which of the fields the has: words ask about it has, on the card or on a face
    // (#84): one list, so each word reads the same column. And its card back, for
    // has:back's non-standard backs; a two-faced printing has none of its own.
    presentFields: text("present_fields")
      .array()
      .$type<PresentField[]>()
      .notNull()
      .generatedAlwaysAs(presentFields),
    cardBackId: uuid("card_back_id").generatedAlwaysAs(sql`(data->>'card_back_id')::uuid`),
    // Every illustration ID it has, its own and each face's (#116), as art tags match
    // printings by illustration ID: a two-faced printing has its pictures
    // only on its faces. Empty when it has none.
    illustrationIds: uuid("illustration_ids").array().notNull().generatedAlwaysAs(illustrationIds),
    tcgplayerId: integer("tcgplayer_id").generatedAlwaysAs(sql`(data->>'tcgplayer_id')::integer`),
    tcgplayerEtchedId: integer("tcgplayer_etched_id").generatedAlwaysAs(
      sql`(data->>'tcgplayer_etched_id')::integer`,
    ),
    data: jsonb().$type<ScryfallObject>().notNull(),
    missingSince: date("missing_since", { mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("card_printing_tcgplayer_id_idx").on(table.tcgplayerId),
    index("card_printing_tcgplayer_etched_id_idx").on(table.tcgplayerEtchedId),
    index("card_printing_set_number_idx").on(table.setCode, table.collectorNumber),
    index("card_printing_set_lower_number_idx").on(
      table.setCode,
      sql`lower(${table.collectorNumber})`,
    ),
    index("card_printing_set_id_idx").on(table.setId),
    index("card_printing_oracle_id_idx").on(table.oracleId),
    index("card_printing_folded_name_idx").using("gin", table.foldedName.op("gin_trgm_ops")),
    index("card_printing_exact_names_idx")
      .using("gin", exactNamesOf(table))
      .with({ fastupdate: "off" }),
    index("card_printing_flavor_name_idx")
      .using("gin", sql`(${flavorNameOf(table).folded}) gin_trgm_ops`)
      .where(flavorNameOf(table).present),
    // Only an API from before card_printing_flavor_name_idx reads this one, during a release or
    // after a rollback. Without it, that API's check of a long deck runs out of time. Drop it,
    // with foldedBefore, in the next migration of this table.
    index("card_printing_folded_flavor_name_idx")
      .using("gin", sql`(${flavorNameOf(table).foldedBefore}) gin_trgm_ops`)
      .where(flavorNameOf(table).present),
    index("card_printing_folded_artist_idx").using("gin", table.foldedArtist.op("gin_trgm_ops")),
    index("card_printing_watermarks_idx").using("gin", table.watermarks),
    index("card_printing_present_fields_idx").using("gin", table.presentFields),
    index("card_printing_type_line_idx").using("gin", table.typeLine.op("gin_trgm_ops")),
    index("card_printing_rules_text_idx").using(
      "gin",
      sql`${indexedRulesText(table)} gin_trgm_ops`,
    ),
    index("card_printing_full_rules_text_idx").using(
      "gin",
      sql`${indexedFullRulesText(table)} gin_trgm_ops`,
    ),
    index("card_printing_scryfall_preview_idx")
      .on(table.scryfallId)
      .where(sql`${table.scryfallPreview}`),
    index("card_printing_french_vanilla_idx")
      .on(table.scryfallId)
      .where(sql`${table.frenchVanilla}`),
    index("card_printing_story_spotlight_idx")
      .on(table.scryfallId)
      .where(sql`${table.storySpotlight}`),
    index("card_printing_meld_role_idx")
      .on(table.meldRole)
      .where(sql`${table.meldRole} IS NOT NULL`),
    index("card_printing_ff_idx").on(table.scryfallId).where(isFinalFantasy(table)),
    index("card_printing_nonstandard_back_idx")
      .on(table.scryfallId)
      .where(
        sql`${table.cardBackId} IS NOT NULL AND ${table.cardBackId} <> '${sql.raw(STANDARD_CARD_BACK)}'::uuid`,
      ),
    index("card_printing_future_frame_idx")
      .on(table.scryfallId)
      .where(sql`${table.frame} = 'future'`),
    index("card_printing_nonblack_border_idx")
      .on(table.borderColor)
      .where(sql`${table.borderColor} <> 'black'`),
    index("card_printing_security_stamp_idx")
      .on(table.securityStamp)
      .where(sql`${table.securityStamp} IS NOT NULL`),
    index("card_printing_nonnormal_layout_idx")
      .on(table.layout)
      .where(sql`${table.layout} <> 'normal'`),
    index("card_printing_face_layouts_idx")
      .using("gin", table.faceLayouts)
      .where(sql`${table.faceLayouts} <> '[]'::jsonb`),
    index("card_printing_restricted_legalities_idx")
      .using("gin", table.legalities.op("jsonb_path_ops"))
      .where(hasRestrictedLegality(table)),
    index("card_printing_flavor_text_idx")
      .using("gin", sql`${indexedFlavorText(table)} gin_trgm_ops`)
      .where(sql`cardinality(${table.faceFlavorText}) > 0`),
    index("card_printing_illustration_ids_idx").using("gin", table.illustrationIds),
    index("card_printing_given_type_idx").on(table.scryfallId).where(mightGiveType(table)),
    index("card_printing_phyrexian_idx").on(table.scryfallId).where(isPhyrexian(table)),
    index("card_printing_non_en_lang_idx")
      .on(table.lang)
      .where(sql`${table.lang} <> 'en'`),
    index("card_printing_etched_idx")
      .on(table.scryfallId)
      .where(sql`${table.finishes} ? 'etched'`),
    index("card_printing_folded_keywords_idx").using(
      "gin",
      table.foldedKeywords.op("gin_trgm_ops"),
    ),
    // jokePrinting (src/db/search/card-printings.ts) reads no other column, so a search can
    // answer it from this index alone.
    index("card_printing_joke_idx")
      .on(
        table.oracleId,
        table.setId,
        table.setCode,
        table.typeLine,
        table.securityStamp,
        table.layout,
        table.borderColor,
        table.promoTypes,
        table.contentWarning,
        table.missingSince,
      )
      .where(sql`(${table.legalities}->>'vintage') = 'not_legal'`),
    index("card_printing_high_rarity_idx")
      .on(table.rarity)
      .where(sql`${table.rarity} IN ('mythic', 'special', 'bonus')`),
    // Non-partial expression indexes so Postgres reads their histograms for selectivity
    // estimation (selfuncs.c skips expression-index stats on partial indexes).
    index("card_printing_max_power_idx").on(sql`(${maxStat(table.facePower)})`),
    index("card_printing_max_toughness_idx").on(sql`(${maxStat(table.faceToughness)})`),
    index("card_printing_max_loyalty_idx").on(sql`(${maxStat(table.faceLoyalty)})`),
    index("card_printing_face_mana_cost_idx").using("gin", table.faceManaCost),
    index("card_printing_non_canonical_mana_cost_idx")
      .on(table.scryfallId)
      .where(hasNonCanonicalManaCost(table)),
    index("card_printing_multi_artist_idx")
      .on(table.artistCount)
      .where(sql`${table.artistCount} >= 2`),
    index("card_printing_collector_digits_idx").on(table.collectorDigits),
    index("card_printing_released_at_idx").on(table.releasedAt),
    index("card_printing_modal_idx").on(table.scryfallId).where(isModal(table)),
    index("card_printing_edhrec_rank_idx")
      .on(table.edhrecRank)
      .where(sql`${table.edhrecRank} IS NOT NULL`),
    index("card_printing_promo_types_idx").using("gin", table.promoTypes),
    index("card_printing_frame_effects_idx").using("gin", table.frameEffects),
    index("card_printing_non_2015_frame_idx")
      .on(table.frame)
      .where(sql`${table.frame} <> '2015'`),
    index("card_printing_variation_idx")
      .on(table.scryfallId)
      .where(sql`${table.variation}`),
    index("card_printing_oversized_idx")
      .on(table.scryfallId)
      .where(sql`${table.oversized}`),
    index("card_printing_textless_idx")
      .on(table.scryfallId)
      .where(sql`${table.textless}`),
    index("card_printing_game_changer_idx")
      .on(table.scryfallId)
      .where(sql`${table.gameChanger}`),
    index("card_printing_reserved_idx")
      .on(table.scryfallId)
      .where(sql`${table.reserved}`),
  ],
);

// The file's name in the address Scryfall gives a set's symbol, which ends in a date.
const SET_SYMBOL_NAME_PATTERN = "^https://svgs[.]scryfall[.]io/sets/([a-z0-9_]+)[.]svg(?:[?]|$)";

// Scryfall's set list, without digital-only sets. Printings refer to sets by ID,
// without a foreign key, so a set Scryfall hasn't listed yet can't block an import. A
// set Scryfall drops stays, missing, and a new set may take its code; at most one set
// that isn't missing holds a code, and a code typed in a search names that one.
export const cardSet = pgTable(
  "card_set",
  {
    formerCodes: text("former_codes").array().notNull().default([]),
    scryfallId: uuid("scryfall_id")
      .primaryKey()
      .generatedAlwaysAs(sql`(data->>'id')::uuid`),
    code: text()
      .notNull()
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
    tcgplayerId: integer("tcgplayer_id").generatedAlwaysAs(sql`(data->>'tcgplayer_id')::integer`),
    iconSvgUri: text("icon_svg_uri")
      .notNull()
      .generatedAlwaysAs(sql`data->>'icon_svg_uri'`),
    // Extracted from icon_svg_uri on write so set symbol joins avoid per-row regexes.
    symbolName: text("symbol_name").generatedAlwaysAs(
      sql`substring(data->>'icon_svg_uri' from '${sql.raw(SET_SYMBOL_NAME_PATTERN)}')`,
    ),
    data: jsonb().$type<ScryfallObject>().notNull(),
    missingSince: date("missing_since", { mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("card_set_current_code_idx")
      .on(table.code)
      .where(sql`${table.missingSince} IS NULL`),
    // Lets setTypeIs("masterpiece") inside defaultPrinting probe ~18 rows via Index Only
    // Scan instead of sequentially scanning all of card_set on every card page.
    index("card_set_masterpiece_idx")
      .on(table.scryfallId, table.code)
      .where(sql`${table.setType} = 'masterpiece'`),
  ],
);

// Nothing reads or writes this. It stays so that a rollback to a release whose card import
// still saves symbols works (LCB-506).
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

// Our copies of the sets' symbols, by the file name in Scryfall's address for them. Many
// sets share one. Scryfall dates every address at once, so the date can't say which changed.
export const setSymbol = pgTable("set_symbol", {
  name: text().primaryKey(),
  svg: text().notNull(),
  version: text()
    .notNull()
    .generatedAlwaysAs(sql`left(md5(svg), 8)`),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Every keyword some printing in Scryfall's card file lists, digital-only printings'
// included, so kw: can tell a keyword no paper card has (kw:specialize finds nothing)
// from one Scryfall doesn't know (kw:fly is ignored with a warning). Each run that
// reads the card file rebuilds the list (research note §2).
export const cardKeyword = pgTable(
  "card_keyword",
  {
    keyword: text().primaryKey(),
    folded: text()
      .notNull()
      .generatedAlwaysAs(foldLettersAndDigits(sql`keyword`)),
  },
  (table) => [index("card_keyword_folded_idx").on(table.folded)],
);

// The printings the Scryfall import skips as not in paper: digital-only
// ones, and a preview no game lists yet. Never shown or searched; prints, sets and
// is:unique count them, as Scryfall's do, and paperprints and papersets those in a set
// of card_set (research note §2, "Print counts"; #166). Each run that reads the card
// file rebuilds them, keeping an odd one's row as it was.
export const digitalPrinting = pgTable(
  "digital_printing",
  {
    scryfallId: uuid("scryfall_id").primaryKey(),
    oracleId: uuid("oracle_id"),
    setCode: text("set_code").notNull(),
    setId: uuid("set_id"),
    variation: boolean().notNull(),
  },
  (table) => [index("digital_printing_oracle_id_idx").on(table.oracleId)],
);

// Hash of the Scryfall card-file line and set-code override that last produced each
// paper printing, plus its tally metadata, so unchanged printings skip validation and
// staging on later runs. Kept beside card_printing so backfilling or refreshing hashes
// never rewrites card_printing's packed heap pages or its 17 GIN and B-tree indexes.
export const cardPrintingHash = pgTable("card_printing_hash", {
  scryfallId: uuid("scryfall_id")
    .primaryKey()
    .references(() => cardPrinting.scryfallId, { onDelete: "cascade" }),
  setId: uuid("set_id").notNull(),
  sourceHash: text("source_hash").notNull(),
});

// Compact per-printing side data needed by card-modal printing lists and image decoders:
// `image_spec` encodes standard Scryfall WebP URLs ("c:<ts>" for single-face,
// "d:<ts0>[|<ts1>]" for 2-face DFCs whose face names round-trip via split_part(name, ' // '),
// "" when a printing has no images, NULL for non-standard rows that fall back to `data`),
// and `set_name` mirrors the printing's own `data->>'set_name'` (NULL when absent, so set
// renames in `card_set` never diverge from the stored printing payload). Kept in a narrow 1:1
// side table beside card_printing (synced by trigger on card_printing writes and backfilled
// online by db:migrate) so migrating or backfilling never rewrites card_printing's packed
// heap pages or acquires an ACCESS EXCLUSIVE lock on card_printing.
export const cardPrintingImage = pgTable("card_printing_image", {
  scryfallId: uuid("scryfall_id")
    .primaryKey()
    .references(() => cardPrinting.scryfallId, { onDelete: "cascade" }),
  imageSpec: text("image_spec"),
  setName: text("set_name"),
});

// The types in Scryfall's type catalogs (/catalog/card-types, supertypes, creature-types
// and the rest), which t: matches only whole: t:land doesn't find a Lander, t:legend
// finds Legendary (research note §2, "t: and the types Scryfall knows"). Each run of
// the Scryfall import replaces them with that day's catalogs; search reads them here
// and never asks Scryfall.
export const cardType = pgTable(
  "card_type",
  {
    catalog: text().notNull(),
    type: text().notNull(),
    lowered: text()
      .notNull()
      .generatedAlwaysAs(sql`lower(type)`),
  },
  (table) => [
    primaryKey({ columns: [table.catalog, table.type] }),
    index("card_type_lowered_idx").on(table.lowered),
  ],
);

export const cardNameIndex = pgTable(
  "card_name_index",
  {
    rowId: integer("row_id").primaryKey(),
    cardKey: uuid("card_key").notNull(),
    name: text().notNull(),
    face: text().notNull(),
    folded: text().notNull(),
    spaced: text().notNull(),
    nameMatched: text("name_matched").notNull(),
    prior: integer(),
    namedRank: integer("named_rank").notNull(),
    rowKind: smallint("row_kind").notNull(),
    facePlace: smallint("face_place"),
    nameLength: smallint("name_length").notNull(),
    faceLength: smallint("face_length").notNull(),
    isFront: boolean("is_front").notNull(),
    sets: smallint().notNull(),
    gameChanger: boolean("game_changer").notNull(),
    theStripped: text("the_stripped"),
    acronyms: text().array().notNull(),
    firstCharMask: integer("first_char_mask").notNull(),
    wordCount: smallint("word_count").notNull(),
    indexVersion: smallint("index_version").notNull(),
  },
  (table) => [
    index("card_name_index_folded_idx").on(table.folded.op("text_pattern_ops"), table.namedRank),
    index("card_name_index_the_stripped_idx")
      .on(table.theStripped, table.namedRank)
      .where(sql`${table.theStripped} IS NOT NULL`),
    uniqueIndex("card_name_index_named_rank_idx").on(table.namedRank),
  ],
);

export const cardNameVocab = pgTable(
  "card_name_vocab",
  {
    wordId: integer("word_id").primaryKey(),
    word: text().notNull(),
    docFreq: integer("doc_freq").notNull(),
    firstCount: integer("first_count").notNull(),
    firstMinPrior: integer("first_min_prior").notNull(),
    rowIds: integer("row_ids").array().notNull(),
  },
  (table) => [uniqueIndex("card_name_vocab_word_idx").on(table.word.op("text_pattern_ops"))],
);

// Keys a misspelled word is found by (KEY_KIND), each with the vocabulary words it finds.
export const cardNameVkey = pgTable("card_name_vkey", {
  k: bigint({ mode: "string" }).primaryKey(),
  wordIds: integer("word_ids").array().notNull(),
});

// Keys a misspelled name is found by, each with the index rows it finds, best first.
export const cardNameMwkey = pgTable("card_name_mwkey", {
  k: bigint({ mode: "string" }).primaryKey(),
  rowIds: integer("row_ids").array().notNull(),
});

// Precomputed per-card print, set and illustration counts for SQL search words
// (prints, paperprints, sets, papersets, illustrations, is:unique) and snapshot builds.
// Only read when search_facts_state('cards').fresh is true.
export const cardSearchFacts = pgTable(
  "card_search_facts",
  {
    cardKey: uuid("card_key").primaryKey(),
    prints: integer().notNull(),
    paperPrints: integer("paper_prints").notNull(),
    sets: integer().notNull(),
    paperSets: integer("paper_sets").notNull(),
    illustrations: integer().notNull(),
  },
  (table) => [
    index("card_search_facts_prints_idx").on(table.prints, table.cardKey),
    index("card_search_facts_paper_prints_idx").on(table.paperPrints, table.cardKey),
    index("card_search_facts_sets_idx").on(table.sets, table.cardKey),
    index("card_search_facts_paper_sets_idx").on(table.paperSets, table.cardKey),
    index("card_search_facts_illustrations_idx").on(table.illustrations, table.cardKey),
  ],
);

// Precomputed per-printing history and market-price flags for SQL search words
// (new:art, new:artist, new:rarity, new:flavor, new:frame, cheapest:usd).
// Only read when the matching search_facts_state row is fresh.
export const printingSearchFacts = pgTable(
  "printing_search_facts",
  {
    scryfallId: uuid("scryfall_id")
      .primaryKey()
      .references(() => cardPrinting.scryfallId, { onDelete: "cascade" }),
    newArt: boolean("new_art").notNull(),
    newArtist: boolean("new_artist").notNull(),
    newRarity: boolean("new_rarity").notNull(),
    newFlavor: boolean("new_flavor").notNull(),
    newFrame: boolean("new_frame").notNull(),
    cheapestUsd: boolean("cheapest_usd").notNull(),
  },
  (table) => [
    index("printing_search_facts_new_art_idx")
      .on(table.scryfallId)
      .where(sql`${table.newArt}`),
    index("printing_search_facts_not_new_artist_idx")
      .on(table.scryfallId)
      .where(sql`NOT ${table.newArtist}`),
    index("printing_search_facts_new_rarity_idx")
      .on(table.scryfallId)
      .where(sql`${table.newRarity}`),
    index("printing_search_facts_new_flavor_idx")
      .on(table.scryfallId)
      .where(sql`${table.newFlavor}`),
    index("printing_search_facts_new_frame_idx")
      .on(table.scryfallId)
      .where(sql`${table.newFrame}`),
    index("printing_search_facts_cheapest_usd_idx")
      .on(table.scryfallId)
      .where(sql`${table.cheapestUsd}`),
  ],
);

export const searchFactsKinds = ["cards", "prices"] as const;
export type SearchFactsKind = (typeof searchFactsKinds)[number];
const searchFactsKindList = sql.raw(searchFactsKinds.map((kind) => `'${kind}'`).join(", "));

// Freshness flags for card_search_facts and printing_search_facts. Statement triggers on
// card_printing, digital_printing, card_set and card_price clear the matching flag so any
// direct write immediately falls back to live SQL without staleness.
export const searchFactsState = pgTable(
  "search_facts_state",
  {
    kind: text().$type<SearchFactsKind>().primaryKey(),
    fresh: boolean().notNull().default(false),
  },
  (table) => [check("search_facts_state_kind", sql`${table.kind} IN (${searchFactsKindList})`)],
);

export const importStatus = pgEnum("import_status", ["succeeded", "unchanged", "failed"]);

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
    searchRevision: bigint("search_revision", { mode: "bigint" }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    counts: jsonb().$type<Record<string, unknown>>().notNull(),
    error: text(),
  },
  (table) => [
    index("import_run_source_finished_at_idx").on(table.source, table.finishedAt),
    index("import_run_pending_idx")
      .on(table.searchRevision)
      .where(sql`${table.searchRevision} IS NOT NULL AND ${table.publishedAt} IS NULL`),
    index("import_run_source_saved_idx")
      .on(
        table.source,
        table.fileUpdatedAt.desc().nullsFirst(),
        table.searchRevision.desc().nullsLast(),
        table.id,
      )
      .where(sql`${table.status} = 'succeeded' AND ${table.fileUpdatedAt} IS NOT NULL`),
    index("import_run_source_failed_idx")
      .on(table.source, table.id.desc().nullsFirst())
      .where(sql`${table.status} = 'failed' AND ${table.fileUpdatedAt} IS NOT NULL`),
    index("import_run_source_started_at_idx").on(table.source, table.startedAt.desc().nullsFirst()),
    index("import_run_source_published_at_idx")
      .on(table.source, table.publishedAt.desc().nullsFirst())
      .where(sql`${table.publishedAt} IS NOT NULL`),
  ],
);

export const searchPublication = pgTable(
  "search_publication",
  {
    id: smallint().primaryKey(),
    revision: bigint({ mode: "bigint" }).notNull(),
    fullRevision: bigint("full_revision", { mode: "bigint" }).notNull(),
    publishedRevision: bigint("published_revision", { mode: "bigint" }).notNull().default(0n),
    generation: text(),
  },
  (table) => [
    check("search_publication_single_row", sql`${table.id} = 1`),
    check("search_publication_full", sql`${table.fullRevision} BETWEEN 0 AND ${table.revision}`),
    check(
      "search_publication_published",
      sql`${table.publishedRevision} BETWEEN 0 AND ${table.revision}`,
    ),
  ],
);

export const finishes = ["nonfoil", "foil", "etched"] as const;
export type Finish = (typeof finishes)[number];

const quoted = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(", "));
const finishList = quoted(finishes);

export const cardPrice = pgTable(
  "card_price",
  {
    scryfallId: uuid("scryfall_id")
      .notNull()
      .references(() => cardPrinting.scryfallId),
    provider: text().notNull(),
    finish: text().$type<Finish>().notNull(),
    price: numeric({ precision: 10, scale: 2 }).notNull(),
    currency: text().notNull(),
    priceDate: date("price_date", { mode: "string" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.scryfallId, table.provider, table.finish] }),
    index("card_price_provider_finish_price_idx").on(
      table.provider,
      table.finish,
      table.price,
      table.scryfallId,
    ),
    check("card_price_finish", sql`${table.finish} IN (${finishList})`),
    // Postgres sorts NaN above every number, so `> 0` alone lets it in (#583). The
    // column's precision already refuses Infinity.
    check("card_price_price", sql`${table.price} > 0 AND ${table.price} <> 'NaN'`),
  ],
);

export const conditions = [
  "near_mint",
  "lightly_played",
  "moderately_played",
  "heavily_played",
  "damaged",
] as const;
export type Condition = (typeof conditions)[number];
const conditionList = quoted(conditions);
const languageList = quoted(scryfallLanguages);

// The stock table's check on a shop price, stock_line_shop_price. Postgres sorts NaN
// above every number, so `> 0` alone lets it in (#561). The column's precision already
// refuses Infinity.
export const takesShopPrice = (price: SQLWrapper): SQL => sql`${price} > 0 AND ${price} <> 'NaN'`;

export const stockLine = pgTable(
  "stock_line",
  {
    shopId: integer("shop_id")
      .notNull()
      .references(() => shop.id),
    scryfallId: uuid("scryfall_id")
      .notNull()
      .references(() => cardPrinting.scryfallId),
    // Denormalized COALESCE(oracle_id, scryfall_id) from card_printing so deck checks read
    // each shop's cards directly without fanning out through every printing. Kept nullable
    // in DDL so an older API during rollout or rollback can insert without it while triggers
    // keep it populated.
    cardKey: uuid("card_key"),
    finish: text().$type<Finish>().notNull(),
    condition: text().$type<Condition>().notNull(),
    lang: text().notNull(),
    quantity: integer(),
    inStock: boolean("in_stock").notNull(),
    shopPrice: numeric("shop_price", { precision: 10, scale: 2 }),
    source: text().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.shopId, table.scryfallId, table.finish, table.condition, table.lang],
    }),
    // Superseded for every in_stock read by stock_line_in_stock_scryfall_shop_idx.
    // Kept in this additive migration so rollout/rollback never locks stock_line;
    // drop in a follow-up migration once the covering index is live.
    index("stock_line_scryfall_id_idx").on(table.scryfallId),
    index("stock_line_made_up_shop_id_idx")
      .on(table.shopId)
      .where(sql`${table.source} = 'made-up'`),
    index("stock_line_in_stock_scryfall_shop_idx")
      .on(table.scryfallId, table.shopPrice, table.shopId, table.finish, table.lang)
      .where(sql`${table.inStock}`),
    index("stock_line_in_stock_price_idx")
      .on(table.shopPrice, table.shopId, table.scryfallId)
      .where(sql`${table.inStock} AND ${table.shopPrice} IS NOT NULL`),
    index("stock_line_in_stock_finish_idx")
      .on(table.finish, table.scryfallId, table.shopId, table.shopPrice)
      .where(sql`${table.inStock} AND ${table.finish} <> 'nonfoil'`),
    index("stock_line_in_stock_lang_idx")
      .on(table.lang, table.scryfallId, table.shopId, table.shopPrice)
      .where(sql`${table.inStock} AND ${table.lang} <> 'en'`),
    index("stock_line_shop_card_key_in_stock_idx")
      .on(table.shopId, table.cardKey, table.shopPrice.asc().nullsLast())
      .where(sql`${table.inStock} AND ${table.cardKey} IS NOT NULL`),
    check("stock_line_finish", sql`${table.finish} IN (${finishList})`),
    check("stock_line_condition", sql`${table.condition} IN (${conditionList})`),
    check("stock_line_lang", sql`${table.lang} IN (${languageList})`),
    check(
      "stock_line_quantity",
      sql`${table.quantity} IS NULL OR (${table.quantity} >= 0 AND ${table.inStock} = (${table.quantity} > 0))`,
    ),
    check("stock_line_shop_price", takesShopPrice(table.shopPrice)),
  ],
);

export const stockArrival = pgTable(
  "stock_arrival",
  {
    shopId: integer("shop_id")
      .notNull()
      .references(() => shop.id),
    source: text().notNull(),
    arrivedAt: timestamp("arrived_at", { withTimezone: true }).notNull(),
    linesDigest: text("lines_digest").notNull(),
  },
  (table) => [primaryKey({ columns: [table.shopId, table.source] })],
);

export const droppedStockLine = pgTable(
  "dropped_stock_line",
  {
    shopId: integer("shop_id")
      .notNull()
      .references(() => shop.id),
    scryfallId: uuid("scryfall_id")
      .notNull()
      .references(() => cardPrinting.scryfallId),
    finish: text().$type<Finish>().notNull(),
    condition: text().$type<Condition>().notNull(),
    lang: text().notNull(),
    source: text().notNull(),
    listedAt: timestamp("listed_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.shopId, table.scryfallId, table.finish, table.condition, table.lang],
    }),
  ],
);

const tagKindList = quoted(TAG_KINDS);

// Scryfall's function tags and art tags, from its two tag files, keyed by Scryfall's
// tag ID because slugs change. Each file loads only its own kind.
export const tag = pgTable(
  "tag",
  {
    id: uuid().primaryKey(),
    kind: text().$type<TagKind>().notNull(),
    slug: text().notNull(),
    label: text().notNull(),
    aliases: text().array().notNull(),
    // Distinct squashed slug, label and aliases, kept in sync by Postgres so tag lookups
    // probe tag_squashed_names_idx instead of squashing every row on each request.
    squashedNames: text("squashed_names")
      .array()
      .notNull()
      .generatedAlwaysAs(sql`squashed_tag_names(slug, label, aliases)`),
    description: text(),
    parentIds: uuid("parent_ids").array().notNull(),
    childIds: uuid("child_ids").array().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("tag_squashed_names_idx").using("gin", table.squashedNames).with({ fastupdate: "off" }),
    check("tag_kind", sql`${table.kind} IN (${tagKindList})`),
  ],
);

// Each card's rulings from Scryfall's rulings file, in the order players read them. The
// file covers digital-only cards too, so an oracle ID can have no printing.
export const cardRulings = pgTable("card_rulings", {
  oracleId: uuid("oracle_id").primaryKey(),
  rulings: jsonb().$type<Ruling[]>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const tagging = pgTable(
  "tagging",
  {
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tag.id, { onDelete: "cascade" }),
    oracleId: uuid("oracle_id"),
    illustrationId: uuid("illustration_id"),
  },
  (table) => [
    uniqueIndex("tagging_function_idx")
      .on(table.tagId, table.oracleId)
      .where(sql`${table.oracleId} IS NOT NULL`),
    uniqueIndex("tagging_art_idx")
      .on(table.tagId, table.illustrationId)
      .where(sql`${table.illustrationId} IS NOT NULL`),
    check("tagging_one_id", sql`num_nonnulls(${table.oracleId}, ${table.illustrationId}) = 1`),
  ],
);

export const moxfieldPace = pgTable(
  "moxfield_pace",
  {
    id: smallint().primaryKey(),
    nextAllowedAt: timestamp("next_allowed_at", { withTimezone: true }).notNull().defaultNow(),
    inFlightUntil: timestamp("in_flight_until", { withTimezone: true }),
    blockedUntil: timestamp("blocked_until", { withTimezone: true }),
    lastReason: text("last_reason"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check("moxfield_pace_single_row", sql`${table.id} = 1`)],
);

// The random ID a player's site gives each deck submission, and when each of its attempts
// started. Store nothing else here: no deck, no digest and no reply. A recovery closes the
// original attempt too, so claimed_at is always set.
export const deckSubmission = pgTable(
  "deck_submission",
  {
    id: uuid().primaryKey(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull().defaultNow(),
    recoveredAt: timestamp("recovered_at", { withTimezone: true }),
  },
  (table) => [index("deck_submission_claimed_at_idx").on(table.claimedAt)],
);

export const clickPages = ["search", "card", "deck", "shop"] as const;
export type ClickPage = (typeof clickPages)[number];
const clickPageList = quoted(clickPages);

export const shopClick = pgTable(
  "shop_click",
  {
    shopId: integer("shop_id")
      .notNull()
      .references(() => shop.id),
    clickedAt: timestamp("clicked_at", { withTimezone: true }).notNull().defaultNow(),
    scryfallId: uuid("scryfall_id").references(() => cardPrinting.scryfallId),
    page: text().$type<ClickPage>(),
  },
  (table) => [check("shop_click_page", sql`${table.page} IN (${clickPageList})`)],
);
