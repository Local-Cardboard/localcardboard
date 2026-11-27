// Reading the values of the colour words, `c:`, `id:` and `produces:`, as Scryfall
// takes them (research note §1.1 and §1.2). Pure: the lookup columns and the search
// conditions both use these bits.
import type { Read } from "./read";

// One bit per colour. Colourless mana is a sixth bit, for produced mana only: as a
// colour, colourless is no colours at all.
export const COLOUR_BITS = { W: 1, U: 2, B: 4, R: 8, G: 16 } as const;
export const COLOURLESS_MANA_BIT = 32;

// A value of c: or id:.
export type ColourValue =
  // Exactly these colours, as bits; 0 is none, as a value of marks alone reads (c:.).
  | { kind: "colours"; bits: number }
  // c, colorless or colourless.
  | { kind: "colourless" }
  // A number of colours, as in c=2: one digit from 0 to 5, as Scryfall reads it.
  | { kind: "count"; count: number }
  // m or multicolor: two colours or more.
  | { kind: "multicolour" };

export const bitsOf = (letters: string): number =>
  [...letters].reduce((bits, letter) => bits | COLOUR_BITS[letter as keyof typeof COLOUR_BITS], 0);

// Colour names and the names of colour groups (Scryfall's colour guide): guilds,
// shards, Strixhaven's colleges, wedges, and the four-colour names, each of which
// leaves out one colour (chaos has no white).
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
const MULTICOLOUR = new Set([
  "m",
  "multi",
  "multicolor",
  "multicolour",
  "multicolored",
  "multicoloured",
]);
const COLOURLESS = new Set(["c", "colorless", "colourless"]);

