import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { readManaCost, type ManaCost } from "@/lib/search/mana";
import type { Comparison, Term } from "@/lib/search/reader";

// The mana cost word, as Scryfall matches it (research note §1.2 and §7): `m:` tests
// each face's mana cost, so a negated mana word rejects a card when any face matches.
// The words module has already turned away any value these can't read.

export function manaCondition(term: Term): SQL {
  const wanted = read(readManaCost(term.value));
  const test = compareCosts(sql.raw("face.cost"), term.comparison, wanted);
  return sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${cardPrinting.faceManaCost})
    AS face (cost) WHERE ${test})`;
}

// "Greater" means the same symbols and more, and "less" a subset (research note §1.2);
// `:` means at least these symbols.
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
  const tests = [
    sql`${cost} <> ''`,
    sql`${generic(cost)} >= ${number(wanted.generic)}`,
    ...Object.entries(wanted.symbols).map(
      ([symbol, count]) => sql`${times(cost, symbol)} >= ${number(count)}`,
    ),
  ];
  return sql`(${sql.join(tests, sql` AND `)})`;
}

// No symbol but those asked for, none more often, and no more generic mana. Every
// value asked for holds at least {0}, so a face with no cost always passes.
function hasNoOthers(cost: SQL, wanted: ManaCost): SQL {
  const symbols = Object.keys(wanted.symbols);
  const others = symbols.reduce(
    (rest, symbol) => sql`replace(${rest}, ${symbol}, '')`,
    sql`regexp_replace(${cost}, '\\{\\d+\\}', '', 'g')`,
  );
  const tests = [
    sql`${others} = ''`,
    sql`${generic(cost)} <= ${number(wanted.generic)}`,
    ...symbols.map((symbol) => sql`${times(cost, symbol)} <= ${number(wanted.symbols[symbol]!)}`),
  ];
  return sql`(${sql.join(tests, sql` AND `)})`;
}

// The generic mana in a cost: the number in its first numbered symbol, else 0. Only
// Colorless Ultimatum, a playtest card ({2}{C}{C}{C}{2}), has two.
function generic(cost: SQL): SQL {
  return sql`COALESCE(substring(${cost} from '\\{(\\d+)\\}')::numeric, 0)`;
}

// How many times a symbol appears in a cost.
function times(cost: SQL, symbol: string): SQL {
  return sql`((length(${cost}) - length(replace(${cost}, ${symbol}, ''))) / ${number(symbol.length)})`;
}

// A whole number of our own making, written into the query.
function number(value: number): SQL {
  return sql.raw(String(value));
}

function read<T>(result: { ok: true; value: T } | { ok: false; problem: string }): T {
  if (!result.ok) throw new Error(`search has no mana condition: ${result.problem}`);
  return result.value;
}
