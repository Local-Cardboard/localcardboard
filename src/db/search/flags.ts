import { sql } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import type { WordGroup } from "./word-group";

export const flagWords: WordGroup = {
  isWords: {
    gamechanger: () => sql`${cardPrinting.gameChanger}`,
    reserved: () => sql`${cardPrinting.reserved}`,
    booster: () => sql`${cardPrinting.booster}`,
    promo: () => sql`${cardPrinting.promo}`,
    spotlight: () => sql`${cardPrinting.storySpotlight}`,
    digital: () => sql`false`,
  },
};
