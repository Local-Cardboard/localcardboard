import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { inList } from "./compare";

// What the format words (formats.ts) and the commander roles (commander-roles.ts) share:
// a printing's legality in a format, as Scryfall's card data gives it (legal,
// not_legal, restricted or banned).

// Legal in the format, a card restricted there counting as legal (Scryfall's !"Sol Ring"
// f:vintage finds it; Oct 30, 2026).
export const LEGAL = ["legal", "restricted"];
export const BANNED = ["banned"];
export const RESTRICTED = ["restricted"];

// The printing's legality in the format is one of `legalities`.
export const legalityIn = (format: string, legalities: string[]): SQL =>
  sql`${cardPrinting.legalities}->>${format} IN (${inList(legalities)})`;