// The marks Scryfall drops from a colour word's value before reading it, a pattern's
// slashes among them: t:pest c:/b/ and c:"/b/" are c:b, t:dragon c:/b|r/, c:/[br]/,
// c:b"r and c:rak.dos are c:br, and t:pest c=-1 is c=1. It names # + = ^ and ~ as
// unknown colours (c:w#, c:/b+/). Marks outside ASCII it drops only in part, and some
// accented letters it reads as their letter; ours drops and folds none (#606;
// Nov 23, 2026). It drops a space in quotes, of each of the 13 kinds measured, all of
// which \s matches: t:dragon c:"b r", c:"b\tr", c:" br " and c:"b\u3000r" are c:br
// (#626; Nov 24, 2026). A non-breaking hyphen the reader keeps beside a hyphen is a
// hyphen, not one of those marks: t:goblin c:r‑‑g is c:r-g (Nov 27, 2026; LOC-27).
const MARKS = /[\s!"$%&'*,\-\u2011./:;<>?@[\\\]_`{|}]/g;
const IS_ASCII_MARK = new Uint8Array(128);
for (let code = 0; code < 128; code += 1) {
  if (MARKS.test(String.fromCharCode(code))) {
    IS_ASCII_MARK[code] = 1;
    MARKS.lastIndex = 0;
  }
}

export function withoutMarks(typed: string): string {
  const len = typed.length;
  let result = "";
  let start = 0;
  for (let i = 0; i < len; i += 1) {
    const code = typed.charCodeAt(i);
    if (code >= 128) return typed.replace(MARKS, "");
    if (IS_ASCII_MARK[code] === 1) {
      if (i > start) result += typed.slice(start, i);
      start = i + 1;
    }
  }
  if (start === 0) return typed;
  return start < len ? result + typed.slice(start) : result;
}

const EMPTY_COLOURS: Read<ColourValue> = { ok: true, value: { kind: "colours", bits: 0 } };
const MULTICOLOUR_VALUE: Read<ColourValue> = { ok: true, value: { kind: "multicolour" } };
const COLOURLESS_VALUE: Read<ColourValue> = { ok: true, value: { kind: "colourless" } };
const BOTH_COLOURED_AND_COLOURLESS: Read<ColourValue> = {
  ok: false,
  problem: "a card can't be both coloured and colourless",
};

const EMPTY_MANA: Read<ProducedMana> = { ok: true, value: { kind: "mana", bits: 0 } };
const MULTICOLOUR_MANA: Read<ProducedMana> = { ok: true, value: { kind: "multicolour" } };

// Every value read by its name. The one-letter spellings (m, c) are left out: a value of
// one character is read before any name is looked up, and with them the shortest name
// would be one letter, so every two-letter value (wu, br) would be looked up for nothing.
const namedColourValues = new Map<string, Read<ColourValue>>();
const namedManaValues = new Map<string, Read<ProducedMana>>();
for (const word of MULTICOLOUR) {
  if (word.length > 1) {
    namedColourValues.set(word, MULTICOLOUR_VALUE);
    namedManaValues.set(word, MULTICOLOUR_MANA);
  }
}
for (const word of COLOURLESS) {
  if (word.length > 1) namedColourValues.set(word, COLOURLESS_VALUE);
}
for (const [name, letters] of Object.entries(namedColours)) {
  const bits = bitsOf(letters);
  namedColourValues.set(name, { ok: true, value: { kind: "colours", bits } });
  namedManaValues.set(name, { ok: true, value: { kind: "mana", bits } });
}

const nameLengths = [...namedColourValues.keys(), ...namedManaValues.keys()].map(
  (name) => name.length,
);
const MIN_NAME_LENGTH = Math.min(...nameLengths);
const MAX_NAME_LENGTH = Math.max(...nameLengths);

function canBeAName(length: number): boolean {
  return length >= MIN_NAME_LENGTH && length <= MAX_NAME_LENGTH;
}

// Scryfall's warning names the lowest character that isn't a colour letter, not the
// first: it upper-cases the value, compares by code point and prints the one it picks
// in lower case. c=52 names “2”, c:xwa “a”, c:a^ “a” (A is below ^), c:🔥ａ “ａ”, c:ß^
// “s” (from SS) (Nov 23, 2026).
function lowestUnknownUnicode(value: string): string | undefined {
  let bestCode = Infinity;
  let bestChar: string | undefined;
  for (const letter of value.toUpperCase()) {
    const code = letter.codePointAt(0)!;
    if (code === 87 || code === 85 || code === 66 || code === 82 || code === 71 || code === 67) {
      continue;
    }
    if (code < bestCode) {
      bestCode = code;
      bestChar = letter;
    }
  }
  return bestChar?.toLowerCase();
}

function readColourLetters<T>(
  typed: string,
  named: Map<string, Read<T>>,
): number | string | Read<T> {
  const len = typed.length;
  let bits = 0;
  let minUnknown = 128;
  let hasUpper = false;
  for (let i = 0; i < len; i += 1) {
    let code = typed.charCodeAt(i);
    if (code >= 128) {
      const lower = typed.toLowerCase();
      if (canBeAName(len)) {
        const match = named.get(lower);
        if (match !== undefined) return match;
      }
      const unknown = lowestUnknownUnicode(lower);
      if (unknown !== undefined) return unknown;
      const colours = bitsOf(lower.replaceAll("c", "").toUpperCase());
      return lower.includes("c") ? colours | COLOURLESS_MANA_BIT : colours;
    }
    if (code >= 97 && code <= 122) code -= 32;
    else if (code >= 65 && code <= 90) hasUpper = true;
    if (code === 87) bits |= COLOUR_BITS.W;
    else if (code === 85) bits |= COLOUR_BITS.U;
    else if (code === 66) bits |= COLOUR_BITS.B;
    else if (code === 82) bits |= COLOUR_BITS.R;
    else if (code === 71) bits |= COLOUR_BITS.G;
    else if (code === 67) bits |= COLOURLESS_MANA_BIT;
    else if (code < minUnknown) minUnknown = code;
  }
  if (hasUpper && canBeAName(len)) {
    const match = named.get(typed.toLowerCase());
    if (match !== undefined) return match;
  }
  if (minUnknown < 128) {
    return String.fromCharCode(minUnknown >= 65 && minUnknown <= 90 ? minUnknown + 32 : minUnknown);
  }
  return bits;
}

// Scryfall reads a number of colours only as one digit from 0 to 5, and any other
// number as colour letters it doesn't know (c=6, c=10).
export function readColours(typed: string): Read<ColourValue> {
  // No colours: a value of marks alone, as Scryfall reads it (t:pest c:. finds every card).
  if (typed === "") return EMPTY_COLOURS;
  const len = typed.length;
  if (len === 1) {
    const code = typed.charCodeAt(0);
    if (code >= 48 && code <= 53) return { ok: true, value: { kind: "count", count: code - 48 } };
    if (code === 109 || code === 77) return MULTICOLOUR_VALUE;
    if (code === 99 || code === 67) return COLOURLESS_VALUE;
    if (code < 128) {
      const upper = code >= 97 && code <= 122 ? code - 32 : code;
      if (upper === 87) return { ok: true, value: { kind: "colours", bits: COLOUR_BITS.W } };
      if (upper === 85) return { ok: true, value: { kind: "colours", bits: COLOUR_BITS.U } };
      if (upper === 66) return { ok: true, value: { kind: "colours", bits: COLOUR_BITS.B } };
      if (upper === 82) return { ok: true, value: { kind: "colours", bits: COLOUR_BITS.R } };
      if (upper === 71) return { ok: true, value: { kind: "colours", bits: COLOUR_BITS.G } };
      const lower = code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : typed;
      return { ok: false, problem: `unknown colour "${lower}"` };
    }
  } else if (canBeAName(len)) {
    const direct = namedColourValues.get(typed);
    if (direct !== undefined) return direct;
  }
  const read = readColourLetters(typed, namedColourValues);
  if (typeof read === "object") return read;
  if (typeof read === "string") return { ok: false, problem: `unknown colour "${read}"` };
  if ((read & COLOURLESS_MANA_BIT) !== 0) return BOTH_COLOURED_AND_COLOURLESS;
  return { ok: true, value: { kind: "colours", bits: read } };
}

export type ProducedMana =
  // Exactly these kinds of mana, as bits, colourless among them.
  | { kind: "mana"; bits: number }
  // A number of kinds of mana, as in produces=2: one digit from 0 to 6, as Scryfall
  // reads it.
  | { kind: "count"; count: number }
  // m or multicolour: two kinds of mana or more.
  | { kind: "multicolour" };

// A value of produces:, in colour letters, with c for colourless mana, a colour's or
// colour group's name, a number of kinds of mana, colourless counting as one, or m.
// Scryfall's produces:white gives produces:w's 416 lands and produces:azorius
// produces:wu's 223, but produces:colorless and produces:colourless are ignored;
// !"Coral Atoll" ({U} and {C}) is produces=2 and produces:m. A number of kinds is one
// digit from 0 to 6: Scryfall reads any other number as colour letters it doesn't know
// (produces=7, produces=05; Nov 23, 2026).
export function readProducedMana(typed: string): Read<ProducedMana> {
  // No mana: a value of marks alone (t:land produces:. finds every land).
  if (typed === "") return EMPTY_MANA;
  const len = typed.length;
  if (len === 1) {
    const code = typed.charCodeAt(0);
    if (code >= 48 && code <= 54) return { ok: true, value: { kind: "count", count: code - 48 } };
    if (code === 109 || code === 77) return MULTICOLOUR_MANA;
    if (code < 128) {
      const upper = code >= 97 && code <= 122 ? code - 32 : code;
      if (upper === 87) return { ok: true, value: { kind: "mana", bits: COLOUR_BITS.W } };
      if (upper === 85) return { ok: true, value: { kind: "mana", bits: COLOUR_BITS.U } };
      if (upper === 66) return { ok: true, value: { kind: "mana", bits: COLOUR_BITS.B } };
      if (upper === 82) return { ok: true, value: { kind: "mana", bits: COLOUR_BITS.R } };
      if (upper === 71) return { ok: true, value: { kind: "mana", bits: COLOUR_BITS.G } };
      if (upper === 67) return { ok: true, value: { kind: "mana", bits: COLOURLESS_MANA_BIT } };
      const lower = code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : typed;
      return { ok: false, problem: `unknown mana colour "${lower}"` };
    }
  } else if (canBeAName(len)) {
    const direct = namedManaValues.get(typed);
    if (direct !== undefined) return direct;
  }
  const read = readColourLetters(typed, namedManaValues);
  if (typeof read === "object") return read;
  if (typeof read === "string") return { ok: false, problem: `unknown mana colour "${read}"` };
  return { ok: true, value: { kind: "mana", bits: read } };
}
