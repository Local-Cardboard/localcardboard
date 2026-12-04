import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { inList } from "./compare";

export function inFrames(editions: string[]): SQL {
  const editionList = inList(editions);
  return sql`${cardPrinting.frame} IN (${editionList})`;
}

export function hasFrameEffect(effect: string): SQL {
  return sql`${cardPrinting.frameEffects} ? ${effect}`;
}

export const borderless: SQL = sql`${cardPrinting.borderColor} = 'borderless'`;

export const fullArt: SQL = sql`${cardPrinting.fullArt}`;
export const textless: SQL = sql`${cardPrinting.textless}`;
export const oversized: SQL = sql`${cardPrinting.oversized}`;
