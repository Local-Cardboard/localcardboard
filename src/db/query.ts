import { sql, SQL } from "drizzle-orm";
import type { PgAsyncDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";

export type Db = PgAsyncDatabase<PgQueryResultHKT>;

// postgres.js returns rows as an array. node-postgres and PGlite return { rows }.
export async function rows<T>(db: Db, query: SQL): Promise<T[]> {
  const result = (await db.execute(query)) as unknown;
  return Array.isArray(result) ? (result as T[]) : (result as { rows: T[] }).rows;
}

// Runs `work` in a transaction whose statements each stop past `ms`, for this
// transaction only, so imports keep their own limits.
export function withTimeLimit<T>(db: Db, ms: number, work: (tx: Db) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    const limit = String(ms);
    await tx.execute(sql`SELECT set_config('statement_timeout', ${limit}, true)`);
    return work(tx);
  });
}

// Runs a query whose one row has a count `n`.
export async function count(db: Db, query: SQL | string): Promise<number> {
  const [row] = await rows<{ n: number | string }>(
    db,
    typeof query === "string" ? sql.raw(query) : query,
  );
  return Number(row?.n ?? 0);
}

// Lookups as one JSON object, each key its place: a lookup, or an object of them.
export function jsonObject(lookups: Record<string, unknown>): SQL {
  const pairs = Object.entries(lookups).flatMap(([key, lookup]) => [
    sql.raw(`'${key}'`),
    lookup instanceof SQL ? lookup : jsonObject(lookup as Record<string, unknown>),
  ]);
  const pairList = sql.join(pairs, sql`, `);
  return sql`json_build_object(${pairList})`;
}

// Wraps a data-changing statement ending in RETURNING, so only a count comes
// back, not every row.
export function countChanged(db: Db, statement: SQL | string): Promise<number> {
  const inner = typeof statement === "string" ? sql.raw(statement) : statement;
  return count(db, sql`WITH changed AS (${inner}) SELECT count(*) AS n FROM changed`);
}
