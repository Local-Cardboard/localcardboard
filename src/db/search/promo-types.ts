import { sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { cardPrinting } from "@/db/schema";

export function hasPromoType(
  promoType: string,
  printing: { promoTypes: AnyPgColumn } = cardPrinting,
): SQL {
  return sql`${printing.promoTypes} ? ${promoType}`;
}

export const universesBeyond: SQL = hasPromoType("universesbeyond");

export const glossy: SQL = hasPromoType("glossy");
export const surgeFoil: SQL = hasPromoType("surgefoil");
export const galaxyFoil: SQL = hasPromoType("galaxyfoil");
export const fractureFoil: SQL = hasPromoType("fracturefoil");
