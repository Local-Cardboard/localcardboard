import { type SQL, sql } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import type { WordGroup } from "./word-group";

// Universes Beyond and the special foils (#92), as Scryfall matches them (research note
// §2, "Universes Beyond and special foils"): each reads the printing's promo types in
// Scryfall's card data. The special foils are exported for is:default, which leaves
// them out (#95).
export const universesBeyond: SQL = sql`${cardPrinting.promoTypes} ? 'universesbeyond'`;
export const glossy: SQL = sql`${cardPrinting.promoTypes} ? 'glossy'`;
export const surgeFoil: SQL = sql`${cardPrinting.promoTypes} ? 'surgefoil'`;
export const galaxyFoil: SQL = sql`${cardPrinting.promoTypes} ? 'galaxyfoil'`;
export const fractureFoil: SQL = sql`${cardPrinting.promoTypes} ? 'fracturefoil'`;

export const specialFoilWords: WordGroup = {
  isWords: {
    universesbeyond: () => universesBeyond,
    // Every printing is one or the other: Scryfall's is:universesbeyond
    // is:notuniversesbeyond finds nothing, and the two together find every printing.
    notuniversesbeyond: () => sql`not ${universesBeyond}`,
    glossy: () => glossy,
    surgefoil: () => surgeFoil,
    galaxyfoil: () => galaxyFoil,
    fracturefoil: () => fractureFoil,
  },
};
