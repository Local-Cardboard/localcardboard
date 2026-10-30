import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { inList } from "./compare";

// The printing's layout: what the layout words (layouts.ts), the type rules
// (type-rules.ts) and the extras hidden by default (extras.ts) share.

export const DOUBLE_FACED_TOKEN = "double_faced_token";
const TOKEN_LAYOUTS = ["token", DOUBLE_FACED_TOKEN];

// The printings with one of these layouts.
export function layoutIn(layouts: string[]): SQL {
  const layoutList = inList(layouts);
  return sql`${cardPrinting.layout} IN (${layoutList})`;
}

// A token or double-faced token layout (an emblem's own layout isn't one, though The
// Ring // The Ring Tempts You is).
export const tokenLayout: SQL = layoutIn(TOKEN_LAYOUTS);

// A token layout, or a type line holding Token whatever the layout, as t:token matches
// it: Scryfall's is:token finds the flip Roles, the reversible Mechtitan and the normal
// Spirit Sorcerer Token, and t:token -is:token nothing (Oct 30, 2026).
export const token: SQL = sql`(${tokenLayout} OR ${cardPrinting.typeLine} ILIKE '%token%')`;
