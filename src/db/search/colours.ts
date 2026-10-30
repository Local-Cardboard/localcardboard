import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { readColours, readProducedMana, type ColourValue } from "@/lib/search/colours";
import type { Comparison, Term } from "@/lib/search/reader";

// The colour words, as Scryfall matches them (research note §1.1, §1.2 and §7):
// `c:` tests the card's colours, from either face, so `!"Ulvenwald Captive" c:c`
// matches its colourless back; `id:` its colour identity; `produces:` the mana it
// can make. The words module has already turned away any value these can't read.

export function colourCondition(term: Term): SQL {
  if (term.word === "produces") {
    // `:` means "at least these": produces:wu finds a land that also makes {C}.
    const comparison = term.comparison === ":" ? ">=" : term.comparison;
    return compareSets(cardPrinting.producedMana, comparison, read(readProducedMana(term.value)));
  }
  const value = read(readColours(term.value));
  const comparison =
    term.comparison === ":" && value.kind === "colours"
      ? colonWithColours(term.word, value.bits)
      : term.comparison;
  if (term.word === "id") {
    return colourValueCondition(cardPrinting.colorIdentity, comparison, value);
  }
  const test = colourValueCondition(sql.raw("face.colors"), comparison, value);
  return sql`EXISTS (SELECT 1 FROM unnest(${cardPrinting.faceColors}) AS face (colors) WHERE ${test})`;
}

// With colours, `:` means "fits a deck of these colours" for id: (Scryfall's 2018
// post), and "at least these" for c:. But "at least no colours" would be every card,
// so c:c means colourless.
function colonWithColours(word: string, bits: number): Comparison {
  if (word === "id") return "<=";
  return bits === 0 ? "=" : ">=";
}

function read<T>(result: { ok: true; value: T } | { ok: false; problem: string }): T {
  if (!result.ok) throw new Error(`search has no colour condition: ${result.problem}`);
  return result.value;
}

function colourValueCondition(
  bits: SQL | AnyColumn,
  comparison: Comparison,
  value: ColourValue,
): SQL {
  if (value.kind === "colours") return compareSets(bits, comparison, value.bits);
  const count = sql`bit_count(${bits}::integer::bit(5))`;
  // `:` with a number means exactly that many, as Scryfall gives c:2 and c=2 alike.
  if (value.kind === "count") return compareNumbers(count, comparison, value.count);
  return compareNumbers(count, multicolourAsNumber[comparison], 2);
}

// Multicolour is two colours or more, so `:` and `=` take m as at least two, as
// Scryfall does (c=m and c>=2 both found 4,691 cards, Oct 29, 2026); the other
// comparisons take it as the number 2.
const multicolourAsNumber: Record<Comparison, Comparison> = {
  ":": ">=",
  "=": ">=",
  "!=": "<",
  "<": "<",
  "<=": "<=",
  ">": ">",
  ">=": ">=",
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
  const operator = sql.raw(comparison === ":" ? "=" : comparison === "!=" ? "<>" : comparison);
  return sql`${count} ${operator} ${sql.raw(String(value))}`;
}
