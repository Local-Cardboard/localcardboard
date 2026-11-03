import { sql, type SQL } from "drizzle-orm";
import { inList } from "./compare";

// Scryfall's rarities in the order r> and r< compare them and order:rarity sorts them:
// special between rare and mythic, and bonus above mythic (r>rare r<mythic finds the 358
// special printings, r>mythic the 9 bonus ones, Oct 30, 2026; order:rarity lists
// Akroma's tsb 1, special, between its mythics and its rare lgn 1, Nov 2, 2026; research
// note §2). Each also goes by its first letter. Shared by the r: word (rarity.ts) and
// order:rarity (order.ts).
export const RARITIES = ["common", "uncommon", "rare", "special", "mythic", "bonus"];

// A rarity's place in that order, from 1 for common; null for one not in it.
export function rarityPlace(rarity: SQL): SQL {
  const order = sql`ARRAY[${inList(RARITIES)}]`;
  return sql`array_position(${order}, ${rarity})`;
}
