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
// (#626; Nov 24, 2026).
const MARKS = /[\s!"$%&'*,\-./:;<>?@[\\\]_`{|}]/g;

export function withoutMarks(typed: string): string {
  return typed.replace(MARKS, "");
}

function namedBits(value: string): number | undefined {
  return Object.hasOwn(namedColours, value) ? bitsOf(namedColours[value]!) : undefined;
}

// Scryfall's warning names the lowest character that isn't a colour letter, not the
// first: it upper-cases the value, compares by code point and prints the one it picks
// in lower case. c=52 names “2”, c:xwa “a”, c:a^ “a” (A is below ^), c:🔥ａ “ａ”, c:ß^
// “s” (from SS) (Nov 23, 2026).
function lowestUnknown(value: string): string | undefined {
  return [...value.toUpperCase()]
    .filter((letter) => !"WUBRGC".includes(letter))
    .sort((a, b) => a.codePointAt(0)! - b.codePointAt(0)!)[0]
    ?.toLowerCase();
}

// Scryfall reads a number of colours only as one digit from 0 to 5, and any other
// number as colour letters it doesn't know (c=6, c=10).
export function readColours(typed: string): Read<ColourValue> {
  const value = typed.toLowerCase();
  if (/^[0-5]$/.test(value)) return { ok: true, value: { kind: "count", count: Number(value) } };
  if (MULTICOLOUR.has(value)) return { ok: true, value: { kind: "multicolour" } };
  // No colours: a value of marks alone, as Scryfall reads it (t:pest c:. finds every card).
  if (value === "") return { ok: true, value: { kind: "colours", bits: 0 } };
  if (COLOURLESS.has(value)) return { ok: true, value: { kind: "colourless" } };
  const named = namedBits(value);
  if (named !== undefined) return { ok: true, value: { kind: "colours", bits: named } };
  const unknown = lowestUnknown(value);
  if (unknown !== undefined) return { ok: false, problem: `unknown colour "${unknown}"` };
  if (value.includes("c")) {
    return { ok: false, problem: "a card can't be both coloured and colourless" };
  }
  return { ok: true, value: { kind: "colours", bits: bitsOf(value.toUpperCase()) } };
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
  const value = typed.toLowerCase();
  if (/^[0-6]$/.test(value)) return { ok: true, value: { kind: "count", count: Number(value) } };
  if (MULTICOLOUR.has(value)) return { ok: true, value: { kind: "multicolour" } };
  // No mana: a value of marks alone (t:land produces:. finds every land).
  if (value === "") return { ok: true, value: { kind: "mana", bits: 0 } };
  const named = namedBits(value);
  if (named !== undefined) return { ok: true, value: { kind: "mana", bits: named } };
  const unknown = lowestUnknown(value);
  if (unknown !== undefined) return { ok: false, problem: `unknown mana colour "${unknown}"` };
  const colours = bitsOf(value.replaceAll("c", "").toUpperCase());
  const bits = value.includes("c") ? colours | COLOURLESS_MANA_BIT : colours;
  return { ok: true, value: { kind: "mana", bits } };
}
