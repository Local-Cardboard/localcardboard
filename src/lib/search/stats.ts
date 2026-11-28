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

const statWordSet = new Set<string>(Object.keys(STAT_WORDS));

export function isStat(word: string): word is Stat {
  return statWordSet.has(word);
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
// pow>toughness x, pow>touc pow>tou c and usd>toux usd>tou x (Nov 24, 2026). The
// spellings, all lower-case letters, are kept by their first letter in either case,
// longest first.
const longestFirst = [...sideSpellings.keys()].sort((a, b) => b.length - a.length);
const SIDES_BY_FIRST_CODE = new Array<string[] | undefined>(128).fill(undefined);
for (const spelling of longestFirst) {
  for (const code of [spelling.charCodeAt(0), spelling.toUpperCase().charCodeAt(0)]) {
    (SIDES_BY_FIRST_CODE[code] ??= []).push(spelling);
  }
}

export function leadingSide(value: string): string | undefined {
  const first = value.charCodeAt(0);
  const spellings = first < 128 ? SIDES_BY_FIRST_CODE[first] : undefined;
  if (spellings === undefined) return undefined;
  for (let i = 0; i < spellings.length; i += 1) {
    const spelling = spellings[i]!;
    if (startsWithInAnyCase(value, spelling)) {
      return spelling.length === value.length ? value : value.slice(0, spelling.length);
    }
  }
  return undefined;
}

// Whether `value` starts with `lower`, a run of lower-case letters, in either case.
function startsWithInAnyCase(value: string, lower: string): boolean {
  if (value.length < lower.length) return false;
  for (let i = 0; i < lower.length; i += 1) {
    if ((value.charCodeAt(i) | 32) !== lower.charCodeAt(i)) return false;
  }
  return true;
}

// A number as typed: a run of digits and dots, with an optional minus sign. Scryfall
// reads the run's leading number, with its decimals, or 0 where it has none: pow=0.5.5
// is pow=0.5, and pow=., pow=-. and pow=..5 are pow=0 (Nov 24, 2026). The number stays
// text, for Postgres to read exactly. Scryfall's number words take no plus sign:
// PLUS_SIGNED finds a value that starts with one and a number, a star or an X, Y or Z,
// as +1, +0e, +x or +y, which Scryfall keeps whole (research note §2).
export const PLUS_SIGNED = /^\+[\d.*xyz]/i;

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isAsciiDigitOrDot(code: number): boolean {
  return (code >= 48 && code <= 57) || code === 46;
}

// A star, or an X, Y or Z in either case: what Scryfall reads alone as the number 0
// (research note §2, "Where a number word's value ends", LOC-142).
function isStarOrXyz(code: number): boolean {
  return code === 42 || (code >= 88 && code <= 90) || (code >= 120 && code <= 122);
}

// Where Scryfall ends a number word's plain value: after its number's run of digits and
// dots, a lone star, X, Y or Z counting as one. The reader reads the rest as more search
// text: cn:84a is cn:84 a, pow=xx pow=x x, prints>xa prints>x a, pow=.x pow=. x and
// cn:zzz cn:z zz (research note §2).
export function leadingNumber(value: string): string | undefined {
  const len = value.length;
  if (len === 0) return undefined;
  const first = value.charCodeAt(0);
  if (isAsciiDigitOrDot(first)) {
    let i = 1;
    while (i < len && isAsciiDigitOrDot(value.charCodeAt(i))) i += 1;
    return i === len ? value : value.slice(0, i);
  }
  if (first === 45) {
    if (len > 1 && isAsciiDigitOrDot(value.charCodeAt(1))) {
      let i = 2;
      while (i < len && isAsciiDigitOrDot(value.charCodeAt(i))) i += 1;
      return i === len ? value : value.slice(0, i);
    }
    return undefined;
  }
  if (isStarOrXyz(first)) {
    return len === 1 ? value : value[0]!;
  }
  return undefined;
}

// A lone star or X reads as 0 in every number word, as the lookup columns read a * or X
// stat (src/db/schema.ts): pow=* and pow=x give pow=0's cards, usd>x usd>0's and cn=x
// cn=0's (Nov 23 and 24, 2026; research note §2). So does a lone Y or Z, which no stat
// holds: pow=y and pow=Z give pow=0's cards and cn=z cn=0's (Nov 27, 2026; LOC-142).
function readNumber(typed: string): string | undefined {
  const len = typed.length;
  if (len === 0) return undefined;
  if (len === 1) {
    const code = typed.charCodeAt(0);
    if (isAsciiDigit(code)) return typed;
    if (isStarOrXyz(code) || code === 46) return "0";
    return undefined;
  }
  let i = typed.charCodeAt(0) === 45 ? 1 : 0;
  let end = 0;
  const first = typed.charCodeAt(i);
  if (isAsciiDigit(first)) {
    i += 1;
    while (i < len && isAsciiDigit(typed.charCodeAt(i))) i += 1;
    if (i < len && typed.charCodeAt(i) === 46) {
      i += 1;
      while (i < len && isAsciiDigit(typed.charCodeAt(i))) i += 1;
    }
    end = i;
  } else if (first === 46) {
    if (i + 1 < len && isAsciiDigit(typed.charCodeAt(i + 1))) {
      i += 2;
      while (i < len && isAsciiDigit(typed.charCodeAt(i))) i += 1;
      end = i;
    } else {
      i += 1;
    }
  } else {
    return undefined;
  }
  if (i === len) return end === len ? typed : "0";
  for (; i < len; i += 1) {
    if (!isAsciiDigitOrDot(typed.charCodeAt(i))) return undefined;
  }
  return end === 0 ? "0" : typed.slice(0, end);
}

// Scryfall ignores a number word's value past 2,461,449,600 either side of 0, read
// exactly: "Value out of range" for 2461449600.0000000001, none for 2461449600.0 (Nov
// 23, 2026; research note §2).
const LARGEST_NUMBER = 2_461_449_600n;

export function isOutOfRange(value: string): boolean {
  if (value.length <= 9) return false;
  const number = readNumber(value);
  if (number === undefined) return false;
  const [whole, fraction = ""] = number.replace(/^-/, "").split(".");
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
