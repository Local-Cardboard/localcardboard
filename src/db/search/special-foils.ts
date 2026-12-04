import { sql } from "drizzle-orm";
import { fractureFoil, galaxyFoil, glossy, surgeFoil, universesBeyond } from "./promo-types";
import type { WordGroup } from "./word-group";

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
