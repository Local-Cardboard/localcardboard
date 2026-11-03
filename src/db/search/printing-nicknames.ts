import { sql } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { inList } from "./compare";
import { extraPrinting } from "./extras";
import type { WordGroup } from "./word-group";

// The printing nicknames (#132, part of #44): rules we write from card fields, as
// Scryfall publishes none (decision 64), measured against its counts (research note §2,
// "Printing nicknames"). is:fwb is in the words module, ignored: it needs printings our
// English card file doesn't hold.

// Who previewed the printing, and where, in Scryfall's card data.
const previewSource = sql`${cardPrinting.data}->'preview'->>'source'`;
const previewLink = sql`${cardPrinting.data}->'preview'->>'source_uri'`;

// The promo types that name a Final Fantasy game: ffi to ffxvi.
const FINAL_FANTASY_GAME = "^ff[ivx]+$";

// The foreign black-bordered sets of 1994 and 1995: Revised's (fbb), Fourth Edition's
// (4bb), Renaissance, Rinascimento and Chronicles' Japanese printing (bchr). Scryfall's
// is:fbb is every printing of these five sets and no other, so it names them.
const FOREIGN_BLACK_BORDER_SETS = inList(["fbb", "4bb", "ren", "rin", "bchr"]);

export const printingNicknameWords: WordGroup = {
  isWords: {
    // Previewed by Scryfall, on a card page of its own: its Secret Lair set page (slz),
    // which the card data also names Scryfall for, isn't one. The preview date, a column
    // of its own, comes first, so the card data is read only for printings previewed.
    scryfallpreview: () =>
      sql`COALESCE(${cardPrinting.previewedAt} IS NOT NULL AND ${previewSource} = 'Scryfall'
        AND ${previewLink} LIKE 'https://scryfall.com/card/%', false)`,
    // From Final Fantasy: a promo type naming one of its games.
    ff: () => sql`EXISTS (SELECT FROM jsonb_array_elements_text(${cardPrinting.promoTypes})
      AS promo_type (value) WHERE promo_type.value ~ ${FINAL_FANTASY_GAME})`,
    // Foreign black border: a printing of one of those sets.
    fbb: () => sql`${cardPrinting.setCode} IN (${FOREIGN_BLACK_BORDER_SETS})`,
    // One of Scryfall's extras, hidden unless the search names them (extras.ts).
    extra: () => extraPrinting,
  },
};
