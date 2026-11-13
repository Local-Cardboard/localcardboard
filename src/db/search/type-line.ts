import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";

// Reading the type line: what the type rules (type-rules.ts) and the stat and mana
// rules (stat-mana-rules.ts) share. A pattern matches whole words, whatever their
// capitals.

// The words, as an alternation for a whole-word pattern.
export const wholeWords = (words: string[]) => `\\m(${words.join("|")})\\M`;

export const CREATURE = wholeWords(["Creature"]);
export const LAND = wholeWords(["Land"]);

// A type as a pattern matching it as written (Power-Plant, B.O.B.).
const escapeType = (type: string) => type.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

// The types, as an alternation of patterns matching each as written.
const typeAlternation = (types: string[]) => {
  const patterns = types.map(escapeType);
  return `(${patterns.join("|")})`;
};

// One of the types, each whole between spaces or the line's ends, as t: matches a type
// Scryfall knows: t:plant doesn't find Power-Plant, t:bolas doesn't find Bolas's, and
// t:human doesn't find "Human?" (Scryfall, Oct 31, 2026; research note §2).
const wholeTypes = (types: string[]) => `(^|\\s)${typeAlternation(types)}(\\s|$)`;

// The type line, across faces (Land // Legendary Creature — Demon), has the pattern.
export const typeLineHas = (pattern: string): SQL => sql`${cardPrinting.typeLine} ~* ${pattern}`;

// The card's rules text gives it one of the types, on a line of its own that says
// "~ is also a …" (Tajuru Paragon: "~ is also a Cleric, Rogue, Warrior, and Wizard."),
// as Scryfall's t: reads it: t:rogue finds the four such cards, though their type lines
// don't say Rogue. A type given only on a condition (Phila, Unsealed: "If the Mirrans
// won …, ~ is also a Rebel") or as "every creature type" (Mistform Ultimus, changelings)
// isn't one (Scryfall, Oct 31, 2026; research note §2, "Types a card's rules text gives
// it"; #102). The type may end the line, with or without a full stop.
const rulesTextGives = (types: string[]): SQL => {
  const anyType = typeAlternation(types);
  const pattern = `(^|\\n)~ is also an? ([^.\\n]*[ ,])?${anyType}([ ,.\\n]|$)`;
  // The plain LIKE first passes over the few cards that could match, much faster than
  // the pattern alone.
  const text = sql`array_to_string(${cardPrinting.faceTildeOracleText}, E'\\n')`;
  return sql`(${text} LIKE '%~ is also a%' AND ${text} ~* ${pattern})`;
};

// The card has one of the types, as t: and the is: words that name types (is:party,
// is:outlaw) read them: whole between spaces in its type line, or given by its rules
// text (Tajuru Paragon is a Rogue; #101, #102).
export const hasType = (types: string[]): SQL => {
  const inTypeLine = typeLineHas(wholeTypes(types));
  const givenByText = rulesTextGives(types);
  return sql`(${inTypeLine} OR ${givenByText})`;
};

// The front face's type line (a card with one face has only its own).
export const frontTypeLine: SQL = sql`split_part(${cardPrinting.typeLine}, ' // ', 1)`;
