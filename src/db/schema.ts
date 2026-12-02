import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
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
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { scryfallLanguages } from "@/lib/scryfall/languages";
import { MOST_FACES, TAG_KINDS, type TagKind } from "@/lib/scryfall/shapes";
import { COLOUR_BITS, COLOURLESS_MANA_BIT } from "@/lib/search/colours";
import { eventFormats, inventoryRoutes, type Hours } from "@/lib/shop-file";
import { foldLettersAndDigits, foldName, nameAsMatched, unaccentedLower } from "./fold";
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
function isoDate(field: string): SQL {
  const value = sql.raw(field);
  return sql`make_date(split_part(${value}, '-', 1)::int,
  split_part(${value}, '-', 2)::int,
  split_part(${value}, '-', 3)::int)`;
}
const releasedAt = isoDate("data->>'released_at'");

// A Scryfall ID as the import's shape check takes one (z.guid), in either case, which
// Postgres reads as a uuid.
const UUID_PATTERN = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

// A true-or-false field of the stored object; false when Scryfall leaves it out.
function flag(field: string): SQL {
  const value = sql.raw(`data->>'${field}'`);
  return sql`COALESCE((${value})::boolean, false)`;
}

// Its own part in a meld: meld_part or meld_result, the component of the entry in its
// related cards that has its name; null when it isn't one. A reprint's related cards
// list the first printing's IDs (sld 1336b lists emn 15b's), so its name finds its
// entry and its ID wouldn't (Ronny, Oct 30, 2026).
const ownMeldEntry = sql.raw(
  `'$.all_parts[*] ? (@.name == $name && (@.component == "meld_part" || @.component == "meld_result")).component'`,
);
const ownName = sql`jsonb_object(ARRAY['name', data->>'name'])`;
const meldRole = sql`jsonb_path_query_first(data, ${ownMeldEntry}, ${ownName}) #>> '{}'`;

// The fields the has: words ask about (research note §4), in Scryfall's spelling.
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
// a list's entries, so an empty list has none). Scryfall writes no artist as "" (765
// printings, Oct 30, 2026; its not:artist finds 766, digital ones included). Each kind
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
// two-faced tokens and art cards show one picture on both (31 printings, Nov 1, 2026).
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

// A list of colour letters as bits (src/lib/search/colours.ts), so search can compare
// sets of colours with `&`. Null stays null.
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
// numbers follow one rule, worked out from Scryfall's own search (Oct 30, 2026: pow=0
// finds Tarmogoyf, */1+*; tou=7 finds Shapeshifter, */7-*; pow>100 finds Infinity
// Elemental, ∞; tou=1 finds Chimney Goyf, *+1; pow=0 finds Catch of the Day, ?; and
// Dungeon Master, loyalty 1d4+1, matches no loyalty):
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

// What's left of a stat that is a number, once the marks are gone: 3, +1, -1 or .5.
const STAT_NUMBER = "'^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$'";

// A stat of the card itself, then of its first two faces, as numbers: entry n is the
// same face in each stat column, so pt can take the front face's two.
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
// space before it (Scryfall: Lightning Runner's "{E}{E} (two energy counters), then"
// matches o:"{e}{e}, then you may pay"; Oct 30, 2026).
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

// The words that make "this <word>" the card itself, as ~ matches it. Measured on
// Scryfall, Oct 30, 2026: fo:"this <word>" -fo:"~" finds nothing for each of these, but
// finds cards for planeswalker, room, door, conspiracy, scheme, plane, phenomenon,
// commander, emblem, turn, ability, mana and effect.
const SELF_WORDS = [
  ...["creature", "land", "artifact", "enchantment", "battle", "spell", "card", "permanent"],
  ...["token", "aura", "equipment", "vehicle", "saga", "siege", "class", "case", "mount"],
  ...["attraction", "contraption", "spacecraft", "planet", "dungeon"],
];

