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

export const MANA_VALUE_ALIASES = ["manavalue", "cmc"] as const;

// What one side of a comparison between two stats can be: a stat, or the mana value.
export type Side = Stat | "mv";

const sideSpellings = new Map<string, Side>();
for (const stat of Object.keys(STAT_WORDS).filter(isStat)) {
  for (const spelling of [stat, ...STAT_WORDS[stat]]) sideSpellings.set(spelling, stat);
}
for (const spelling of ["mv", ...MANA_VALUE_ALIASES]) sideSpellings.set(spelling, "mv");

// A number as typed, with an optional minus sign and decimals: 3, -1, 0.5 or .5. It
// stays text, for Postgres to read exactly. LEADING_NUMBER finds one at the start of a
// value. Scryfall's number words take no plus sign: PLUS_SIGNED finds a value that starts
// with one and a number, as +1 or +0e, which Scryfall keeps whole (research note §2).
const UNSIGNED = String.raw`(\d+(\.\d*)?|\.\d+)`;
export const NUMBER = new RegExp(`^-?${UNSIGNED}$`);
export const LEADING_NUMBER = new RegExp(`^-?${UNSIGNED}`);
export const PLUS_SIGNED = new RegExp(`^\\+${UNSIGNED}`);

// Scryfall ignores a number word's value past 2,461,449,600 either side of 0, read
// exactly: "Value out of range" for 2461449600.0000000001, none for 2461449600.0 (Nov
// 23, 2026; research note §2).
const LARGEST_NUMBER = 2_461_449_600n;

export function isOutOfRange(value: string): boolean {
  if (!NUMBER.test(value)) return false;
  const [whole, fraction = ""] = value.replace(/^-/, "").split(".");
  const size = BigInt(whole || "0");
  return size > LARGEST_NUMBER || (size === LARGEST_NUMBER && /[1-9]/.test(fraction));
}

// A star or an X with only stars after it, which Scryfall reads as 0, as the lookup
// columns read a * or X stat (src/db/schema.ts). Scryfall ends the value after the first
// star or X and reads the rest as more search text: pow=xx is pow=x x, pow=*x pow=* x.
// Stars alone match every card there, so pow=**, pow=x* and pow=x** give pow=0's cards;
// any other rest isn't read here (Nov 23, 2026, research note §2).
const STAR_OR_X = /^[*x]\**$/i;

function numberOf(typed: string): string | undefined {
  if (NUMBER.test(typed)) return typed;
  return STAR_OR_X.test(typed) ? "0" : undefined;
}

export type StatValue = { kind: "number"; number: string } | { kind: "stat"; stat: Side };

export type ManaValue = StatValue | { kind: "even" | "odd" };

// The value of a stat word or the mana value word, `word`: a number, or the other side,
// a stat or the mana value (pow>tou, pow>mv, mv>pow). Scryfall ignores a side compared
// with itself (pow>power, mv>cmc), as "The sides of your comparison must be different"
// (research note §2, "One stat against another").
export function readStatValue(typed: string, word: Side): Read<StatValue> {
  const number = numberOf(typed);
  if (number !== undefined) return { ok: true, value: { kind: "number", number } };
  const stat = sideSpellings.get(typed.toLowerCase());
  if (stat === word) return { ok: false, problem: "the two sides compare the same stat" };
  if (stat) return { ok: true, value: { kind: "stat", stat } };
  return { ok: false, problem: `"${typed}" isn't a number or a stat` };
}

export function readManaValue(typed: string, comparison: Comparison): Read<ManaValue> {
  const value = typed.toLowerCase();
  if (value === "even" || value === "odd") {
    if (comparison !== ":" && comparison !== "=" && comparison !== "!=") {
      return { ok: false, problem: "even and odd take only :, = and !=" };
    }
    return { ok: true, value: { kind: value } };
  }
  const read = readStatValue(typed, "mv");
  if (read.ok || sideSpellings.has(value)) return read;
  return { ok: false, problem: `"${typed}" isn't a number, even or odd` };
}
