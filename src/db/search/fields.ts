import { sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { cardPrinting, type PresentField } from "@/db/schema";
import type { WordGroup } from "./word-group";

// The has: words for ID numbers and pictures (#96, part of #43), as Scryfall matches
// them (research note §2, "ID numbers and pictures"): each matches a printing that has
// the field, on the card or on any face, as the printing's list of fields it has
// records it (#84). has:watermark finds what wm: finds with any watermark: the list
// and the watermarks column agree on every printing (Oct 30, 2026). Not has:resource:
// Scryfall's search knows about twice the resource IDs its card data publishes, so
// words.ts ignores it (Ronny, Oct 31).
//
// And those for text and parts (#97, part of #43), research note §2, "Text and parts":
// the same, but for has:related, which Scryfall answers for the card, and has:back,
// which asks for a card back other than the standard one.
export const fieldWords: WordGroup = {
  isWords: {
    indicator: () => hasField("color_indicator"),
    watermark: () => hasField("watermark"),
    multiverseid: () => hasField("multiverse_ids"),
    arenaid: () => hasField("arena_id"),
    mtgoid: () => hasField("mtgo_id"),
    tcgplayer: () => hasField("tcgplayer_id"),
    cardmarket: () => hasField("cardmarket_id"),
    illustration: () => hasField("illustration_id"),
    artist: () => hasField("artist"),
    flavor: () => hasField("flavor_text"),
    flavorname: () => hasField("flavor_name"),
    // Scryfall's search looks through every language for these two; our card file
    // holds a printing in another language only when it has no English one.
    localizedname: () => hasField("printed_name"),
    printedtext: () => hasField("printed_text"),
    related: () => relatedCard,
    back: () => nonStandardBack,
    lights: () => hasField("attraction_lights"),
    stamp: () => hasField("security_stamp"),
  },
};

function hasField(field: PresentField): SQL {
  return sql`${cardPrinting.presentFields} @> ARRAY[${field}]::text[]`;
}

// Every printing of a card one of whose printings lists related cards: Scryfall's
// is:related finds Dragon Fodder's ps11 98, which lists none, as its ala 97 lists its
// Goblin token (Oct 30, 2026). EXISTS, not IN: one printing with no oracle ID
// (decision 47) listing related cards would put a null in the list, and -is:related
// would find nothing.
const related = alias(cardPrinting, "related");
const relatedCard = sql`EXISTS (SELECT FROM ${cardPrinting} AS related
  WHERE ${related.oracleId} = ${cardPrinting.oracleId}
    AND ${related.presentFields} @> ARRAY['all_parts']::text[])`;

// The card back nearly every printing has (103,109 of 110,579 on Oct 30, 2026). A
// two-faced printing has no card back of its own, so no non-standard one, and
// not:back finds it (false, not null, so negating it is true).
const STANDARD_BACK = "0aeebaf5-8c7d-4636-9e82-8c27447861f7";
const nonStandardBack = sql`COALESCE(${cardPrinting.cardBackId} <> ${STANDARD_BACK}::uuid, false)`;