// One more choice for the pattern that finds the card's name in its rules text: "|"
// and the name with every mark backslashed, so it matches literally. A name holding
// "." or "!" is left out, as Scryfall leaves it (Black Waltz No. 3, Kaboom!, Mr.
// Foxglove and M.O.D.O.K. aren't found by their names; Oct 30, 2026).
const orName = (name: string) =>
  String.raw`CASE WHEN ${name} ~ '[.!]' THEN '' ELSE '|' || regexp_replace(${name}, '[^[:alnum:][:space:]]', '\\\&', 'g') END`;

// Rules text with the card itself written ~, as ~ in o: and fo: matches it (research
// note §2, q16 and q39): the card's full name, the face's own name and the part of it
// before the first ", ", " of " or " the " ("Alirios" for Alirios, Enraptured; Scryfall
// also finds Krydle of Baldur's Gate and Phage the Untouchable by their first names,
// Oct 30, 2026), as whole words with their capitals as written, and "this <word>" for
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

// The card types that make a permanent, as they appear before a type line's "—".
const permanentTypes = ["Artifact", "Battle", "Creature", "Enchantment", "Land", "Planeswalker"];
const anyPermanentType = permanentTypes.join("|");
// A JSON path filter for a face with a mana cost that is a permanent.
const permanentWithCost = `@.mana_cost != "" && @.type_line like_regex "^[^—]*(${anyPermanentType})"`;

const keywordsLowered = unaccentedLower(sql`data->>'keywords'`);
// Each face's flavour text, null for a face without, for the flavour text column.
const flavorTexts = faceTexts("flavor_text");

// A printing's flavour name as Scryfall's name words read it (#614; research note §2,
// "Flavour names"). The folded flavour name index is built on `folded` where `present`,
// so a condition that spells either any other way misses it (decision 120). `folded`
// tests `present` first, from the row: Postgres may compute it, leaving `present` out,
// for every printing another index returns.
export function flavorNameOf(printing: { data: SQLWrapper; presentFields: SQLWrapper }) {
  const { data, presentFields } = printing;
  const faces = Array.from({ length: MOST_FACES }, (_, number) => {
    const face = sql.raw(String(number));
    return sql`COALESCE(' // ' || (${data}->'card_faces'->${face}->>'flavor_name'), '')`;
  });
  const joinedFaces = sql`NULLIF(substr(${sql.join(faces, sql` || `)}, 5), '')`;
  const whole = sql`COALESCE(${data}->>'flavor_name', ${joinedFaces})`;
  const present = sql`${presentFields} @> ARRAY['flavor_name']::text[]`;
  return {
    present,
    whole,
    front: sql`COALESCE(${data}->>'flavor_name', ${data}->'card_faces'->0->>'flavor_name')`,
    folded: sql`CASE WHEN ${present} THEN ${foldName(whole)} END`,
  };
}

const FACE_BREAK = sql.raw("E'\\x1f'");

