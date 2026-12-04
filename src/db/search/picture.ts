import { sql } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { fullArt, oversized, textless } from "./printing-look";
import type { WordGroup } from "./word-group";

export const pictureWords: WordGroup = {
  isWords: {
    full: () => fullArt,
    hires: () => sql`${cardPrinting.highresImage}`,
    textless: () => textless,
    oversized: () => oversized,
    variation: () => sql`${cardPrinting.variation}`,
  },
};
