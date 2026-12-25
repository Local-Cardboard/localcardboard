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
const LEADING_SIDE = new RegExp(`^(?:${longestFirst.join("|")})`, "i");

export function leadingSide(value: string): string | undefined {
  return LEADING_SIDE.exec(value)?.[0];
}

// A number as typed: a run of digits and dots, with an optional minus sign. Scryfall
// reads the run's leading number, with its decimals, or 0 where it has none: pow=0.5.5
// is pow=0.5, and pow=., pow=-. and pow=..5 are pow=0 (Nov 24, 2026). The number stays
// text, for Postgres to read exactly. Scryfall's number words take no plus sign:
// PLUS_SIGNED finds a value that starts with one and a number, a star or an X, Y or Z,
// as +1, +0e, +x or +y, which Scryfall keeps whole (research note §2).
export const PLUS_SIGNED = /^\+[\d.*xyz]/i;

// Where Scryfall ends a number word's plain value: after its number's run of digits and
// dots, a lone star, X, Y or Z counting as one. The reader reads the rest as more search
// text: cn:84a is cn:84 a, pow=xx pow=x x, pow=.x pow=. x and cn:zzz cn:z zz.
const LEADING_NUMBER = /^(?:-?[\d.]+|[*xyz])/i;

export function leadingNumber(value: string): string | undefined {
  return LEADING_NUMBER.exec(value)?.[0];
}

// A lone star, X, Y, Z or dot reads as 0 in every number word, as the lookup columns
// read a * or X stat (src/db/schema.ts): pow=* and pow=x give pow=0's cards (LOC-142).
const ZERO = /^[*.xyz]$/i;
// The (?!\d) lets the leading number end only where its digits do. Without it, a long run of
// digits before a letter is tried at every split, in time that grows with its square.
const NUMBER = /^(-?)(\d+(?:\.\d*)?|\.\d+|(?=\.))(?!\d)[\d.]*$/;

function readNumber(typed: string): string | undefined {
  if (ZERO.test(typed)) return "0";
  const match = NUMBER.exec(typed);
  if (!match) return undefined;
  return match[2] ? match[1]! + match[2] : "0";
}

// Scryfall ignores a number word's value past 2,461,449,600 either side of 0, read
// exactly: "Value out of range" for 2461449600.0000000001, none for 2461449600.0.
const LARGEST_NUMBER = 2_461_449_600n;

export function isOutOfRange(value: string): boolean {
  const number = readNumber(value);
  if (number === undefined) return false;
  const [whole, fraction = ""] = number.replace(/^-/, "").split(".");
  const size = BigInt(whole || "0");
  return size > LARGEST_NUMBER || (size === LARGEST_NUMBER && /[1-9]/.test(fraction));
}

export type StatValue = { kind: "number"; number: string } | { kind: "stat"; stat: Side };

export type ManaValue = StatValue | { kind: "even" | "odd" };

export function readNumberValue(typed: string): Read<StatValue> {
  const number = readNumber(typed);
  if (number !== undefined) return { ok: true, value: { kind: "number", number } };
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
  const number = readNumber(typed);
  if (number !== undefined) return { ok: true, value: { kind: "number", number } };
  const value = typed.toLowerCase();
  if (value === "even" || value === "odd") {
    if (comparison !== ":" && comparison !== "=" && comparison !== "!=") {
      return { ok: false, problem: "even and odd take only :, = and !=" };
    }
    return { ok: true, value: { kind: value } };
  }
  const stat = sideSpellings.get(value);
  if (stat === "mv") return { ok: false, problem: "the two sides compare the same stat" };
  if (stat) return { ok: true, value: { kind: "stat", stat } };
  return { ok: false, problem: `"${typed}" isn't a number, even or odd` };
}
