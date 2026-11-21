import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { inList } from "./compare";

// The printing's layout: what the layout words (layouts.ts), the type rules
// (type-rules.ts) and the extras hidden by default (extras.ts) share.

export const DOUBLE_FACED_TOKEN = "double_faced_token";
const TOKEN_LAYOUTS = ["token", DOUBLE_FACED_TOKEN];

export function layoutIn(layouts: string[]): SQL {
  const layoutList = inList(layouts);
  return sql`${cardPrinting.layout} IN (${layoutList})`;
}

// The printings with one of these layouts, or with a face of one, as Scryfall's layout
// words match them (#103): is:reversible is:adventure finds the 3 reversible Omens,
// whose faces' layout is adventure (research note §2, "Layouts").
export function layoutOrFaceLayoutIn(layouts: string[]): SQL {
  const ownLayout = layoutIn(layouts);
  const layoutList = inList(layouts);
  return sql`(${ownLayout} OR ${cardPrinting.faceLayouts} ?| ARRAY[${layoutList}]::text[])`;
}

// A token or double-faced token layout (an emblem's own layout isn't one, though The
// Ring // The Ring Tempts You is).
export const tokenLayout: SQL = layoutIn(TOKEN_LAYOUTS);

// A token layout, or a type line holding Token whatever the layout, as t:token matches
// it: Scryfall's is:token finds the flip Roles, the reversible Mechtitan and the normal
// Spirit Sorcerer Token, and t:token -is:token nothing (Oct 30, 2026). Capitals are
// folded byte by byte ("C"): the database's collation folds each type line through its
// locale, 34 ms over every printing, which the extras rule tests in every search
// (extras.ts), and the two differ only for a letter outside ASCII that folds to one of
// "token"'s, which no type line holds (text.ts: ASCII and "—").
export const token: SQL = sql`(${tokenLayout}
  OR ${cardPrinting.typeLine} COLLATE "C" ILIKE '%token%')`;
