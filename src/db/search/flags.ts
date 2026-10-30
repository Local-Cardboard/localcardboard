import { sql } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import type { WordGroup } from "./word-group";

// The lists and flags (#89), as Scryfall matches them (research note §2, "Lists and
// flags"): each reads the printing's own flag from Scryfall's card data.
export const flagWords: WordGroup = {
  isWords: {
    gamechanger: () => sql`${cardPrinting.gameChanger}`,
    reserved: () => sql`${cardPrinting.reserved}`,
    booster: () => sql`${cardPrinting.booster}`,
    promo: () => sql`${cardPrinting.promo}`,
    spotlight: () => sql`${cardPrinting.storySpotlight}`,
    // Our card file has no digital printing (decision 31), so this finds nothing here.
    digital: () => sql`false`,
  },
};
