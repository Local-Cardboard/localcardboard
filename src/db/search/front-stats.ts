import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";

// The front face's stats, as Scryfall reads them for pt, order:power and order:toughness:
// the card's own, else its first face's. A card with its stats on the back face alone
// (Westvale Abbey) has none (#141).
type FaceStats = typeof cardPrinting.facePower;

// The card's own power or toughness, else its front face's.
export function frontStat(stats: FaceStats): SQL {
  return sql`COALESCE(${stats}[1], ${stats}[2])`;
}

// The front face's total of power and toughness, one face's pair, never the card's own
// power with a face's toughness.
const ownTotal = sql`${cardPrinting.facePower}[1] + ${cardPrinting.faceToughness}[1]`;
const firstFaceTotal = sql`${cardPrinting.facePower}[2] + ${cardPrinting.faceToughness}[2]`;
export const frontTotal: SQL = sql`COALESCE(${ownTotal}, ${firstFaceTotal})`;
