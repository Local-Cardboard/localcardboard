import { sql, type SQL } from "drizzle-orm";
import type { PgAsyncDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";

export type Db = PgAsyncDatabase<PgQueryResultHKT>;

// postgres.js returns rows as an array; PGlite (used by local tests) wraps them.
export async function rows<T>(db: Db, query: SQL): Promise<T[]> {
  const result = (await db.execute(query)) as unknown;
  return Array.isArray(result) ? (result as T[]) : (result as { rows: T[] }).rows;
}

// Runs a query whose one row has a count `n`.
export async function count(db: Db, query: SQL | string): Promise<number> {
  const [row] = await rows<{ n: number | string }>(
    db,
    typeof query === "string" ? sql.raw(query) : query,
  );
  return Number(row?.n ?? 0);
}

// Wraps a data-changing statement ending in RETURNING, so only a count comes
// back, not every row.
export function countChanged(db: Db, statement: SQL | string): Promise<number> {
  const inner = typeof statement === "string" ? sql.raw(statement) : statement;
  return count(db, sql`WITH changed AS (${inner}) SELECT count(*) AS n FROM changed`);
}
