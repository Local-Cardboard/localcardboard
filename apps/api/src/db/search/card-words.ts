import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import { cardPrinting, hasNonCanonicalManaCost, hasRestrictedLegality, maxStat } from "@/db/schema";
import { MOST_FACES } from "@/lib/scryfall/shapes";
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
  compareInteger,
  frontTotal,
  inList,
  INT4_RANGE,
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
  // face_colors holds at most two entries (schema.ts); unrolling keeps Parallel Seq Scan.
  const first = colourValueCondition(sql`(${cardPrinting.faceColors})[1]`, comparison, value);
  const second = colourValueCondition(sql`(${cardPrinting.faceColors})[2]`, comparison, value);
  return sql`(COALESCE(${first}, false) OR COALESCE(${second}, false))`;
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

function canonicalExactManaCost(wanted: ManaCost): string | undefined {
  const entries = Object.entries(wanted.symbols);
  if (entries.length > 1) return undefined;
  if (entries.length === 0) return `{${wanted.generic}}`;
  const [symbol, count] = entries[0]!;
  const prefix = wanted.generic > 0n ? `{${wanted.generic}}` : "";
  return prefix + symbol.repeat(count);
}

// `m:` tests each face's mana cost. "Greater" means the same symbols and more, "less" a
// subset, and `:` at least these symbols. face_mana_cost holds at most MOST_FACES entries.
function manaCondition(term: Term): SQL {
  const wanted = readValue(readManaCost(term.value), "mana");
  const each = Array.from({ length: MOST_FACES }, (_, i) => {
    const index = sql.raw(String(i));
    const cost = sql`(${cardPrinting.faceManaCost}->>${index})`;
    const test = compareCosts(cost, term.comparison, wanted);
    return i === 0
      ? sql`COALESCE(${test}, false)`
      : sql`(${cost} IS NOT NULL AND COALESCE(${test}, false))`;
  });
  const faceMatches = sql`(${sql.join(each, sql` OR `)})`;
  if (term.comparison === "=") {
    const canonical = canonicalExactManaCost(wanted);
    if (canonical !== undefined) {
      const exact = JSON.stringify([canonical]);
      return sql`(${cardPrinting.faceManaCost} @> ${exact}::text::jsonb
        OR (${hasNonCanonicalManaCost(cardPrinting)} AND ${faceMatches}))`;
    }
  }
  return faceMatches;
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
// none of them, not even {0}. Generic mana is always >= 0, so skip its SubPlan when 0.
function hasAll(cost: SQL, wanted: ManaCost): SQL {
  const symbolTests = Object.entries(wanted.symbols).map(([symbol, count]) => {
    const found = symbolCount(cost, symbol);
    return sql`${found} >= ${wholeNumber(count)}`;
  });
  const genericTest =
    wanted.generic > 0n
      ? [sql`${cost} ~ '\\{\\d+\\}'`, sql`${generic(cost)} >= ${String(wanted.generic)}::numeric`]
      : [];
  const tests = [sql`${cost} <> ''`, ...symbolTests, ...genericTest];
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
  const genericTest =
    wanted.generic === 0n
      ? sql`NOT (${cost} ~ '\\{0*[1-9]\\d*\\}')`
      : sql`${generic(cost)} <= ${String(wanted.generic)}::numeric`;
  const symbolTests = symbols.map((symbol) => {
    const found = symbolCount(cost, symbol);
    return sql`${found} <= ${wholeNumber(wanted.symbols[symbol]!)}`;
  });
  const tests = [sql`${others} = ''`, genericTest, ...symbolTests];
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
  const each = Array.from({ length: MOST_FACES }, (_, i) => {
    const index = sql.raw(String(i));
    const cost = sql`(${cardPrinting.permanentManaCost}->>${index})`;
    const test = sql`regexp_count(${cost}, ${symbol}) ${comparison} ${wanted}`;
    return i === 0
      ? sql`COALESCE(${test}, false)`
      : sql`(${cost} IS NOT NULL AND COALESCE(${test}, false))`;
  });
  return sql`(${sql.join(each, sql` OR `)})`;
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

const MAX_STAT_COLUMN: Partial<Record<Side, typeof cardPrinting.facePower>> = {
  pow: cardPrinting.facePower,
  tou: cardPrinting.faceToughness,
  loy: cardPrinting.faceLoyalty,
};

const STAT_SLOTS: Record<Exclude<Side, "pt">, number> = {
  mv: 2,
  pow: 3,
  tou: 3,
  loy: 3,
};

function sideCondition(side: Side, value: StatValue, comparison: Comparison): SQL {
  if (value.kind === "number") {
    const stats = MAX_STAT_COLUMN[side];
    if (stats && (comparison === ">" || comparison === ">=")) {
      const highest = maxStat(stats);
      return sql`(${highest} IS NOT NULL AND ${highest} ${operator(comparison)} ${value.number}::numeric)`;
    }
    return compared(sql`${value.number}::numeric`, NUMBER_ON_LEFT[comparison], {
      kind: "stat",
      stat: side,
    });
  }
  if (side === "pt") return compared(frontTotal, comparison, value);
  const values = valuesOf(side);
  const each = Array.from({ length: STAT_SLOTS[side] }, (_, i) => {
    const index = sql.raw(String(i + 1));
    return compared(sql`(${values})[${index}]`, comparison, value);
  });
  return sql`(${sql.join(each, sql` OR `)})`;
}

function manaValueCondition(term: Term): SQL {
  const value = readValue(readManaValue(term.value, term.comparison), "mana value");
  if (value.kind === "number" || value.kind === "stat") {
    return sideCondition("mv", value, term.comparison);
  }
  const negated = term.comparison === "!=";
  const first = parityTest(sql`(${cardPrinting.faceManaValue})[1]`, negated, value.kind);
  const second = parityTest(sql`(${cardPrinting.faceManaValue})[2]`, negated, value.kind);
  return sql`(COALESCE(${first}, false) OR COALESCE(${second}, false))`;
}

// mv:even, mv=odd and mv!=even. A half is neither even nor odd, so mv!=even finds it.
function parityTest(mv: SQL, negated: boolean, parity: "even" | "odd"): SQL {
  const remainder = sql.raw(parity === "even" ? "0" : "1");
  const equals = operator(negated ? "!=" : "=");
  return sql`mod(${mv}, 2) ${equals} ${remainder}`;
}

// Restricted cards count as legal in f:, and format aliases apply (f:edh is f:commander).
// Positive banned: and restricted: probe card_printing_restricted_legalities_idx.
function legalityCondition(term: Term, legalities: string[]): SQL {
  const format = canonicalValue(term.word, term.value) ?? term.value;
  if (!term.negated && (legalities === BANNED || legalities === RESTRICTED)) {
    const status = legalities[0]!;
    return sql`(${hasRestrictedLegality(cardPrinting)} AND ${cardPrinting.legalities} @> jsonb_build_object(${format}::text, ${status}::text))`;
  }
  return legalityIn(format, legalities);
}

function rarityCondition(term: Term): SQL {
  const typed = term.value.toLowerCase();
  const wanted = RARITIES.findIndex((rarity) => rarity === typed || rarity[0] === typed);
  const matched = RARITIES.filter((_, place) => {
    switch (term.comparison) {
      case ":":
      case "=":
        return place === wanted;
      case "!=":
        return place !== wanted;
      case "<":
        return place < wanted;
      case "<=":
        return place <= wanted;
      case ">":
        return place > wanted;
      case ">=":
        return place >= wanted;
    }
  });
  if (matched.length === 0) return sql`false`;
  if (matched.length === 1) return sql`${cardPrinting.rarity} = ${matched[0]!}`;
  return sql`${cardPrinting.rarity} IN (${inList(matched)})`;
}

// A card without an EDHREC rank, a basic land among them, matches no comparison, so a
// minus sign finds it, as Scryfall's syntax guide reads a minus sign.
function edhrecRankCondition(term: Term): SQL {
  const value = numberValue(term);
  if (value.kind === "number") {
    return compareInteger(cardPrinting.edhrecRank, term.comparison, value.number, INT4_RANGE, true);
  }
  const rank = compared(cardPrinting.edhrecRank, term.comparison, value);
  return sql`coalesce(${rank}, false)`;
}
