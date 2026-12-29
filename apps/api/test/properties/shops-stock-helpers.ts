import { type SQL, sql } from "drizzle-orm";
import { type Db, rows } from "@/db/query";

// Runs `work` in a transaction and takes everything it wrote back out, so each run of a
// property starts from the same rows without emptying a table.
export async function rolledBack<T>(db: Db, work: (tx: Db) => Promise<T>): Promise<T> {
  const undo = new Error("takes the run's rows back out");
  let result: T | undefined;
  await db
    .transaction(async (tx) => {
      result = await work(tx);
      throw undo;
    })
    .catch((error: unknown) => {
      if (error !== undo) throw error;
    });
  return result!;
}

// A database that runs `after` once each statement of its transactions has answered.
export function pausing(db: Db, after: (statement: number) => Promise<void>): Db {
  const wrap = (real: Db, inside: boolean): Db =>
    new Proxy(real, {
      get(on, key, receiver) {
        if (key === "transaction")
          return (work: (tx: Db) => Promise<unknown>) =>
            on.transaction((tx) => work(wrap(tx, true)));
        if (key === "execute" && inside)
          return async (query: SQL) => {
            const answer: unknown = await on.execute(query);
            await after(++count);
            return answer;
          };
        return Reflect.get(on, key, receiver) as unknown;
      },
    });
  let count = 0;
  return wrap(db, false);
}

// Every row a stock write can touch, as one text.
export async function storedStock(db: Db): Promise<string> {
  const table = (name: string) =>
    sql`(SELECT coalesce(json_agg(line ORDER BY line::text), '[]') FROM ${sql.identifier(name)} line)`;
  const [found] = await rows<{ stock: string }>(
    db,
    sql`SELECT json_build_array(${table("stock_line")}, ${table("stock_arrival")},
      ${table("dropped_stock_line")})::text AS stock`,
  );
  return found!.stock;
}

// Postgres stores no U+0000, and half of a surrogate pair has no UTF-8 form.
export const storable = (text: string) =>
  !text.includes("\0") && Buffer.from(text).toString() === text;
export const quotedIfUnstorable = (text: string) => (storable(text) ? text : JSON.stringify(text));

export interface PlanNode {
  "Node Type": string;
  "Parent Relationship"?: string;
  "Subplan Name"?: string;
  "Relation Name"?: string;
  "CTE Name"?: string;
  "Index Name"?: string;
  "Function Name"?: string;
  Filter?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Rows Removed by Join Filter"?: number;
  "Rows Removed by Index Recheck"?: number;
  Plans?: PlanNode[];
}

// Runs the statement and gives each step of its plan with what it did.
export async function stepsOf(db: Db, statement: SQL): Promise<PlanNode[]> {
  const [found] = await rows<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
    db,
    sql`EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) ${statement}`,
  );
  const flat = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(flat)];
  return flat(found!["QUERY PLAN"][0]!.Plan);
}

// The rows a step looked at, kept or not, over all its loops.
export const rowsRead = (step: PlanNode) =>
  step["Actual Loops"] *
  (step["Actual Rows"] +
    (step["Rows Removed by Filter"] ?? 0) +
    (step["Rows Removed by Join Filter"] ?? 0) +
    (step["Rows Removed by Index Recheck"] ?? 0));
