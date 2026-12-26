import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { foldAeLigature, marksAsRead } from "@/db/fold";
import { cardPrinting, mightGiveType } from "@/db/schema";
import type { ColourValue } from "@/lib/search/colours";
import { postgresPattern } from "@/lib/search/patterns";
import { readValue } from "@/lib/search/read";
import type { Comparison, Term } from "@/lib/search/reader";
import { readNumberValue, type Side, type StatValue } from "@/lib/search/stats";
import { canonicalValue } from "@/lib/search/words";

// The SQL several search words share, and the rules the search daemon's ops
// (daemon-search.ts) follow too.

const SQL_OPERATORS: Record<Comparison, string> = {
  ":": "=",
  "=": "=",
  "!=": "<>",
  "<": "<",
  "<=": "<=",
  ">": ">",
  ">=": ">=",
};

export function operator(comparison: Comparison): SQL {
  return sql.raw(SQL_OPERATORS[comparison]);
}

export function numberValue(term: Term): StatValue {
  return readValue(readNumberValue(term.value), "number");
}

export function compared(left: SQLWrapper, comparison: Comparison, value: StatValue): SQL {
  const compare = operator(comparison);
  if (value.kind === "number") return sql`${left} ${compare} ${value.number}::numeric`;
  return sql`(${left} ${compare} ANY(${valuesOf(value.stat)})) IS TRUE`;
}

export interface IntegerRange {
  min: bigint;
  max: bigint;
}

export const INT2_RANGE: IntegerRange = { min: -32_768n, max: 32_767n };
export const INT4_RANGE: IntegerRange = { min: -2_147_483_648n, max: 2_147_483_647n };

// Exact decomposition of a decimal string from readNumber() into its integer floor and whether
// it has a non-zero fractional part. Never uses floating-point arithmetic.
export function splitDecimal(number: string): { floor: bigint; hasFraction: boolean } {
  const negative = number.startsWith("-");
  const unsigned = negative ? number.slice(1) : number;
  const [whole = "0", fraction = ""] = unsigned.split(".");
  const absWhole = BigInt(whole || "0");
  const hasFraction = /[1-9]/.test(fraction);
  if (absWhole === 0n && !hasFraction) return { floor: 0n, hasFraction: false };
  if (!negative) return { floor: absWhole, hasFraction };
  return { floor: hasFraction ? -(absWhole + 1n) : -absWhole, hasFraction };
}

// Rewrites an integer column comparison against a decimal string into a sargable integer
// comparison: never casts the column to numeric, never overflows the column's integer type,
// and normalizes `>` to `>= n + 1` so partial indexes like `artist_count >= 2` match `artists>1`.
export function compareInteger(
  column: SQLWrapper,
  comparison: Comparison,
  number: string,
  range: IntegerRange,
  nullable = false,
): SQL {
  const { floor, hasFraction } = splitDecimal(number);
  const present = nullable ? sql`${column} IS NOT NULL` : sql`true`;
  const guard = (condition: SQL) =>
    nullable ? sql`(${column} IS NOT NULL AND ${condition})` : condition;
  const literal = (value: bigint) => sql.raw(String(value));

  switch (comparison) {
    case ":":
    case "=":
      if (hasFraction || floor < range.min || floor > range.max) return sql`false`;
      return guard(sql`${column} = ${literal(floor)}`);
    case "!=":
      if (hasFraction || floor < range.min || floor > range.max) return present;
      return guard(sql`${column} <> ${literal(floor)}`);
    case "<":
    case "<=": {
      const upper = comparison === "<" && !hasFraction ? floor - 1n : floor;
      if (upper < range.min) return sql`false`;
      if (upper >= range.max) return present;
      return guard(sql`${column} <= ${literal(upper)}`);
    }
    case ">":
    case ">=": {
      const lower = comparison === ">" || hasFraction ? floor + 1n : floor;
      if (lower > range.max) return sql`false`;
      if (lower <= range.min) return present;
      return guard(sql`${column} >= ${literal(lower)}`);
    }
  }
}

