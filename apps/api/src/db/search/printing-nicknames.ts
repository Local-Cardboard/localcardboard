import { sql } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { inList } from "./sql-helpers";
import { extraPrinting } from "./extras";
import type { WordGroup } from "./word-group";

const previewSource = sql`${cardPrinting.data}->'preview'->>'source'`;
const previewLink = sql`${cardPrinting.data}->'preview'->>'source_uri'`;

const FINAL_FANTASY_GAME = "^ff[ivx]+$";

// The foreign black-bordered sets of 1994 and 1995: Revised's (fbb), Fourth Edition's
// (4bb), Renaissance, Rinascimento and Chronicles' Japanese printing (bchr). Scryfall's
// is:fbb is every printing of these five sets and no other, so it names them.
const FOREIGN_BLACK_BORDER_SETS = inList(["fbb", "4bb", "ren", "rin", "bchr"]);

// Previewed by Scryfall, on a card page of its own: its Secret Lair set page (slz),
// which the card data also names Scryfall for, isn't one. The preview date, a column
// of its own, comes first, so the card data is read only for printings previewed.
export const scryfallPreview = sql`COALESCE(${cardPrinting.previewedAt} IS NOT NULL AND ${previewSource} = 'Scryfall'
  AND ${previewLink} LIKE 'https://scryfall.com/card/%', false)`;

export const printingNicknameWords: WordGroup = {
  isWords: {
    scryfallpreview: () => scryfallPreview,
    ff: () => sql`EXISTS (SELECT FROM jsonb_array_elements_text(${cardPrinting.promoTypes})
      AS promo_type (value) WHERE promo_type.value ~ ${FINAL_FANTASY_GAME})`,
    fbb: () => sql`${cardPrinting.setCode} IN (${FOREIGN_BLACK_BORDER_SETS})`,
    extra: () => extraPrinting,
  },
};