// A face can itself contain " // " on a printing with more than one face.
// Read the face JSON only for names with at least two separators, so scans for
// negated exact names usually need only the stored name.
export function exactNamesOf(printing: { name: SQLWrapper; data?: SQLWrapper }): SQL {
  const { name, data } = printing;
  const parts = sql`replace(${name}, ' // ', ${FACE_BREAK})`;
  const recordedFaces = data
    ? Array.from({ length: MOST_FACES }, (_, number) => {
        const face = sql.raw(String(number));
        return sql`COALESCE(${FACE_BREAK} || (${data}->'card_faces'->${face}->>'name'), '')`;
      })
    : [];
  const faces = data
    ? sql`${parts} || CASE WHEN ${name} LIKE '% // % // %'
        THEN ${sql.join(recordedFaces, sql` || `)} ELSE '' END`
    : parts;
  return sql`(string_to_array(${nameAsMatched(faces)}, ${FACE_BREAK}) || ${nameAsMatched(sql`${printing.name}`)})`;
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
    // Plain name words match inside it, and results come in its order (decision 55).
    foldedName: text("folded_name")
      .notNull()
      .generatedAlwaysAs(foldName(sql`data->>'name'`)),
    // Search leaves these printings out entirely (decision 49).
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
    // With colourless mana as a sixth bit; 0 for a card that makes no mana.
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
    // Scryfall counts as less than {0} (Wasteland is m<{0}, not m={0}; Oct 30, 2026).
    // A JSON list, since no built-in function makes a text[] from a JSON one.
    faceManaCost: jsonb("face_mana_cost")
      .$type<string[]>()
      .notNull()
      .generatedAlwaysAs(costsOf('@.mana_cost != ""')),
    // The mana cost of each face that is a permanent, for devotion; a face that isn't
    // one gives none (Scryfall: Bonecrusher Giant is devotion={R} but not
    // devotion<{R}, though Stomp costs {1}{R}; Oct 30, 2026).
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
    // Rules text, one entry per face: as o: reads it, without reminder text, and as fo:
    // reads it, with (research note §1.3 and §6).
    faceOracleText: text("face_oracle_text")
      .array()
      .notNull()
      .generatedAlwaysAs(faceTexts("oracle_text", withoutReminderText)),
    faceFullOracleText: text("face_full_oracle_text")
      .array()
      .notNull()
      .generatedAlwaysAs(faceTexts("oracle_text")),
    // The same, with the card itself written ~, for an o: or fo: search holding ~.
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
    // keyword (kw:firststrike finds First strike; Oct 30, 2026). Folded from the
    // list's JSON text, as no built-in function folds each entry of a JSON list without
    // a subquery: the ", " between entries becomes a bar, and the shape check keeps
    // bars, quotes and backslashes out of keywords.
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
    // The printing's own set (decision 145). A missing set keeps its row and its code,
    // which a new set may take, so the code alone can name two sets. Null when the stored
    // object has no set ID that reads as one, which only an import from before decision
    // 145 could store (ownSetIsOne in src/db/search/set-lookup.ts).
    setId: uuid("set_id").generatedAlwaysAs(
      sql`CASE WHEN data->>'set_id' ~* ${sql.raw(`'${UUID_PATTERN}'`)} THEN (data->>'set_id')::uuid END`,
    ),
    collectorNumber: text("collector_number")
      .notNull()
      .generatedAlwaysAs(sql`data->>'collector_number'`),
    // The collector number's two sort keys (search/collector-numbers.ts), stored so a
    // search doesn't work both out for every matching printing: every digit as one
    // number, null for a number with none; and the number with each character but a
    // letter, digit or hyphen read as a space.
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
    // For order:penny and order:spoiled (#146): its card's place in the Penny Dreadful
    // ranking, null for a card with none, and the day Scryfall says it was previewed, null
    // for most printings.
    pennyRank: integer("penny_rank").generatedAlwaysAs(sql`(data->>'penny_rank')::integer`),
    previewedAt: date("previewed_at", { mode: "string" }).generatedAlwaysAs(
      isoDate("data->'preview'->>'previewed_at'"),
    ),
    // Scryfall's own list: no built-in function turns it into a text[].
    finishes: jsonb()
      .$type<string[]>()
      .notNull()
      .generatedAlwaysAs(sql`data->'finishes'`),
    // Scryfall's own object of each format's legality ({"modern": "legal", …}), and
    // its list of the games the printing is in (paper, arena, mtgo).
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
    // How many artists drew it, across its faces, as artists counts them: its
    // artist IDs (research note §2).
    artistCount: smallint("artist_count")
      .notNull()
      .generatedAlwaysAs(sql`COALESCE(jsonb_array_length(data->'artist_ids'), 0)`),
    // Its watermarks, in small letters: the card's, and each face's, as wm: matches a
    // watermark on either face (research note §2). Empty when it has none.
    watermarks: text("watermarks")
      .array()
      .notNull()
      .generatedAlwaysAs(
        sql`array_remove(ARRAY[lower(data->>'watermark'), lower(data->'card_faces'->0->>'watermark'),
    lower(data->'card_faces'->1->>'watermark'), lower(data->'card_faces'->2->>'watermark'),
    lower(data->'card_faces'->3->>'watermark'), lower(data->'card_faces'->4->>'watermark')], NULL)`,
      ),
    // Its border colour (black, white, silver, borderless, gold or yellow) and its
    // security stamp (oval, triangle, …; none on most older printings), for border:
    // and stamp:.
    borderColor: text("border_color")
      .notNull()
      .generatedAlwaysAs(sql`data->>'border_color'`),
    securityStamp: text("security_stamp").generatedAlwaysAs(sql`data->>'security_stamp'`),
    // Its frame edition (1993, 1997, 2003, 2015 or future) and Scryfall's list of its
    // frame effects (legendary, showcase, …; empty when it has none), for frame:. No
    // face carries either (research note §2).
    frame: text("frame")
      .notNull()
      .generatedAlwaysAs(sql`data->>'frame'`),
    frameEffects: jsonb("frame_effects")
      .notNull()
      .generatedAlwaysAs(sql`COALESCE(data->'frame_effects', '[]'::jsonb)`),
    // For the is: words (#43, built in parts from #81). Its layout (normal, token,
    // art_series, meld, …), and its own part in a meld (meldRole, above).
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
    // Whether it is a Game Changer, on the Reserved List, found in boosters, a promo,
    // and a Story Spotlight.
    gameChanger: boolean("game_changer").notNull().generatedAlwaysAs(flag("game_changer")),
    reserved: boolean("reserved").notNull().generatedAlwaysAs(flag("reserved")),
    booster: boolean("booster").notNull().generatedAlwaysAs(flag("booster")),
    promo: boolean("promo").notNull().generatedAlwaysAs(flag("promo")),
    storySpotlight: boolean("story_spotlight").notNull().generatedAlwaysAs(flag("story_spotlight")),
    // Scryfall's reprint flag (#42 review), for is:reprint and the new: words
    // (card-printings.ts): reading it from every stored card object took a second.
    reprint: boolean("reprint").notNull().generatedAlwaysAs(flag("reprint")),
    // Scryfall's list of its kinds of promo (prerelease, playtest, universesbeyond, …);
    // empty when it has none.
    promoTypes: jsonb("promo_types")
      .$type<string[]>()
      .notNull()
      .generatedAlwaysAs(sql`COALESCE(data->'promo_types', '[]'::jsonb)`),
    // Its picture: whether it is full art, has a high-resolution image scan, is
    // textless, is oversized, and is a variation of another printing in its set (#83).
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
    // printings by illustration ID (decision 57): a two-faced printing has its pictures
    // only on its faces (research note scryfall-tags.md §6). Empty when it has none.
    illustrationIds: uuid("illustration_ids").array().notNull().generatedAlwaysAs(illustrationIds),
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
    index("card_printing_set_id_idx").on(table.setId),
    index("card_printing_oracle_id_idx").on(table.oracleId),
    // Trigrams let a word match inside names without reading every row.
    index("card_printing_folded_name_idx").using("gin", table.foldedName.op("gin_trgm_ops")),
    index("card_printing_exact_names_idx").using("gin", exactNamesOf(table)),
    // And a name word match inside flavour names (decision 120).
    index("card_printing_folded_flavor_name_idx")
      .using("gin", sql`(${flavorNameOf(table).folded}) gin_trgm_ops`)
      .where(flavorNameOf(table).present),
    // And an a: word match inside artists.
    index("card_printing_folded_artist_idx").using("gin", table.foldedArtist.op("gin_trgm_ops")),
    // And a wm: word find its watermark.
    index("card_printing_watermarks_idx").using("gin", table.watermarks),
    // And a has: word find the printings with a rare field (`present_fields @> …`).
    index("card_printing_present_fields_idx").using("gin", table.presentFields),
    // Trigrams let a t: word match inside type lines without reading every row.
    index("card_printing_type_line_idx").using("gin", table.typeLine.op("gin_trgm_ops")),
    // And a kw: word find its keyword.
    index("card_printing_folded_keywords_idx").using(
      "gin",
      table.foldedKeywords.op("gin_trgm_ops"),
    ),
    // The joke-card rule (search/joke-printings.ts) runs in every search: it reads what
    // it tests from this index alone, over the printings not legal in Vintage, about one
    // in eleven, rather than reading every printing (143 ms of a 150 ms name search).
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
      )
      .where(sql`(${table.legalities}->>'vintage') = 'not_legal'`),
  ],
);