export function valuesOf(side: Side): SQL {
  if (side === "pow") return sql`${cardPrinting.facePower}`;
  if (side === "tou") return sql`${cardPrinting.faceToughness}`;
  if (side === "loy") return sql`${cardPrinting.faceLoyalty}`;
  if (side === "mv") return sql`${cardPrinting.faceManaValue}`;
  return sql`ARRAY[${frontTotal}]`;
}

export function inList(values: string[]): SQL {
  return sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );
}

// The front face's stats, as Scryfall reads them for pt, order:power and order:toughness:
// the card's own, else its first face's. A card with stats on its back alone has none.
type FaceStats = typeof cardPrinting.facePower;

export function frontStat(stats: FaceStats): SQL {
  return sql`COALESCE(${stats}[1], ${stats}[2])`;
}

const ownTotal = sql`${cardPrinting.facePower}[1] + ${cardPrinting.faceToughness}[1]`;
const firstFaceTotal = sql`${cardPrinting.facePower}[2] + ${cardPrinting.faceToughness}[2]`;
export const frontTotal: SQL = sql`COALESCE(${ownTotal}, ${firstFaceTotal})`;

export const wholeWords = (words: string[]) => `\\m(${words.join("|")})\\M`;

export const CREATURE = wholeWords(["Creature"]);
export const LAND = wholeWords(["Land"]);

const escapeType = (type: string) => type.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

const typeAlternation = (types: string[]) => {
  const patterns = types.map(escapeType);
  return `(${patterns.join("|")})`;
};

// One of the types, each whole between spaces or the line's ends, as t: matches a type
// Scryfall knows: t:plant doesn't find Power-Plant, nor t:bolas Bolas's.
export const wholeTypes = (types: string[]) => `(^|\\s)${typeAlternation(types)}(\\s|$)`;

// The card's rules text gives it one of the types, on a line of its own that says "~ is
// also a …", as Scryfall's t: reads it (#102). A type given on a condition, or as "every
// creature type", isn't one. The type may end the line, with or without a full stop.
export const typesGiven = (types: string[]) =>
  `(^|\\n)~ is also an? ([^.\\n]*[ ,])?${typeAlternation(types)}([ ,.\\n]|$)`;

export const typeLineHas = (pattern: string): SQL => sql`${cardPrinting.typeLine} ~* ${pattern}`;

const rulesTextGives = (types: string[]): SQL => {
  const pattern = typesGiven(types);
  const text = sql`array_to_string(${cardPrinting.faceTildeOracleText}, E'\\n')`;
  return sql`${cardPrinting.scryfallId} = ANY(ARRAY(
    SELECT ${cardPrinting.scryfallId} FROM ${cardPrinting}
    WHERE ${mightGiveType(cardPrinting)} AND ${text} ~* ${pattern}
  ))`;
};

export const hasType = (types: string[]): SQL => {
  const inTypeLine = typeLineHas(wholeTypes(types));
  const givenByText = rulesTextGives(types);
  return sql`(${inTypeLine} OR ${givenByText})`;
};

// Non-capturing alternation for collapsed OR groups of 2+ known types: keeps
// card_printing_type_line_idx usable while compiling to a faster DFA on broad scans.
const nonCapturingWholeTypes = (types: string[]) => {
  const alternatives = types.map(escapeType).join("|");
  return `(?:^|\\s)(?:${alternatives})(?:\\s|$)`;
};

export const hasAnyType = (types: string[]): SQL => {
  const inTypeLine = typeLineHas(nonCapturingWholeTypes(types));
  const givenByText = rulesTextGives(types);
  return sql`(${inTypeLine} OR ${givenByText})`;
};

// Scryfall's one known type that finds others too: t:urza finds Urza's lands and the
// Urzan Automaton token, though t:"urza's" and t:urzan find only their own.
export function typesFoundBy(type: string): string[] {
  return type === "urza" ? [type, "urza's", "urzan"] : [type];
}

