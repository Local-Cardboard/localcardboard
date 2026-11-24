import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import {
  readColours,
  readProducedMana,
  withoutMarks,
  type ColourValue,
} from "@/lib/search/colours";
import { readValue } from "@/lib/search/read";
import type { Comparison, Term } from "@/lib/search/reader";
import { operator } from "./compare";
import type { WordGroup } from "./word-group";

// The colour words, as Scryfall matches them (research note §1.1, §1.2 and §7):
// `c:` tests the card's colours, from either face, so `!"Ulvenwald Captive" c:c`
// matches its colourless back; `id:` its colour identity; `produces:` the mana it
// can make.
export const colourWords: WordGroup = {
  conditions: { c: colourCondition, id: colourCondition, produces: colourCondition },
};

function colourCondition(term: Term): SQL {
  if (term.word === "produces") return producedManaCondition(term);
  const value = readValue(readColours(withoutMarks(term.value)), "colour");
  const comparison =
    term.comparison === ":" && (value.kind === "colours" || value.kind === "colourless")
      ? colonWithColours(term.word, value.kind)
      : term.comparison;
  if (term.word === "id") {
    return colourValueCondition(cardPrinting.colorIdentity, comparison, value);
  }
  const test = colourValueCondition(sql.raw("face.colors"), comparison, value);
  return sql`EXISTS (SELECT 1 FROM unnest(${cardPrinting.faceColors}) AS face (colors) WHERE ${test})`;
}

const producedKinds = sql`bit_count(${cardPrinting.producedMana}::integer::bit(6))`;

// `:` means "at least these": produces:wu finds a land that also makes {C}. `<` and
// `<=` mean some of these and no other, so they leave out a card that makes no mana,
// as Scryfall does (produces<=wu found 219 cards, each making white or blue mana;
// Oct 30, 2026); `!=` keeps it. A number counts the kinds of mana, `:` as `=`. m is a
// number of kinds as c:'s m is a number of colours, but leaves out a card that makes no
// mana with every comparison (t:land date<2026-11-01: produces<m and produces!=m 515
// cards, the produces=1 ones, and produces<=m 1,172, all but the 52 produces=0 ones;
// Nov 23, 2026).
function producedManaCondition(term: Term): SQL {
  const wanted = readValue(readProducedMana(withoutMarks(term.value)), "produced mana");
  const makesMana = sql`${cardPrinting.producedMana} <> 0`;
  if (wanted.kind === "count") {
    return sql`${producedKinds} ${operator(term.comparison)} ${wanted.count}::numeric`;
  }
  if (wanted.kind === "multicolour") {
    const [asComparison, asCount] = multicolourAsCount[term.comparison];
    return sql`(${producedKinds} ${operator(asComparison)} ${asCount} AND ${makesMana})`;
  }
  const comparison = term.comparison === ":" ? ">=" : term.comparison;
  const test = compareSets(cardPrinting.producedMana, comparison, wanted.bits);
  if (comparison !== "<" && comparison !== "<=") return test;
  return sql`(${test} AND ${makesMana})`;
}

// With colours, `:` means "fits a deck of these colours" for id: (Scryfall's 2018
// post), and "at least these" for c:, so c:. ("at least no colours") finds every card.
// c:c means colourless.
function colonWithColours(word: string, kind: "colours" | "colourless"): Comparison {
  if (word === "id") return "<=";
  return kind === "colourless" ? "=" : ">=";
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
  const [asComparison, asCount] = multicolourAsCount[comparison];
  return compareNumbers(count, asComparison, asCount);
}

// m is multicolour, two colours or more, with every comparison, as on Scryfall: `:`,
// `=`, `>` and `>=` find the multicolour cards, `<` and `!=` the others, and `<=` every
// card (c=m and c>m both found 4,691 cards, c<m and c!=m 29,391, and c<=m all 34,025;
// Oct 30, 2026). Each as a comparison with a number of colours.
const multicolourAsCount: Record<Comparison, [Comparison, number]> = {
  ":": [">=", 2],
  "=": [">=", 2],
  ">": [">=", 2],
  ">=": [">=", 2],
  "<": ["<", 2],
  "!=": ["<", 2],
  "<=": [">=", 0],
};

// Sets of colours as bits: `>=` is "all of these and maybe more", `<=` "none but
// these".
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
