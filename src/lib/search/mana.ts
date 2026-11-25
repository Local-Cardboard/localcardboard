// Reading the values of the mana cost word, `m:`, as Scryfall takes them (research
// note §1.2). Pure: the search conditions use these readings.
import type { Read } from "./read";

// A mana cost as a search asks for it: its generic mana as a whole number of any size
// ({2} is 2) and how many of each other symbol, braced and spelled as Scryfall prints
// them ({G/W}).
export interface ManaCost {
  generic: bigint;
  symbols: Record<string, number>;
}

// Scryfall's card symbols that stand for mana, other than numbers, as its symbology
// lists them (https://api.scryfall.com/symbology, represents_mana; Oct 29, 2026).
const MANA_CARD_SYMBOLS = `W U B R G C S X Y Z H L HW HR ½ ∞
  W/U W/B U/B U/R B/R B/G R/W R/G G/W G/U C/W C/U C/B C/R C/G 2/W 2/U 2/B 2/R 2/G
  W/P U/P B/P R/P G/P C/P W/U/P W/B/P U/B/P U/R/P B/R/P B/G/P R/W/P R/G/P G/W/P G/U/P`
  .trim()
  .split(/\s+/);

// Each symbol by its parts in any order, so {W/G} is Scryfall's {G/W}.
const symbolsByParts = new Map(MANA_CARD_SYMBOLS.map((symbol) => [partsKey(symbol), symbol]));

function partsKey(symbol: string): string {
  return symbol.split("/").sort().join("/");
}

// The letters a value may give without braces: Scryfall reads {H} only braced
// (m:hello warns of H, E and O; Oct 30, 2026).
const UNBRACED = new Set("WUBRGCSXYZL");

export function readManaCost(typed: string): Read<ManaCost> {
  const cost: ManaCost = { generic: 0n, symbols: {} };
  const value = typed.toUpperCase();
  if (value === "") return { ok: false, problem: "no card symbols" };
  // A braced symbol, a number, or one letter: 2WW is {2}{W}{W}.
  for (const found of value.matchAll(/\{([^{}]*)\}|(\d+)|(.)/gu)) {
    const [whole, braced, number, letter] = found;
    if (number !== undefined || (braced !== undefined && /^\d+$/.test(braced))) {
      cost.generic += BigInt(number ?? braced!);
      continue;
    }
    if (letter === "/") return { ok: false, problem: "a split symbol needs braces, as in {2/G}" };
    if (letter === "{") return unknown(value.slice(found.index));
    if (letter !== undefined && !UNBRACED.has(letter)) return unknown(letter);
    const known = symbolsByParts.get(partsKey(braced ?? letter!));
    if (known === undefined) return unknown(whole);
    cost.symbols[`{${known}}`] = (cost.symbols[`{${known}}`] ?? 0) + 1;
  }
  return { ok: true, value: cost };
}

function unknown(symbol: string): Read<never> {
  return { ok: false, problem: `unknown card symbol "${symbol}"` };
}

// A value of devotion:, as the colours it counts and how many symbols: {u/b}{u/b}{u/b}
// counts blue and black, three times.
export interface Devotion {
  colours: string[];
  count: number;
}

export function readDevotion(typed: string): Read<Devotion> {
  const read = readManaCost(typed);
  if (!read.ok) return read;
  const symbols = Object.keys(read.value.symbols);
  const colours = symbols[0]?.slice(1, -1).split("/") ?? [];
  if (
    read.value.generic > 0n ||
    symbols.length !== 1 ||
    colours.length > 2 ||
    !colours.every((colour) => "WUBRG".includes(colour))
  ) {
    return { ok: false, problem: "takes one colour or hybrid symbol, as in {G} or {U/B}" };
  }
  return { ok: true, value: { colours, count: read.value.symbols[symbols[0]!]! } };
}