export const frontTypeLine: SQL = sql`split_part(${cardPrinting.typeLine}, ' // ', 1)`;

export const hasKeyword = (keywords: string[]): SQL => {
  const each = keywords.map((keyword) => {
    const between = `%|${keyword}|%`;
    return sql`${cardPrinting.foldedKeywords} LIKE ${between}`;
  });
  const anyOf = sql.join(each, sql` OR `);
  return sql`(${anyOf})`;
};

// A card restricted in a format counts as legal there, as on Scryfall.
export const LEGAL = ["legal", "restricted"];
export const BANNED = ["banned"];
export const RESTRICTED = ["restricted"];

// A format missing from the card data counts as neither legal nor banned, never null, so
// a negated word still finds the card.
export const legalityIn = (format: string, legalities: string[]): SQL =>
  sql`(${cardPrinting.legalities}->>${format} IN (${inList(legalities)})) IS TRUE`;

// Scryfall's rarities in the order r> and r< compare them and order:rarity sorts them:
// special between rare and mythic, and bonus above mythic. Each also goes by its first
// letter.
export const RARITIES = ["common", "uncommon", "rare", "special", "mythic", "bonus"];

export function rarityPlace(rarity: SQL): SQL {
  const order = sql`ARRAY[${inList(RARITIES)}]`;
  return sql`array_position(${order}, ${rarity})`;
}

export const DOUBLE_FACED_TOKEN = "double_faced_token";
const TOKEN_LAYOUTS = ["token", DOUBLE_FACED_TOKEN];

export function layoutIn(layouts: string[]): SQL {
  const layoutList = inList(layouts);
  return sql`${cardPrinting.layout} IN (${layoutList})`;
}

// The printings with one of these layouts, or with a face of one, as Scryfall's layout
// words match them (#103): is:reversible is:adventure finds the reversible Omens.
export function layoutOrFaceLayoutIn(layouts: string[]): SQL {
  const own = layoutIn(layouts);
  const ownLayout = layouts.includes("normal")
    ? own
    : sql`(${cardPrinting.layout} <> 'normal' AND ${own})`;
  const layoutList = inList(layouts);
  return sql`(${ownLayout} OR (${cardPrinting.faceLayouts} <> '[]'::jsonb AND ${cardPrinting.faceLayouts} ?| ARRAY[${layoutList}]::text[]))`;
}

// A token or double-faced token layout (an emblem's own layout isn't one).
export const tokenLayout: SQL = layoutIn(TOKEN_LAYOUTS);

// A token layout, or a type line holding Token whatever the layout, as t:token matches
// it. Capitals are folded byte by byte ("C"), which every search's extras rule can afford
// and the locale's folding can't; type lines hold only ASCII and "—".
export const token: SQL = sql`(${tokenLayout}
  OR ${cardPrinting.typeLine} COLLATE "C" ILIKE '%token%')`;

export function inFrames(editions: string[]): SQL {
  if (editions.length === 1 && editions[0] === "future") {
    return sql`${cardPrinting.frame} = 'future'`;
  }
  const editionList = inList(editions);
  return sql`${cardPrinting.frame} IN (${editionList})`;
}

export function hasFrameEffect(effect: string): SQL {
  return sql`${cardPrinting.frameEffects} ? ${effect}`;
}

export const borderless: SQL = sql`${cardPrinting.borderColor} = 'borderless'`;

export const fullArt: SQL = sql`${cardPrinting.fullArt}`;
export const textless: SQL = sql`${cardPrinting.textless}`;
export const oversized: SQL = sql`${cardPrinting.oversized}`;

export function hasPromoType(
  promoType: string,
  printing: { promoTypes: AnyPgColumn } = cardPrinting,
): SQL {
  return sql`${printing.promoTypes} ? ${promoType}`;
}

export const universesBeyond: SQL = hasPromoType("universesbeyond");

