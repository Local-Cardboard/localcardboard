import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import {
  readColours,
  readProducedMana,
  withoutMarks,
  type ColourValue,
} from "@/lib/search/colours";
import { readDevotion, readManaCost, type ManaCost } from "@/lib/search/mana";
import { readValue } from "@/lib/search/read";
import type { Comparison, Term } from "@/lib/search/reader";
import {
  isStat,
  readManaValue,
  readStatValue,
  STAT_WORDS,
  type Side,
  type Stat,
  type StatValue,
} from "@/lib/search/stats";
import { canonicalValue } from "@/lib/search/words";
import {
  BANNED,
  colourComparison,
  compared,
  inList,
  LEGAL,
  legalityIn,
  MULTICOLOUR_AS_COUNT,
  numberValue,
  operator,
  RARITIES,
  RESTRICTED,
  valuesOf,
} from "./sql-helpers";
import type { WordGroup } from "./word-group";

// A card's colours, costs, stats, legality and rarity, as Scryfall matches them (research
// note §1 and §7). A word that tests each face finds a card when any face matches, so its
// negation rejects the card then.
export const cardWords: WordGroup = {
  conditions: {
    c: colourCondition,
    id: colourCondition,
    produces: colourCondition,
    m: manaCondition,
    devotion: devotionCondition,
    mv: manaValueCondition,
    ...Object.fromEntries(
      Object.keys(STAT_WORDS)
        .filter(isStat)
        .map((stat) => [stat, (term: Term) => statCondition(stat, term)]),
    ),
    f: (term) => legalityCondition(term, LEGAL),
    banned: (term) => legalityCondition(term, BANNED),
    restricted: (term) => legalityCondition(term, RESTRICTED),
    game: (term) => sql`${cardPrinting.games} ? ${term.value.toLowerCase()}`,
    r: rarityCondition,
    edhrec: edhrecRankCondition,
  },
};

// `c:` tests the card's colours on any face, `id:` its colour identity, and `produces:`
// the mana it can make.
function colourCondition(term: Term): SQL {
  if (term.word === "produces") return producedManaCondition(term);
  const value = readValue(readColours(withoutMarks(term.value)), "colour");
  const comparison = colourComparison(term, value);
  if (term.word === "id") {
    return colourValueCondition(cardPrinting.colorIdentity, comparison, value);
  }
  const test = colourValueCondition(sql.raw("face.colors"), comparison, value);
  return sql`EXISTS (SELECT 1 FROM unnest(${cardPrinting.faceColors}) AS face (colors) WHERE ${test})`;
}

const producedKinds = sql`bit_count(${cardPrinting.producedMana}::integer::bit(6))`;

// `:` means "at least these". `<` and `<=` mean some of these and no other, so they leave
// out a card that makes no mana, as Scryfall does; `!=` keeps it. A number counts the
// kinds of mana, `:` as `=`. m leaves out a card that makes no mana with every comparison.
function producedManaCondition(term: Term): SQL {
  const wanted = readValue(readProducedMana(withoutMarks(term.value)), "produced mana");
  const makesMana = sql`${cardPrinting.producedMana} <> 0`;
  if (wanted.kind === "count") {
    return compareNumbers(producedKinds, term.comparison, wanted.count);
  }
  if (wanted.kind === "multicolour") {
    const [asComparison, asCount] = MULTICOLOUR_AS_COUNT[term.comparison];
    return sql`(${producedKinds} ${operator(asComparison)} ${asCount} AND ${makesMana})`;
  }
  const comparison = term.comparison === ":" ? ">=" : term.comparison;
  const test = compareSets(cardPrinting.producedMana, comparison, wanted.bits);
  if (comparison !== "<" && comparison !== "<=") return test;
  return sql`(${test} AND ${makesMana})`;
}

function colourValueCondition(
  bits: SQL | AnyColumn,
  comparison: Comparison,
  value: ColourValue,
): SQL {
  if (value.kind === "colourless") return compareSets(bits, comparison, 0);
  if (value.kind === "colours") return compareSets(bits, comparison, value.bits);
  const count = sql`bit_count(${bits}::integer::bit(5))`;
  // `:` with a number means exactly that many, as Scryfall gives c:2 and c=2 alike.
  if (value.kind === "count") return compareNumbers(count, comparison, value.count);
  const [asComparison, asCount] = MULTICOLOUR_AS_COUNT[comparison];
  return compareNumbers(count, asComparison, asCount);
}

