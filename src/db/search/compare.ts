import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { readValue } from "@/lib/search/read";
import type { Comparison, Term } from "@/lib/search/reader";
import { readNumberValue, type Side, type StatValue } from "@/lib/search/stats";
import { frontTotal } from "./front-stats";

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

// A number word's value, as the words module has checked it: a number, or a stat or the
// mana value (readNumberValue).
export function numberValue(term: Term): StatValue {
  return readValue(readNumberValue(term.value), "number");
}

// `left` against a number word's value: against a stat, met when it meets any face's
// value of it, read through cardPrinting (usd>tou: the printing's price against each
// face's toughness), and never null.
export function compared(left: SQLWrapper, comparison: Comparison, value: StatValue): SQL {
  const compare = operator(comparison);
  if (value.kind === "number") return sql`${left} ${compare} ${value.number}::numeric`;
  return sql`(${left} ${compare} ANY(${valuesOf(value.stat)})) IS TRUE`;
}

// A side's values on a card: power, toughness or loyalty for the card and each face;
// pt, one value, the front face's total (front-stats.ts); the mana value, the card's
// own, or each side's for a reversible card. Null where there is none.
export function valuesOf(side: Side): SQL {
  if (side === "pow") return sql`${cardPrinting.facePower}`;
  if (side === "tou") return sql`${cardPrinting.faceToughness}`;
  if (side === "loy") return sql`${cardPrinting.faceLoyalty}`;
  if (side === "mv") return sql`${cardPrinting.faceManaValue}`;
  return sql`ARRAY[${frontTotal}]`;
}

// The values as a list for SQL's IN or ARRAY: 'a', 'b', 'c'.
export function inList(values: string[]): SQL {
  return sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );
}