// Scryfall's set list, without digital-only sets. Printings refer to sets by ID,
// without a foreign key, so a set Scryfall hasn't listed yet can't block an import. A
// set Scryfall drops stays, missing, and a new set may take its code; at most one set
// that isn't missing holds a code, and a code typed in a search names that one
// (decision 145).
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
    // TCGplayer's group ID for the set.
    tcgplayerId: integer("tcgplayer_id").generatedAlwaysAs(sql`(data->>'tcgplayer_id')::integer`),
    iconSvgUri: text("icon_svg_uri")
      .notNull()
      .generatedAlwaysAs(sql`data->>'icon_svg_uri'`),
    data: jsonb().$type<ScryfallObject>().notNull(),
    missingSince: date("missing_since", { mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("card_set_current_code_idx")
      .on(table.code)
      .where(sql`${table.missingSince} IS NULL`),
  ],
);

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

// Every keyword some printing in Scryfall's card file lists, digital-only printings'
// included, so kw: can tell a keyword no paper card has (kw:specialize finds nothing)
// from one Scryfall doesn't know (kw:fly is ignored with a warning). Each run that
// reads the card file rebuilds the list (research note §2).
export const cardKeyword = pgTable(
  "card_keyword",
  {
    // As Scryfall writes it: First strike.
    keyword: text().primaryKey(),
    // Folded as kw: and the printings' keyword column fold it: firststrike.
    folded: text()
      .notNull()
      .generatedAlwaysAs(foldLettersAndDigits(sql`keyword`)),
  },
  (table) => [index("card_keyword_folded_idx").on(table.folded)],
);