function compareSets(bits: SQL | AnyColumn, comparison: Comparison, value: number): SQL {
  const wanted = sql.raw(String(value));
  const hasAll = sql`(${bits} & ${wanted}) = ${wanted}`;
  const hasNoOthers = sql`(${bits} & ~${wanted}) = 0`;
  const same = sql`${bits} = ${wanted}`;
  switch (comparison) {
    case ":":
    case "=":
      return same;
    case "!=":
      return sql`NOT (${same})`;
    case ">=":
      return hasAll;
    case ">":
      return sql`(${hasAll} AND NOT (${same}))`;
    case "<=":
      return hasNoOthers;
    case "<":
      return sql`(${hasNoOthers} AND NOT (${same}))`;
  }
}

function compareNumbers(count: SQL, comparison: Comparison, value: number): SQL {
  const number = sql.raw(String(value));
  return sql`${count} ${operator(comparison)} ${number}`;
}

// `m:` tests each face's mana cost. "Greater" means the same symbols and more, "less" a
// subset, and `:` at least these symbols.
function manaCondition(term: Term): SQL {
  const wanted = readValue(readManaCost(term.value), "mana");
  const test = compareCosts(sql.raw("face.cost"), term.comparison, wanted);
  return sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${cardPrinting.faceManaCost})
    AS face (cost) WHERE ${test})`;
}

function compareCosts(cost: SQL, comparison: Comparison, wanted: ManaCost): SQL {
  const same = sql`(${hasAll(cost, wanted)} AND ${hasNoOthers(cost, wanted)})`;
  switch (comparison) {
    case "=":
      return same;
    case "!=":
      return sql`NOT ${same}`;
    case ":":
    case ">=":
      return hasAll(cost, wanted);
    case ">":
      return sql`(${hasAll(cost, wanted)} AND NOT ${same})`;
    case "<=":
      return hasNoOthers(cost, wanted);
    case "<":
      return sql`(${hasNoOthers(cost, wanted)} AND NOT ${same})`;
  }
}

// Every symbol asked for, and at least as much generic mana. A face with no cost has
// none of them, not even {0}.
function hasAll(cost: SQL, wanted: ManaCost): SQL {
  const genericWanted = sql`${String(wanted.generic)}::numeric`;
  const symbolTests = Object.entries(wanted.symbols).map(([symbol, count]) => {
    const found = symbolCount(cost, symbol);
    return sql`${found} >= ${wholeNumber(count)}`;
  });
  const tests = [sql`${cost} <> ''`, sql`${generic(cost)} >= ${genericWanted}`, ...symbolTests];
  return sql`(${sql.join(tests, sql` AND `)})`;
}

// No symbol but those asked for, none more often, and no more generic mana. Every value
// asked for holds at least {0}, so a face with no cost always passes.
function hasNoOthers(cost: SQL, wanted: ManaCost): SQL {
  const symbols = Object.keys(wanted.symbols);
  const others = symbols.reduce(
    (rest, symbol) => sql`replace(${rest}, ${symbol}, '')`,
    sql`regexp_replace(${cost}, '\\{\\d+\\}', '', 'g')`,
  );
  const genericWanted = sql`${String(wanted.generic)}::numeric`;
  const symbolTests = symbols.map((symbol) => {
    const found = symbolCount(cost, symbol);
    return sql`${found} <= ${wholeNumber(wanted.symbols[symbol]!)}`;
  });
  const tests = [sql`${others} = ''`, sql`${generic(cost)} <= ${genericWanted}`, ...symbolTests];
  return sql`(${sql.join(tests, sql` AND `)})`;
}

// The generic mana in a cost: its numbered symbols added up, as Scryfall reads Colorless
// Ultimatum's {2}{C}{C}{C}{2} as {4}{C}{C}{C}.
function generic(cost: SQL): SQL {
  return sql`(SELECT COALESCE(sum(numbered[1]::numeric), 0)
    FROM regexp_matches(${cost}, '\\{(\\d+)\\}', 'g') AS numbered)`;
}

function symbolCount(cost: SQL, symbol: string): SQL {
  const symbolLength = wholeNumber(symbol.length);
  return sql`((length(${cost}) - length(replace(${cost}, ${symbol}, ''))) / ${symbolLength})`;
}

function wholeNumber(value: number): SQL {
  return sql.raw(String(value));
}

// A permanent's devotion to colours is how many symbols of those colours its mana cost
// has. Each face that is a permanent counts on its own. `:` means at least that much.
function devotionCondition(term: Term): SQL {
  const { colours, count } = readValue(readDevotion(term.value), "devotion");
  const symbol = sql.raw(`'\\{[^}]*[${colours.join("")}][^}]*\\}'`);
  const comparison = operator(term.comparison === ":" ? ">=" : term.comparison);
  const wanted = sql.raw(String(count));
  return sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${cardPrinting.permanentManaCost})
    AS face (cost) WHERE regexp_count(face.cost, ${symbol}) ${comparison} ${wanted})`;
}

