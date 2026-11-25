// Reading the values of the mana value and stats words, `mv`, `pow`, `tou`, `pt` and
// `loy`, and the number every number word takes, as Scryfall takes them (research note
// §1.2, §1.4 and §2). Pure: the search conditions use these readings.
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

// What a number word can compare with besides a number: a stat, or the mana value.
export type Side = Stat | "mv";

const sideSpellings = new Map<string, Side>();
for (const stat of Object.keys(STAT_WORDS).filter(isStat)) {
  for (const spelling of [stat, ...STAT_WORDS[stat]]) sideSpellings.set(spelling, stat);
}
for (const spelling of ["mv", ...MANA_VALUE_ALIASES]) sideSpellings.set(spelling, "mv");

// A stat or the mana value at the start of a value, by its longest spelling, where
// Scryfall ends a number word's value: pow>toux is pow>tou x, pow>toughnessx
// pow>toughness x, pow>touc pow>tou c and usd>toux usd>tou x (Nov 24, 2026).
const longestFirst = [...sideSpellings.keys()].sort((a, b) => b.length - a.length);
export const LEADING_SIDE = new RegExp(`^(${longestFirst.join("|")})`, "i");

// A number as typed: a run of digits and dots, with an optional minus sign. Scryfall
// reads the run's leading number, with its decimals, or 0 where it has none: pow=0.5.5
// is pow=0.5, and pow=., pow=-. and pow=..5 are pow=0 (Nov 24, 2026). The number stays
// text, for Postgres to read exactly. Scryfall's number words take no plus sign:
// PLUS_SIGNED finds a value that starts with one and a number, a star or an X, as +1,
// +0e or +x, which Scryfall keeps whole (research note §2).
const NUMBER = /^-?[\d.]+$/;
const LEADING_DIGITS = /^-?(\d+(\.\d*)?|\.\d+)/;
export const PLUS_SIGNED = /^\+[\d.*x]/i;

// A lone star or X, which Scryfall reads as 0 in every number word, as the lookup columns
// read a * or X stat (src/db/schema.ts): pow=* and pow=x give pow=0's cards, usd>x
// usd>0's and cn=x cn=0's (Nov 23 and 24, 2026; research note §2).
const STAR_OR_X = /^[*x]$/i;

// Where Scryfall ends a number word's plain value: after its number's run of digits and
// dots, a lone star or X counting as one. The reader reads the rest as more search text:
// cn:84a is cn:84 a, pow=xx pow=x x, prints>xa prints>x a and pow=.x pow=. x (research
// note §2).
export const LEADING_NUMBER = /^(-?[\d.]+|[*x])/i;

export function readNumber(typed: string): Read<string> {
  if (STAR_OR_X.test(typed)) return { ok: true, value: "0" };
  if (!NUMBER.test(typed)) return { ok: false, problem: `"${typed}" isn't a number` };
  return { ok: true, value: LEADING_DIGITS.exec(typed)?.[0] ?? "0" };
}

// Scryfall ignores a number word's value past 2,461,449,600 either side of 0, read
// exactly: "Value out of range" for 2461449600.0000000001, none for 2461449600.0 (Nov
// 23, 2026; research note §2).
const LARGEST_NUMBER = 2_461_449_600n;

export function isOutOfRange(value: string): boolean {
  const number = readNumber(value);
  if (!number.ok) return false;
  const [whole, fraction = ""] = number.value.replace(/^-/, "").split(".");
  const size = BigInt(whole || "0");
  return size > LARGEST_NUMBER || (size === LARGEST_NUMBER && /[1-9]/.test(fraction));
}

export type StatValue = { kind: "number"; number: string } | { kind: "stat"; stat: Side };

export type ManaValue = StatValue | { kind: "even" | "odd" };

// The value of a number word: a number, or a stat or the mana value to compare with, by
// any spelling (pow>tou, mv>pow, usd>toughness, cn:mv; research note §2, "One stat
// against another" and "Where a number word's value ends").
export function readNumberValue(typed: string): Read<StatValue> {
  const number = readNumber(typed);
  if (number.ok) return { ok: true, value: { kind: "number", number: number.value } };
  const stat = sideSpellings.get(typed.toLowerCase());
  if (stat) return { ok: true, value: { kind: "stat", stat } };
  return { ok: false, problem: `"${typed}" isn't a number or a stat` };
}

// The value of a stat word or the mana value word, `word`. Scryfall ignores a side
// compared with itself (pow>power, mv>cmc), as "The sides of your comparison must be
// different".
export function readStatValue(typed: string, word: Side): Read<StatValue> {
  const read = readNumberValue(typed);
  if (read.ok && read.value.kind === "stat" && read.value.stat === word) {
    return { ok: false, problem: "the two sides compare the same stat" };
  }
  return read;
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
