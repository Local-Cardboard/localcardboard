import { sql } from "drizzle-orm";
import { cardPrinting, isFinalFantasy } from "@/db/schema";
import { extraPrinting } from "./extras";
import { inList } from "./sql-helpers";
import type { WordGroup } from "./word-group";

// The foreign black-bordered sets of 1994 and 1995: Revised's (fbb), Fourth Edition's
// (4bb), Renaissance, Rinascimento and Chronicles' Japanese printing (bchr). Scryfall's
// is:fbb is every printing of these five sets and no other, so it names them.
const FOREIGN_BLACK_BORDER_SETS = inList(["fbb", "4bb", "ren", "rin", "bchr"]);

// Previewed by Scryfall, on a card page of its own: its Secret Lair set page (slz),
// which the card data also names Scryfall for, isn't one. Precomputed on the row so
// the search probes card_printing_scryfall_preview_idx without reading TOASTed data.
export const scryfallPreview = sql`${cardPrinting.scryfallPreview}`;

export const printingNicknameWords: WordGroup = {
  isWords: {
    scryfallpreview: () => scryfallPreview,
    ff: () => isFinalFantasy(cardPrinting),
    fbb: () => sql`${cardPrinting.setCode} IN (${FOREIGN_BLACK_BORDER_SETS})`,
    extra: () => extraPrinting,
  },
};
