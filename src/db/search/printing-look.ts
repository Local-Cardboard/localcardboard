import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { inList } from "./compare";

// How a printing looks, as Scryfall's card data records it: what the frame and border
// words (look.ts), the picture words (picture.ts) and is:default (default.ts) share.

// The printings in one of these frame editions.
export function inFrames(editions: string[]): SQL {
  const editionList = inList(editions);
  return sql`${cardPrinting.frame} IN (${editionList})`;
}

// The printings with this frame effect, as Scryfall's card data names it.
export function hasFrameEffect(effect: string): SQL {
  return sql`${cardPrinting.frameEffects} ? ${effect}`;
}

export const borderless: SQL = sql`${cardPrinting.borderColor} = 'borderless'`;

// The picture's flags.
export const fullArt: SQL = sql`${cardPrinting.fullArt}`;
export const textless: SQL = sql`${cardPrinting.textless}`;
export const oversized: SQL = sql`${cardPrinting.oversized}`;
