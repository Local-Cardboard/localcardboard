import type { Read } from "./read";

export const COLOUR_BITS = { W: 1, U: 2, B: 4, R: 8, G: 16 } as const;
export const COLOURLESS_MANA_BIT = 32;

export type ColourValue =
  | { kind: "colours"; bits: number }
  | { kind: "colourless" }
  | { kind: "count"; count: number }
  | { kind: "multicolour" };

export const bitsOf = (letters: string): number =>
  [...letters].reduce((bits, letter) => bits | COLOUR_BITS[letter as keyof typeof COLOUR_BITS], 0);

const namedColours: Record<string, string> = {
  white: "W",
  blue: "U",
  black: "B",
  red: "R",
  green: "G",
  azorius: "WU",
  dimir: "UB",
  rakdos: "BR",
  gruul: "RG",
  selesnya: "GW",
  orzhov: "WB",
  izzet: "UR",
  golgari: "BG",
  boros: "RW",
  simic: "GU",
  bant: "GWU",
  esper: "WUB",
  grixis: "UBR",
  jund: "BRG",
  naya: "RGW",
  silverquill: "WB",
  prismari: "UR",
  witherbloom: "BG",
  lorehold: "RW",
  quandrix: "GU",
  abzan: "WBG",
  jeskai: "URW",
  sultai: "BGU",
  mardu: "RWB",
  temur: "GUR",
  chaos: "UBRG",
  aggression: "WBRG",
  altruism: "WURG",
  growth: "WUBG",
  artifice: "WUBR",
};

// Scryfall's spellings of multicolour and of colourless: t:pest c:multicolour, c:multi,
// c:multicolored and c:multicoloured give c:m's 4 cards, c:colourless c:c's 1, and
// c:multicolors is ignored (Nov 23, 2026).
const MULTICOLOUR = ["m", "multi", "multicolor", "multicolour", "multicolored", "multicoloured"];
const COLOURLESS = ["c", "colorless", "colourless"];

// The marks Scryfall drops from a colour word's value before reading it, a pattern's
// slashes among them: t:pest c:/b/ and c:"/b/" are c:b, t:dragon c:/b|r/, c:/[br]/,
// c:b"r and c:rak.dos are c:br, and t:pest c=-1 is c=1. It names # + = ^ and ~ as
// unknown colours (c:w#, c:/b+/). Marks outside ASCII it drops only in part, and some
// accented letters it reads as their letter (#606, not followed). In quotes Scryfall
// drops spaces, including U+200B (#626, LOC-187). A non-breaking hyphen the reader keeps
// beside a hyphen is a hyphen, not one of those marks: c:r‑‑g is c:r-g (LOC-27).
const MARKS = /[\s\u200b!"$%&'*,\-\u2011./:;<>?@[\\\]_`{|}]/g;

export function withoutMarks(typed: string): string {
  return typed.replace(MARKS, "");
}

const namedColourValues = new Map<string, Read<ColourValue>>();
const namedManaValues = new Map<string, Read<ProducedMana>>();
for (const word of MULTICOLOUR) {
  namedColourValues.set(word, { ok: true, value: { kind: "multicolour" } });
  namedManaValues.set(word, { ok: true, value: { kind: "multicolour" } });
}
for (const word of COLOURLESS) {
  namedColourValues.set(word, { ok: true, value: { kind: "colourless" } });
}
for (const [name, letters] of Object.entries(namedColours)) {
  const bits = bitsOf(letters);
  namedColourValues.set(name, { ok: true, value: { kind: "colours", bits } });
  namedManaValues.set(name, { ok: true, value: { kind: "mana", bits } });
}

// Scryfall's warning names the lowest character that isn't a colour letter, not the
// first: it upper-cases the value, compares by code point and prints the one it picks
// in lower case. c=52 names “2”, c:xwa “a”, c:a^ “a” (A is below ^), c:🔥ａ “ａ”, c:ß^
// “s” (from SS) (Nov 23, 2026).
function lowestUnknown(value: string): string | undefined {
  let lowest: string | undefined;
  for (const letter of value.toUpperCase()) {
    if ("WUBRGC".includes(letter)) continue;
    if (lowest === undefined || letter.codePointAt(0)! < lowest.codePointAt(0)!) lowest = letter;
  }
  return lowest?.toLowerCase();
}

// A colour's name, or colour letters with c for colourless mana as COLOURLESS_MANA_BIT;
// otherwise the character to name in the warning.
function readColourLetters<T>(
  typed: string,
  named: Map<string, Read<T>>,
): number | string | Read<T> {
  const lower = typed.toLowerCase();
  const match = named.get(lower);
  if (match !== undefined) return match;
  const unknown = lowestUnknown(lower);
  if (unknown !== undefined) return unknown;
  const colours = bitsOf(lower.replaceAll("c", "").toUpperCase());
  return lower.includes("c") ? colours | COLOURLESS_MANA_BIT : colours;
}

// Scryfall reads a number of colours only as one digit from 0 to 5, and any other
// number as colour letters it doesn't know (c=6, c=10). A value of marks alone is no
// colours (t:pest c:. finds every card).
export function readColours(typed: string): Read<ColourValue> {
  if (/^[0-5]$/.test(typed)) return { ok: true, value: { kind: "count", count: Number(typed) } };
  const read = readColourLetters(typed, namedColourValues);
  if (typeof read === "object") return read;
  if (typeof read === "string") return { ok: false, problem: `unknown colour "${read}"` };
  if ((read & COLOURLESS_MANA_BIT) !== 0) {
    return { ok: false, problem: "a card can't be both coloured and colourless" };
  }
  return { ok: true, value: { kind: "colours", bits: read } };
}

export type ProducedMana =
  | { kind: "mana"; bits: number }
  | { kind: "count"; count: number }
  | { kind: "multicolour" };

// A value of produces:, in colour letters, with c for colourless mana, a colour's or
// colour group's name, a number of kinds of mana, colourless counting as one, or m.
// Scryfall's produces:white gives produces:w's 416 lands and produces:azorius
// produces:wu's 223, but produces:colorless and produces:colourless are ignored;
// !"Coral Atoll" ({U} and {C}) is produces=2 and produces:m. A number of kinds is one
// digit from 0 to 6: Scryfall reads any other number as colour letters it doesn't know
// (produces=7, produces=05; Nov 23, 2026). A value of marks alone is no mana.
export function readProducedMana(typed: string): Read<ProducedMana> {
  if (/^[0-6]$/.test(typed)) return { ok: true, value: { kind: "count", count: Number(typed) } };
  const read = readColourLetters(typed, namedManaValues);
  if (typeof read === "object") return read;
  if (typeof read === "string") return { ok: false, problem: `unknown mana colour "${read}"` };
  return { ok: true, value: { kind: "mana", bits: read } };
}
