import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { readManaCost, type ManaCost } from "@/lib/search/mana";
import { readValue } from "@/lib/search/read";
import type { Comparison, Term } from "@/lib/search/reader";
import type { WordGroup } from "./word-group";

// The mana cost word, as Scryfall matches it (research note §1.2 and §7): `m:` tests
// each face's mana cost, so a negated mana word rejects a card when any face matches.
// The words module has already turned away any value these can't read.
export const manaWords: WordGroup = {
  conditions: { m: manaCondition },
};

function manaCondition(term: Term): SQL {
  const wanted = readValue(readManaCost(term.value), "mana");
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
  const genericWanted = wholeNumber(wanted.generic);
  const symbolTests = Object.entries(wanted.symbols).map(([symbol, count]) => {
    const found = symbolCount(cost, symbol);
    return sql`${found} >= ${wholeNumber(count)}`;
  });
  const tests = [sql`${cost} <> ''`, sql`${generic(cost)} >= ${genericWanted}`, ...symbolTests];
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
  const genericWanted = wholeNumber(wanted.generic);
  const symbolTests = symbols.map((symbol) => {
    const found = symbolCount(cost, symbol);
    return sql`${found} <= ${wholeNumber(wanted.symbols[symbol]!)}`;
  });
  const tests = [sql`${others} = ''`, sql`${generic(cost)} <= ${genericWanted}`, ...symbolTests];
  return sql`(${sql.join(tests, sql` AND `)})`;
}

// The generic mana in a cost: its numbered symbols added up, else 0. Only Colorless
// Ultimatum, a playtest card ({2}{C}{C}{C}{2}), has two, and Scryfall reads it as
// {4}{C}{C}{C} (Oct 30, 2026).
function generic(cost: SQL): SQL {
  return sql`(SELECT COALESCE(sum(numbered[1]::numeric), 0)
    FROM regexp_matches(${cost}, '\\{(\\d+)\\}', 'g') AS numbered)`;
}

// How many times a symbol appears in a cost.
function symbolCount(cost: SQL, symbol: string): SQL {
  const symbolLength = wholeNumber(symbol.length);
  return sql`((length(${cost}) - length(replace(${cost}, ${symbol}, ''))) / ${symbolLength})`;
}

// A whole number of our own making, written into the query as it is.
function wholeNumber(value: number): SQL {
  return sql.raw(String(value));
}
