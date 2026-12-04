import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { inList } from "./compare";

// Legal in the format, a card restricted there counting as legal (Scryfall's !"Sol Ring"
// f:vintage finds it; Oct 30, 2026).
export const LEGAL = ["legal", "restricted"];
export const BANNED = ["banned"];
export const RESTRICTED = ["restricted"];

export const legalityIn = (format: string, legalities: string[]): SQL =>
  sql`${cardPrinting.legalities}->>${format} IN (${inList(legalities)})`;
