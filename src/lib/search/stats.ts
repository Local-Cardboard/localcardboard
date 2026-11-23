// Reading the values of the mana value and stats words, `mv`, `pow`, `tou`, `pt` and
// `loy`, as Scryfall takes them (research note §1.2 and §1.4). Pure: the search
// conditions use these readings.
import type { Read } from "./read";
import type { Comparison } from "./reader";

// The stat words, each with its aliases: the one list the words table, the search
// conditions and pow>tou read. Scryfall has no defense word (research note §1.4).
export const STAT_WORDS = {
  pow: ["power"],
  tou: ["toughness"],
  pt: ["powtou"],
  loy: ["loyalty"],
} as const satisfies Record<string, readonly string[]>;

export type Stat = keyof typeof STAT_WORDS;

export function isStat(word: string): word is Stat {
  return Object.hasOwn(STAT_WORDS, word);
}

// The stats, by every spelling of their search words: pow>tou compares two of them.
const statSpellings = new Map<string, Stat>();
for (const stat of Object.keys(STAT_WORDS).filter(isStat)) {
  for (const spelling of [stat, ...STAT_WORDS[stat]]) statSpellings.set(spelling, stat);
}

// A number as typed, with an optional minus sign and decimals: 3, -1, 0.5 or .5. It
// stays text, for Postgres to read exactly. LEADING_NUMBER finds one at the start of a
// value. Scryfall's number words take no plus sign: PLUS_SIGNED finds a value that starts
// with one and a number, as +1 or +0e, which Scryfall keeps whole (research note §2).
const UNSIGNED = String.raw`(\d+(\.\d*)?|\.\d+)`;
export const NUMBER = new RegExp(`^-?${UNSIGNED}$`);
export const LEADING_NUMBER = new RegExp(`^-?${UNSIGNED}`);
export const PLUS_SIGNED = new RegExp(`^\\+${UNSIGNED}`);

// A value of stars and Xs alone, which Scryfall reads as 0: pow=*, pow=x and pow=** give
// pow=0's cards, loy=x loy=0's and mv=* mv=0's (Nov 23, 2026), as the lookup columns read
// a * or X stat (src/db/schema.ts).
const STARS_AND_XS = /^[*x]+$/i;

// A number as typed, or 0 for stars and Xs alone.
function numberOf(typed: string): string | undefined {
  if (NUMBER.test(typed)) return typed;
  return STARS_AND_XS.test(typed) ? "0" : undefined;
}

export type StatValue = { kind: "number"; number: string } | { kind: "stat"; stat: Stat };

export type ManaValue = { kind: "number"; number: string } | { kind: "even" | "odd" };

// The value of a stat word, `word`: Scryfall ignores a stat compared with itself
// (pow>power), as "The sides of your comparison must be different" (research note §2,
// "One stat against another").
export function readStatValue(typed: string, word: Stat): Read<StatValue> {
  const number = numberOf(typed);
  if (number !== undefined) return { ok: true, value: { kind: "number", number } };
  const stat = statSpellings.get(typed.toLowerCase());
  if (stat === word) return { ok: false, problem: "the two sides compare the same stat" };
  if (stat) return { ok: true, value: { kind: "stat", stat } };
  return { ok: false, problem: `"${typed}" isn't a number or a stat` };
}

export function readManaValue(typed: string, comparison: Comparison): Read<ManaValue> {
  const number = numberOf(typed);
  if (number !== undefined) return { ok: true, value: { kind: "number", number } };
  const value = typed.toLowerCase();
  if (value !== "even" && value !== "odd") {
    return { ok: false, problem: `"${typed}" isn't a number, even or odd` };
  }
  if (comparison !== ":" && comparison !== "=" && comparison !== "!=") {
    return { ok: false, problem: "even and odd take only :, = and !=" };
  }
  return { ok: true, value: { kind: value } };
}