// The printings the Scryfall import skips as not in paper (decision 31): digital-only
// ones, and a preview no game lists yet. Never shown or searched; prints, sets and
// is:unique count them, as Scryfall's do, and paperprints and papersets those in a set
// of card_set (research note §2, "Print counts"; #166). Each run that reads the card
// file rebuilds them, keeping an odd one's row as it was (decision 39).
export const digitalPrinting = pgTable(
  "digital_printing",
  {
    scryfallId: uuid("scryfall_id").primaryKey(),
    // Missing only on a reversible card, which then stands for itself, as in card_printing.
    oracleId: uuid("oracle_id"),
    setCode: text("set_code").notNull(),
    // Its own set (decision 145); null on a row stored before decision 145.
    setId: uuid("set_id"),
    variation: boolean().notNull(),
  },
  (table) => [index("digital_printing_oracle_id_idx").on(table.oracleId)],
);

// The types in Scryfall's type catalogs (/catalog/card-types, supertypes, creature-types
// and the rest), which t: matches only whole: t:land doesn't find a Lander, t:legend
// finds Legendary (research note §2, "t: and the types Scryfall knows"). Each run of
// the Scryfall import replaces them with that day's catalogs; search reads them here
// and never asks Scryfall (decision 58).
export const cardType = pgTable(
  "card_type",
  {
    // The catalog's name, as in its URL: creature-types.
    catalog: text().notNull(),
    // As Scryfall writes it: Time Lord.
    type: text().notNull(),
    // Lower-cased, as t: compares it: time lord.
    lowered: text()
      .notNull()
      .generatedAlwaysAs(sql`lower(type)`),
  },
  (table) => [
    primaryKey({ columns: [table.catalog, table.type] }),
    index("card_type_lowered_idx").on(table.lowered),
  ],
);

export const importStatus = pgEnum("import_status", ["succeeded", "unchanged", "failed"]);

// One row per import run (glossary), skipped and failed runs included; every row's
// counts carry the run's peak memory (src/db/import-run.ts).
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
export const finishes = ["nonfoil", "foil", "etched"] as const;
export type Finish = (typeof finishes)[number];