export const glossy: SQL = hasPromoType("glossy");
export const surgeFoil: SQL = hasPromoType("surgefoil");
export const galaxyFoil: SQL = hasPromoType("galaxyfoil");
export const fractureFoil: SQL = hasPromoType("fracturefoil");

// The order of collector numbers in one set, as Scryfall's are (#164), over a relation
// with collectorNumberColumns. First every digit as one number, null for a number with
// none. Then, for the same digits, the number with each character but a letter, digit or
// hyphen read as a space, so a symbol comes before a letter (118, 118†, 118†s, 118s).
// Last the number itself, so the order is the same every time. Byte by byte, so it
// doesn't depend on the database's collation.
export const COLLECTOR_NUMBER_ORDER: SQL[] = [
  sql`collector_digits`,
  sql`collector_plain COLLATE "C"`,
  sql`collector_number COLLATE "C"`,
];

export const collectorNumberColumns: SQL = sql`${cardPrinting.collectorNumber} AS collector_number,
  ${cardPrinting.collectorDigits} AS collector_digits,
  ${cardPrinting.collectorPlain} AS collector_plain`;

// m is multicolour, two colours or more, with every comparison, as on Scryfall: `:`, `=`,
// `>` and `>=` find the multicolour cards, `<` and `!=` the others, and `<=` every card.
export const MULTICOLOUR_AS_COUNT: Record<Comparison, [Comparison, number]> = {
  ":": [">=", 2],
  "=": [">=", 2],
  ">": [">=", 2],
  ">=": [">=", 2],
  "<": ["<", 2],
  "!=": ["<", 2],
  "<=": [">=", 0],
};

// With colours, `:` means "fits a deck of these colours" for id: (Scryfall's 2018 post),
// and "at least these" for c:, so c:. finds every card. c:c means colourless.
export function colourComparison(term: Term, value: ColourValue): Comparison {
  if (term.comparison !== ":") return term.comparison;
  if (value.kind !== "colours" && value.kind !== "colourless") return term.comparison;
  if (term.word === "id") return "<=";
  return value.kind === "colourless" ? "=" : ">=";
}

// The set types whose printings in:'s rarities leave out, as Scryfall's do, with Secret
// Lair Drop's (sets.ts).
export const LEFT_OUT_SET_TYPES = ["promo", "masterpiece", "from_the_vault", "memorabilia"];

export type Place = { game: string } | { setType: string } | { rarity: string };

// The game, set type or rarity an in: value names. A rarity goes by its whole name only:
// Scryfall's in:r finds nothing, though r:r is r:rare.
export function placeNamed(value: string): Place | undefined {
  const game = canonicalValue("game", value);
  if (game !== undefined) return { game };
  const setType = canonicalValue("st", value);
  if (setType !== undefined) return { setType };
  const rarity = canonicalValue("r", value);
  return rarity !== undefined && rarity === value.toLowerCase() ? { rarity } : undefined;
}

// A word of fewer than three letters and digits has no trigram, so the folded name index
// returns every printing for it.
export function hasTrigram(matched: string): boolean {
  return matched.replace(/[^a-z0-9]/g, "").length >= 3;
}

export const TODAY = new Set(["now", "today"]);

function textPattern(value: string): string {
  return postgresPattern(foldAeLigature(marksAsRead(value)));
}

// The pattern a term's /…/ runs as. A name's runs over the name as written.
export function termPattern(term: Term): string {
  return term.word === "name" ? postgresPattern(marksAsRead(term.value)) : textPattern(term.value);
}

// A text word's value with its marks read as Scryfall reads them, and whether it reads
// the text's minus signs as hyphens. o: does for a pattern, or for a word holding a hyphen
// or a minus sign: replace() over every rules text costs too much to run for any other.
export function textValue(term: Term): { value: string; minus: boolean } {
  const read = foldAeLigature(marksAsRead(term.value));
  const value = term.form === "regex" ? postgresPattern(read) : read;
  const minus = term.word === "o" && (term.form === "regex" || /[-−]/.test(value));
  return { value, minus };
}
