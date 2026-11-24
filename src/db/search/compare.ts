import { sql, type SQL } from "drizzle-orm";
import { readValue } from "@/lib/search/read";
import type { Comparison, Term } from "@/lib/search/reader";
import { readNumber } from "@/lib/search/stats";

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

// A number word's value as the number Postgres compares, 0 for a lone star or X, as
// Scryfall reads one (readNumber). The words module has turned away any other value.
export function numberIn(term: Term): SQL {
  const number = readValue(readNumber(term.value), "number");
  return sql`${number}::numeric`;
}

// The values as a list for SQL's IN or ARRAY: 'a', 'b', 'c'.
export function inList(values: string[]): SQL {
  return sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );
}
