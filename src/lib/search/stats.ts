// Reading the values of the mana value and stats words, `mv`, `pow`, `tou`, `pt`,
// `loy` and `def`, as Scryfall takes them (research note §1.2 and §1.4). Pure: the
// search conditions use these readings.
import type { Comparison } from "./reader";
import type { Read } from "./colours";

export type Stat = "pow" | "tou" | "pt" | "loy" | "def";

// The stats, by every spelling of their search words: pow>tou compares two of them.
const statSpellings: Record<string, Stat> = {
  pow: "pow",
  power: "pow",
  tou: "tou",
  toughness: "tou",
  pt: "pt",
  powtou: "pt",
  loy: "loy",
  loyalty: "loy",
  def: "def",
};

// A number as typed, with an optional sign and decimals: 3, -1, 0.5 or .5. It stays
// text, for Postgres to read exactly.
const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

export type StatValue = { kind: "number"; number: string } | { kind: "stat"; stat: Stat };

export type ManaValue = { kind: "number"; number: string } | { kind: "even" | "odd" };

export function readStatValue(typed: string): Read<StatValue> {
  if (NUMBER.test(typed)) return { ok: true, value: { kind: "number", number: typed } };
  const stat = Object.hasOwn(statSpellings, typed.toLowerCase())
    ? statSpellings[typed.toLowerCase()]
    : undefined;
  if (stat) return { ok: true, value: { kind: "stat", stat } };
  return { ok: false, problem: `"${typed}" isn't a number or a stat` };
}

export function readManaValue(typed: string, comparison: Comparison): Read<ManaValue> {
  if (NUMBER.test(typed)) return { ok: true, value: { kind: "number", number: typed } };
  const value = typed.toLowerCase();
  if (value !== "even" && value !== "odd") {
    return { ok: false, problem: `"${typed}" isn't a number, even or odd` };
  }
  if (comparison !== ":" && comparison !== "=" && comparison !== "!=") {
    return { ok: false, problem: "even and odd take only :, = and !=" };
  }
  return { ok: true, value: { kind: value } };
}