// `mv`, `pow`, `tou` and `loy` test each face, and `pt` (their total) the front face alone.
// One stat against another tests every pair of faces. The schema's lookup columns read
// values that aren't numbers (*, 1+*, X, ?, ∞).
function statCondition(stat: Stat, term: Term): SQL {
  const value = readValue(readStatValue(term.value, stat), "stat");
  return sideCondition(stat, value, term.comparison);
}

const NUMBER_ON_LEFT: Record<Comparison, Comparison> = {
  ":": ":",
  "=": "=",
  "!=": "!=",
  "<": ">",
  ">": "<",
  "<=": ">=",
  ">=": "<=",
};

function sideCondition(side: Side, value: StatValue, comparison: Comparison): SQL {
  if (value.kind === "number") {
    return compared(sql`${value.number}::numeric`, NUMBER_ON_LEFT[comparison], {
      kind: "stat",
      stat: side,
    });
  }
  const faceMeets = compared(sql`one.stat`, comparison, value);
  return sql`EXISTS (SELECT 1 FROM unnest(${valuesOf(side)}) AS one (stat) WHERE ${faceMeets})`;
}

function manaValueCondition(term: Term): SQL {
  const value = readValue(readManaValue(term.value, term.comparison), "mana value");
  if (value.kind === "number" || value.kind === "stat") {
    return sideCondition("mv", value, term.comparison);
  }
  const test = parityTest(term.comparison === "!=", value.kind);
  return sql`EXISTS (SELECT 1 FROM unnest(${cardPrinting.faceManaValue}) AS face (mv) WHERE ${test})`;
}

// mv:even, mv=odd and mv!=even. A half is neither even nor odd, so mv!=even finds it.
function parityTest(negated: boolean, parity: "even" | "odd"): SQL {
  const remainder = sql.raw(parity === "even" ? "0" : "1");
  const equals = operator(negated ? "!=" : "=");
  return sql`mod(face.mv, 2) ${equals} ${remainder}`;
}

// Restricted cards count as legal in f:, and format aliases apply (f:edh is f:commander).
function legalityCondition(term: Term, legalities: string[]): SQL {
  const format = canonicalValue(term.word, term.value) ?? term.value;
  return legalityIn(format, legalities);
}

function rarityCondition(term: Term): SQL {
  const typed = term.value.toLowerCase();
  const wanted = RARITIES.findIndex((rarity) => rarity === typed || rarity[0] === typed);
  const matching = RARITIES.filter((_, index) => matchesRarity(index, term.comparison, wanted));
  if (matching.length === 0) return sql`false`;
  if (matching.length === 1) return sql`${cardPrinting.rarity} = ${matching[0]!}`;
  return sql`${cardPrinting.rarity} IN (${inList(matching)})`;
}

function matchesRarity(index: number, comparison: Comparison, wanted: number): boolean {
  if (wanted < 0) return false;
  switch (comparison) {
    case ":":
    case "=":
      return index === wanted;
    case "!=":
      return index !== wanted;
    case "<":
      return index < wanted;
    case "<=":
      return index <= wanted;
    case ">":
      return index > wanted;
    case ">=":
      return index >= wanted;
  }
}

// A card without an EDHREC rank, a basic land among them, matches no comparison, so a
// minus sign finds it, as Scryfall's syntax guide reads a minus sign.
function edhrecRankCondition(term: Term): SQL {
  const rank = compared(cardPrinting.edhrecRank, term.comparison, numberValue(term));
  return sql`coalesce(${rank}, false)`;
}
