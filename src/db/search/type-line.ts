import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";

// Reading the type line: what the type rules (type-rules.ts) and the stat and mana
// rules (stat-mana-rules.ts) share. A pattern matches whole words, whatever their
// capitals.

// The words, as an alternation for a whole-word pattern.
export const wholeWords = (words: string[]) => `\\m(${words.join("|")})\\M`;

export const CREATURE = wholeWords(["Creature"]);
export const LAND = wholeWords(["Land"]);

// One of the types, each whole between spaces or the line's ends, as t: matches a type
// Scryfall knows: t:plant doesn't find Power-Plant, t:bolas doesn't find Bolas's, and
// t:human doesn't find "Human?" (Scryfall, Oct 31, 2026; research note §2).
export const wholeTypes = (types: string[]) =>
  `(^|\\s)(${types.map((type) => type.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("|")})(\\s|$)`;

// The type line, across faces (Land // Legendary Creature — Demon), has the pattern.
export const typeLineHas = (pattern: string): SQL => sql`${cardPrinting.typeLine} ~* ${pattern}`;

// The front face's type line (a card with one face has only its own).
export const frontTypeLine: SQL = sql`split_part(${cardPrinting.typeLine}, ' // ', 1)`;
