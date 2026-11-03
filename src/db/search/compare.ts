import { sql, type SQL } from "drizzle-orm";
import type { Comparison } from "@/lib/search/reader";

// Each comparison as a number comparison in SQL; `:` alone is "equals".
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

// The values as a list for SQL's IN or ARRAY: 'a', 'b', 'c'.
export function inList(values: string[]): SQL {
  return sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );
}
