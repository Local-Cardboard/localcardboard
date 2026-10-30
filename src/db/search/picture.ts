import { sql } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { fullArt, oversized, textless } from "./printing-look";
import type { WordGroup } from "./word-group";

// The picture words (#93), as Scryfall matches them (research note §2, "The
// picture"): each reads the printing's flag in Scryfall's card data (#83).
export const pictureWords: WordGroup = {
  isWords: {
    full: () => fullArt,
    hires: () => sql`${cardPrinting.highresImage}`,
    textless: () => textless,
    oversized: () => oversized,
    variation: () => sql`${cardPrinting.variation}`,
  },
};
