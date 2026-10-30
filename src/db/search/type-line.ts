import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";

// Reading the type line: what the type rules (type-rules.ts) and the stat and mana
// rules (stat-mana-rules.ts) share. A pattern matches whole words, whatever their
// capitals.

// The words, as an alternation for a whole-word pattern.
export const wholeWords = (words: string[]) => `\\m(${words.join("|")})\\M`;

export const CREATURE = wholeWords(["Creature"]);
export const LAND = wholeWords(["Land"]);

// The type line, across faces (Land // Legendary Creature — Demon), has the pattern.
export const typeLineHas = (pattern: string): SQL => sql`${cardPrinting.typeLine} ~* ${pattern}`;

// The front face's type line (a card with one face has only its own).
export const frontTypeLine: SQL = sql`split_part(${cardPrinting.typeLine}, ' // ', 1)`;
