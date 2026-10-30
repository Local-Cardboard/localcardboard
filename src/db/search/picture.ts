import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import type { WordGroup } from "./word-group";

// The picture words (#93), as Scryfall matches them (research note §2, "The
// picture"): each reads the printing's flag in Scryfall's card data (#83). fullArt and
// textless are exported for is:default, which leaves out full-art and textless
// printings.
export const pictureWords: WordGroup = {
  isWords: {
    full: () => fullArt,
    hires: () => sql`${cardPrinting.highresImage}`,
    textless: () => textless,
    oversized: () => sql`${cardPrinting.oversized}`,
    variation: () => sql`${cardPrinting.variation}`,
  },
};

export const fullArt: SQL = sql`${cardPrinting.fullArt}`;
export const textless: SQL = sql`${cardPrinting.textless}`;
