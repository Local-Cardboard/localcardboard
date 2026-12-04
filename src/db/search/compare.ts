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

export function numberValue(term: Term): StatValue {
  return readValue(readNumberValue(term.value), "number");
}

export function compared(left: SQLWrapper, comparison: Comparison, value: StatValue): SQL {
  const compare = operator(comparison);
  if (value.kind === "number") return sql`${left} ${compare} ${value.number}::numeric`;
  return sql`(${left} ${compare} ANY(${valuesOf(value.stat)})) IS TRUE`;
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
