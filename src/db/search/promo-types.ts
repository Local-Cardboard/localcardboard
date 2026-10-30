import { sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { cardPrinting } from "@/db/schema";

// The promo types in Scryfall's card data: what the kinds of promo (promo-kinds.ts),
// the special foils (special-foils.ts), is:funny (joke-printings.ts) and is:default
// (default.ts) share.

// The printings whose promo types hold this one, as Scryfall's card data spells it: by
// default the searched printing's, or another printing's (an alias of the table).
export function hasPromoType(
  promoType: string,
  printing: { promoTypes: AnyPgColumn } = cardPrinting,
): SQL {
  return sql`${printing.promoTypes} ? ${promoType}`;
}

// The special foils, which is:default leaves out.
export const glossy: SQL = hasPromoType("glossy");
export const surgeFoil: SQL = hasPromoType("surgefoil");
export const galaxyFoil: SQL = hasPromoType("galaxyfoil");
export const fractureFoil: SQL = hasPromoType("fracturefoil");
