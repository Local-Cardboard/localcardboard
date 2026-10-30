// Reading the values of the colour words, `c:`, `id:` and `produces:`, as Scryfall
// takes them (research note §1.1 and §1.2). Pure: the lookup columns and the search
// conditions both use these bits.

// One bit per colour. Colourless mana is a sixth bit, for produced mana only: as a
// colour, colourless is no colours at all.
export const COLOUR_BITS = { W: 1, U: 2, B: 4, R: 8, G: 16 } as const;
export const COLOURLESS_MANA_BIT = 32;

// A value of c: or id:.
export type ColourValue =
  // Exactly these colours, as bits; 0 is colourless.
  | { kind: "colours"; bits: number }
  // A number of colours, as in c=2.
  | { kind: "count"; count: number }
  // m or multicolor: two colours or more.
  | { kind: "multicolour" };

export type Read<T> = { ok: true; value: T } | { ok: false; problem: string };

const bitsOf = (letters: string): number =>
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

export function readColours(typed: string): Read<ColourValue> {
  const value = typed.toLowerCase();
  if (/^\d+$/.test(value)) return { ok: true, value: { kind: "count", count: Number(value) } };
  if (value === "m" || value === "multicolor") return { ok: true, value: { kind: "multicolour" } };
  if (value === "c" || value === "colorless") {
    return { ok: true, value: { kind: "colours", bits: 0 } };
  }
  const named = Object.hasOwn(namedColours, value) ? namedColours[value] : undefined;
  if (named) return { ok: true, value: { kind: "colours", bits: bitsOf(named) } };
  const unknown = [...value].find((letter) => !"wubrgc".includes(letter));
  if (unknown !== undefined || value === "") {
    return { ok: false, problem: `unknown colour "${unknown ?? ""}"` };
  }
  if (value.includes("c")) {
    return { ok: false, problem: "a card can't be both coloured and colourless" };
  }
  return { ok: true, value: { kind: "colours", bits: bitsOf(value.toUpperCase()) } };
}

// A value of produces:, in colour letters, with c for colourless mana.
export function readProducedMana(typed: string): Read<number> {
  const value = typed.toLowerCase();
  const unknown = [...value].find((letter) => !"wubrgc".includes(letter));
  if (unknown !== undefined || value === "") {
    return { ok: false, problem: `unknown mana colour "${unknown ?? ""}"` };
  }
  const colours = bitsOf(value.replaceAll("c", "").toUpperCase());
  return { ok: true, value: value.includes("c") ? colours | COLOURLESS_MANA_BIT : colours };
}
