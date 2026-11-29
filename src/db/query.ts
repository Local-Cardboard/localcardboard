import { is, sql, SQL } from "drizzle-orm";
import {
  PgAsyncTransaction,
  type PgAsyncDatabase,
  type PgQueryResultHKT,
  type PgTransactionConfig,
} from "drizzle-orm/pg-core";

export type Db = PgAsyncDatabase<PgQueryResultHKT>;

// postgres.js returns rows as an array. node-postgres and PGlite return { rows }.
export async function rows<T>(db: Db, query: SQL): Promise<T[]> {
  const result = (await db.execute(query)) as unknown;
  return Array.isArray(result) ? (result as T[]) : (result as { rows: T[] }).rows;
}

// One read statement. An optional shorter limit and local setting apply to that read.
export type TimedRead = <T>(
  query: (tx: Db) => Promise<T>,
  options?: { maxMs: number; setting: { name: string; value: string } },
) => Promise<T>;

class DeadlineExceeded extends Error {}

// Whether a read stopped at its deadline, or Postgres stopped its statement past the
// timeout with "query_canceled" (57014).
export function isTimedOut(error: unknown): boolean {
  return error instanceof DeadlineExceeded || causeWithCode(error, "57014") !== undefined;
}

// The error, or one of its causes, with the Postgres error code. Drizzle wraps the
// driver's error in its own, so look through the causes.
export function causeWithCode(error: unknown, code: string): Error | undefined {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if ((cause as { code?: unknown }).code === code) return cause;
  }
  return undefined;
}

// PostgreSQL restarts statement_timeout on every statement. Charge each read to the
// same performance.now() deadline, including time spent waiting for its connection.
export function readsBefore(db: Db, deadline: number): TimedRead {
  const nested = is(db, PgAsyncTransaction);
  return async (query, options) => {
    const until = options ? Math.min(deadline, performance.now() + options.maxMs) : deadline;
    if (performance.now() >= until) throw new DeadlineExceeded();
    const run = (tx: Db) => readUntil(tx, until, query, options?.setting);
    const result = nested
      ? await db.transaction((tx) => withSettingsRestored(tx, run))
      : await pooledReadBefore(db, until, run);
    if (performance.now() >= until) throw new DeadlineExceeded();
    return result;
  };
}

// A read of readsOfOneSnapshot, which takes no setting: one would last into the reads
// after it.
type SnapshotRead = <T>(query: (tx: Db) => Promise<T>) => Promise<T>;

// The isolation levels whose transaction keeps one snapshot for all its statements.
// READ COMMITTED takes one per statement, as READ UNCOMMITTED does in PostgreSQL.
const ONE_SNAPSHOT = new Set(["repeatable read", "serializable"]);

// Timed reads, as readsBefore's, that all see one snapshot of the database. On the pool
// they share one REPEATABLE READ READ ONLY transaction. In the caller's transaction they
// share its snapshot, so one that takes a snapshot per statement is refused: a savepoint
// can't change its isolation.
export async function readsOfOneSnapshot<T>(
  db: Db,
  deadline: number,
  reads: (read: SnapshotRead) => Promise<T>,
): Promise<T> {
  if (is(db, PgAsyncTransaction)) {
    const [setting] = await rows<{ isolation: string }>(
      db,
      sql`SELECT current_setting('transaction_isolation') AS isolation`,
    );
    const isolation = setting!.isolation;
    if (!ONE_SNAPSHOT.has(isolation)) {
      throw new Error(
        `reads of one snapshot need a repeatable read or serializable transaction, not ${isolation}`,
      );
    }
    return reads(readsBefore(db, deadline));
  }
  if (performance.now() >= deadline) throw new DeadlineExceeded();
  const run = (tx: Db) =>
    reads(async (query) => {
      const value = await readUntil(tx, deadline, query);
      if (performance.now() >= deadline) throw new DeadlineExceeded();
      return value;
    });
  const snapshot = { isolationLevel: "repeatable read", accessMode: "read only" } as const;
  const result = await pooledReadBefore(db, deadline, run, snapshot);
  if (performance.now() >= deadline) throw new DeadlineExceeded();
  return result;
}

// Sets the transaction's statement timeout to the time left before `until`, or the
// caller's shorter one, with an optional setting, then reads.
async function readUntil<T>(
  tx: Db,
  until: number,
  query: (tx: Db) => Promise<T>,
  setting?: { name: string; value: string },
): Promise<T> {
  const remainingMs = Math.floor(until - performance.now());
  if (remainingMs < 1) throw new DeadlineExceeded(); // Zero disables the timeout.
  const callerLimit = sql`NULLIF(current_setting('statement_timeout'), '0')::interval`;
  const callerMs = sql`(EXTRACT(epoch FROM ${callerLimit}) * 1000)::int`;
  const limit = sql`LEAST(${remainingMs}::int, ${callerMs})::text`;
  const extra = setting ? sql`, set_config(${setting.name}, ${setting.value}, true)` : sql``;
  await tx.execute(sql`SELECT set_config('statement_timeout', ${limit}, true)${extra}`);
  return query(tx);
}

// SET LOCAL lasts through a successful savepoint. Roll our settings back on success too
// when the caller owns the transaction. Errors roll back via Drizzle.
async function withSettingsRestored<T>(tx: Db, run: (tx: Db) => Promise<T>): Promise<T> {
  await tx.execute(sql`SAVEPOINT timed_read_settings`);
  const value = await run(tx);
  await tx.execute(sql`ROLLBACK TO SAVEPOINT timed_read_settings`);
  await tx.execute(sql`RELEASE SAVEPOINT timed_read_settings`);
  return value;
}

// The pool can be busy past the deadline. This timer covers only acquisition. Once
// acquired, wait for PostgreSQL to finish or cancel the read before returning.
function pooledReadBefore<T>(
  db: Db,
  until: number,
  run: (tx: Db) => Promise<T>,
  config?: PgTransactionConfig,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new DeadlineExceeded()),
      Math.ceil(until - performance.now()),
    );
    db.transaction((tx) => {
      clearTimeout(timer);
      return run(tx);
    }, config)
      .finally(() => clearTimeout(timer))
      .then(resolve, reject);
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
