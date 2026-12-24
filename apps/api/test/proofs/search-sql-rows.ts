import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { rows, type Db } from "@/db/query";
import { termCondition } from "@/db/search/engine";
import type { SearchContext } from "@/db/search/word-group";
import { type Comparison, readSearch, type Term } from "@/lib/search/reader";
import { resetScryfall, resetShops, type TestDatabase } from "../db";

// Set LCB_PROOFS=full to try every value of the larger domains too.
export const FULL = process.env.LCB_PROOFS === "full";

export const NOWHERE: SearchContext = { hiddenTags: [] };

export const COMPARISONS: Comparison[] = [":", "=", "!=", "<", "<=", ">", ">="];

export function compare(a: number, comparison: Comparison, b: number): boolean {
  if (comparison === ":" || comparison === "=") return a === b;
  if (comparison === "!=") return a !== b;
  if (comparison === "<") return a < b;
  if (comparison === "<=") return a <= b;
  return comparison === ">" ? a > b : a >= b;
}

// Why a search reads a printing, or leaves it out (isShown in src/db/shown-printings.ts).
export const STATES = ["shown", "warned", "missing"] as const;
export type State = (typeof STATES)[number];
export const stateColumns = { content_warning: "boolean", missing_since: "date" };
export const inState = (state: State) => ({
  content_warning: state === "warned",
  missing_since: state === "missing" ? "2026-01-01" : null,
});

export function termOf(text: string): Term {
  const reading = readSearch(text);
  if (!reading.ok || reading.terms.length !== 1) throw new Error(`${text} isn't one term`);
  const term = reading.terms[0]!;
  if (term.treatment.kind !== "searched") throw new Error(`${text} is ignored`);
  return term;
}

export const conditionOf = (text: string, context = NOWHERE): SQL =>
  termCondition(termOf(text), "printing", context);

const dialect = new PgDialect();
export const rendered = (query: SQL) => dialect.sqlToQuery(query);

export type Row = Record<string, unknown>;
export interface MadeUpTable {
  name: string;
  columns: Record<string, string>;
  rows: Row[];
}

// A made-up table in place of the real one: the search's own SQL reads the name in `WITH`.
export function madeUp({ name, columns, rows }: MadeUpTable): SQL {
  const shape = sql.raw(
    Object.entries(columns)
      .map(([column, type]) => `"${column}" ${type}`)
      .join(", "),
  );
  return sql`${sql.identifier(name)} AS MATERIALIZED (
    SELECT * FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb) AS made_up (${shape}))`;
}

const CONDITIONS_A_QUERY = 250;

// What each condition gives for each row of the first table, in the order of the rows.
export async function truths(
  database: TestDatabase,
  tables: [MadeUpTable, ...MadeUpTable[]],
  conditions: SQL[],
): Promise<(boolean | null)[][]> {
  const [{ name, columns, rows: given }, ...others] = tables;
  const numbered = {
    name,
    columns: { ...columns, place: "int" },
    rows: given.map((row, place) => ({ ...row, place })),
  };
  const relations = sql.join([numbered, ...others].map(madeUp), sql`, `);
  const found: (boolean | null)[][] = given.map(() => []);
  await database.db.transaction(async (tx) => {
    // As the search does (src/db/query.ts): compiling so many conditions takes seconds.
    await tx.execute(sql`SET LOCAL jit = off`);
    for (let from = 0; from < conditions.length; from += CONDITIONS_A_QUERY) {
      const tests = conditions
        .slice(from, from + CONDITIONS_A_QUERY)
        .map((condition) => sql`(${condition})`);
      const answers = await rows<{ found: string }>(
        tx,
        sql`WITH ${relations}
          SELECT to_json(ARRAY[${sql.join(tests, sql`, `)}]::boolean[])::text AS found
          FROM ${sql.identifier(name)} ORDER BY place`,
      );
      answers.forEach((answer, i) => found[i]!.push(...(JSON.parse(answer.found) as boolean[])));
    }
  });
  return found;
}

class Undo extends Error {}

// Works in a transaction on empty card and shop tables, then puts back all it changed.
export async function inPassing(
  database: TestDatabase,
  work: (tx: Db, inTransaction: TestDatabase) => Promise<void>,
) {
  await database.db
    .transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL jit = off`);
      const inTransaction = { ...database, rows: <T>(query: SQL) => rows<T>(tx, query) };
      await resetShops(inTransaction);
      await resetScryfall(inTransaction);
      await work(tx, inTransaction);
      throw new Undo();
    })
    .catch((error: unknown) => {
      if (!(error instanceof Undo)) throw error;
    });
}

export const insertPrintings = (lines: string[]): SQL =>
  sql`INSERT INTO card_printing (data)
    SELECT value FROM jsonb_array_elements(${`[${lines.join(",")}]`}::text::jsonb)`;

export const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

// Every list of `length` values, each from `values`.
export function sequences<T>(values: readonly T[], length: number): T[][] {
  if (length === 0) return [[]];
  return sequences(values, length - 1).flatMap((start) => values.map((value) => [...start, value]));
}

export const upTo = <T>(values: readonly T[], longest: number): T[][] =>
  range(0, longest).flatMap((length) => sequences(values, length));
