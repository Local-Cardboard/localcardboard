import { sql, type SQL } from "drizzle-orm";
import { fractureFoil, galaxyFoil, glossy, hasPromoType, surgeFoil } from "./promo-types";
import type { WordGroup } from "./word-group";

// Universes Beyond and the special foils (#92), as Scryfall matches them (research note
// §2, "Universes Beyond and special foils"): each reads the printing's promo types in
// Scryfall's card data.
const universesBeyond: SQL = hasPromoType("universesbeyond");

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