const quoted = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(", "));
const finishList = quoted(finishes);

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
    check("card_price_finish", sql`${table.finish} IN (${finishList})`),
    // Postgres sorts NaN above every number, so `> 0` alone lets it in (#583). The
    // column's precision already refuses Infinity.
    check("card_price_price", sql`${table.price} > 0 AND ${table.price} <> 'NaN'`),
  ],
);

// A copy's condition, from best to worst. M4 may change the list when it meets real
// shop files; no search word reads it yet (decision 68).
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

// One row per stock line: what one shop has of one printing, in one finish,
// condition and language. Every inventory route writes here (decision 7), through the
// stock module (stock.ts), the only code besides this that names the table; search reads
// it only through that module's summary. Made-up stock never reaches the
// live database.
export const stockLine = pgTable(
  "stock_line",
  {
    shopId: integer("shop_id")
      .notNull()
      .references(() => shop.id),
    scryfallId: uuid("scryfall_id")
      .notNull()
      .references(() => cardPrinting.scryfallId),
    finish: text().$type<Finish>().notNull(),
    condition: text().$type<Condition>().notNull(),
    // A Scryfall language code.
    lang: text().notNull(),
    // Null when the shop's route says only whether it has the printing.
    quantity: integer(),
    inStock: boolean("in_stock").notNull(),
    // Null when the shop gives no price.
    shopPrice: numeric("shop_price", { precision: 10, scale: 2 }),
    // Which route or file the line came from.
    source: text().notNull(),
    // The line's last updated (glossary): when the shop's latest stock holding it
    // arrived, whether or not the line changed (decision 80).
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.shopId, table.scryfallId, table.finish, table.condition, table.lang],
    }),
    index("stock_line_scryfall_id_idx").on(table.scryfallId),
    check("stock_line_finish", sql`${table.finish} IN (${finishList})`),
    check("stock_line_condition", sql`${table.condition} IN (${conditionList})`),
    check("stock_line_lang", sql`${table.lang} IN (${languageList})`),
    // A count, when there is one, must agree with the flag.
    check(
      "stock_line_quantity",
      sql`${table.quantity} IS NULL OR (${table.quantity} >= 0 AND ${table.inStock} = (${table.quantity} > 0))`,
    ),
    check("stock_line_shop_price", takesShopPrice(table.shopPrice)),
  ],
);

// One row per shop and source: when the source's latest stock for the shop arrived, kept
// when that stock had no lines too, so a stock from the source that arrived earlier writes
// none of its lines however late it comes (decision 142). The digest is of the stock's
// lines as stored, so the same stock written twice is told from another one that arrived
// at the same time.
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

// Copies with no stock line because the stock that listed them and arrived last is no
// longer its source's latest: its source's later stock left them out, or it arrived after
// that one. Each keeps that stock's source and arrival time, so a stock that arrived before
// it can't bring the line back (decision 142).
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
// tag ID because slugs change (decision 57). Each file loads only its own kind.
export const tag = pgTable(
  "tag",
  {
    id: uuid().primaryKey(),
    kind: text().$type<TagKind>().notNull(),
    slug: text().notNull(),
    label: text().notNull(),
    // These three lists are stored sorted, so a build that only reorders them is no change.
    aliases: text().array().notNull(),
    description: text(),
    // The broader and narrower tags, by ID, in the same file.
    parentIds: uuid("parent_ids").array().notNull(),
    childIds: uuid("child_ids").array().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Changes only when the tag does.
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check("tag_kind", sql`${table.kind} IN (${tagKindList})`)],
);

// One tagging: a function tag on a card (its oracle ID) or an art tag on an artwork
// (its illustration ID). Not checked against our printings: every tagging is kept,
// digital-only cards' and extras' too (decision 57). No weight or annotation.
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
    // One index per kind, each holding only its own taggings, so each file's load
    // counts, matches and removes its own kind without reading the other's.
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
