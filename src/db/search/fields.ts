import { sql, type SQL } from "drizzle-orm";
import { cardPrinting, type PresentField } from "@/db/schema";
import type { WordGroup } from "./word-group";

// The has: words for ID numbers and pictures (#96, part of #43), as Scryfall matches
// them (research note §2, "ID numbers and pictures"): each matches a printing that has
// the field, on the card or on any face, as the printing's list of fields it has
// records it (#84). has:watermark finds what wm: finds with any watermark: the list
// and the watermarks column agree on every printing (Oct 30, 2026).
export const fieldWords: WordGroup = {
  isWords: {
    indicator: () => hasField("color_indicator"),
    watermark: () => hasField("watermark"),
    multiverseid: () => hasField("multiverse_ids"),
    arenaid: () => hasField("arena_id"),
    mtgoid: () => hasField("mtgo_id"),
    tcgplayer: () => hasField("tcgplayer_id"),
    cardmarket: () => hasField("cardmarket_id"),
    resource: () => hasField("resource_id"),
    illustration: () => hasField("illustration_id"),
  },
};

function hasField(field: PresentField): SQL {
  return sql`${cardPrinting.presentFields} @> ARRAY[${field}]::text[]`;
}
