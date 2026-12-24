import { is, sql, SQL } from "drizzle-orm";
import {
  PgAsyncTransaction,
  type PgAsyncDatabase,
  type PgQueryResultHKT,
} from "drizzle-orm/pg-core";

export type Db = PgAsyncDatabase<PgQueryResultHKT>;

// postgres.js returns rows as an array. node-postgres and PGlite return { rows }.
export async function rows<T>(db: Db, query: SQL): Promise<T[]> {
  const result = (await db.execute(query)) as unknown;
  return Array.isArray(result) ? (result as T[]) : (result as { rows: T[] }).rows;
}

export type TimedRead = <T>(
  query: (tx: Db) => Promise<T>,
  options?: { maxMs?: number; setting?: { name: string; value: string }; recoverable?: boolean },
) => Promise<T>;

export class DeadlineExceeded extends Error {}

// Whether a read stopped at its deadline, or Postgres stopped its statement past the
// timeout with "query_canceled" (57014).
export function isTimedOut(error: unknown): boolean {
  return error instanceof DeadlineExceeded || causeWithCode(error, "57014") !== undefined;
}

export function lostConnection(error: unknown) {
  return ["57P01", "CONNECTION_CLOSED", "ECONNRESET", "EPIPE"].some((code) =>
    causeWithCode(error, code),
  );
}

// The error, or one of its causes, with the Postgres error code. Drizzle wraps the
// driver's error in its own, so look through the causes.
export function causeWithCode(error: unknown, code: string): Error | undefined {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if ((cause as { code?: unknown }).code === code) return cause;
  }
  return undefined;
}

// The driver's or Postgres's code for an error, safe to log. Drizzle's own message quotes the
// statement's values.
export function errorCode(error: unknown): string | undefined {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const { code } = cause as { code?: unknown };
    if (typeof code === "string") return code;
  }
  return undefined;
}

// PostgreSQL restarts statement_timeout on every statement. Charge each read to the
// same performance.now() deadline, including time spent waiting for its connection.
export function readsBefore(
  db: Db,
  deadline: number,
  isolationLevel?: "repeatable read",
): TimedRead {
  const nested = is(db, PgAsyncTransaction);
  return async (query, options) => {
    const maxMs = options?.maxMs;
    const until = maxMs === undefined ? deadline : Math.min(deadline, performance.now() + maxMs);
    if (performance.now() >= until) throw new DeadlineExceeded();
    const run = async (tx: Db) => {
      // SET LOCAL lasts through a successful savepoint. Roll our settings back on
      // success too when the caller owns the transaction. Errors roll back via Drizzle.
      if (nested) await tx.execute(sql`SAVEPOINT timed_read_settings`);
      const timeout = timeoutBefore(until);
      const setting = options?.setting;
      const extra = setting ? sql`, set_config(${setting.name}, ${setting.value}, true)` : sql``;
      // A read takes milliseconds, and compiling its statement with LLVM can take seconds.
      await tx.execute(sql`SELECT ${timeout}, set_config('jit', 'off', true)${extra}`);
      const value = await query(tx);
      if (nested) {
        await tx.execute(sql`ROLLBACK TO SAVEPOINT timed_read_settings`);
        await tx.execute(sql`RELEASE SAVEPOINT timed_read_settings`);
      }
      return value;
    };
    const result = nested
      ? await db.transaction(run)
      : await pooledReadBefore(db, until, run, isolationLevel);
    if (performance.now() >= until) throw new DeadlineExceeded();
    return result;
  };
}

// Share one snapshot and JIT setting across several statements. Only a read with
// its own settings or a recoverable error needs a savepoint.
export function readSnapshot<T>(
  db: Db,
  deadline: number,
  work: (read: TimedRead) => Promise<T>,
): Promise<T> {
  const snapshot = readsBefore(db, deadline, "repeatable read");
  return snapshot((tx) => {
    let first = true;
    return work(async (query, options) => {
      if (performance.now() >= deadline) throw new DeadlineExceeded();
      const refresh = !first;
      first = false;
      if (options?.setting || options?.maxMs !== undefined) {
        return readsBefore(tx, deadline)(query, options);
      }
      if (refresh) await tx.execute(sql`SELECT ${timeoutBefore(deadline)}`);
      const result = options?.recoverable ? await tx.transaction(query) : await query(tx);
      if (performance.now() >= deadline) throw new DeadlineExceeded();
      return result;
    });
  });
}

// A write charged to the same deadline. Rolling its timeout back in the caller's
// transaction would roll back the write too, so it sets the caller's timeout back instead.
// A write of its own doesn't wait for the disk, which can stall for seconds. If Postgres or
// the machine crashes, about the last 0.6 s of these writes can be lost, or everything since a
// stall began. So this suits only writes worth less than the player's wait, as a click is.
// A caller's transaction commits its own way.
export function writeBefore<T>(
  db: Db,
  deadline: number,
  write: (tx: Db) => Promise<T>,
): Promise<T> {
  const nested = is(db, PgAsyncTransaction);
  const run = async (tx: Db) => {
    const [caller] = nested
      ? await rows<{ timeout: string }>(
          tx,
          sql`SELECT current_setting('statement_timeout') AS timeout`,
        )
      : [];
    const commit = nested ? sql`` : sql`, set_config('synchronous_commit', 'off', true)`;
    await tx.execute(sql`SELECT ${timeoutBefore(deadline)}${commit}`);
    const written = await write(tx);
    if (caller)
      await tx.execute(sql`SELECT set_config('statement_timeout', ${caller.timeout}, true)`);
    return written;
  };
  return nested ? db.transaction(run) : pooledReadBefore(db, deadline, run);
}

// The time left before the deadline as a statement_timeout, never looser than the caller's.
function timeoutBefore(until: number): SQL {
  const remainingMs = Math.floor(until - performance.now());
  if (remainingMs < 1) throw new DeadlineExceeded(); // Zero disables the timeout.
  const callerLimit = sql`NULLIF(current_setting('statement_timeout'), '0')::interval`;
  const callerMs = sql`(EXTRACT(epoch FROM ${callerLimit}) * 1000)::int`;
  return sql`set_config('statement_timeout', LEAST(${remainingMs}::int, ${callerMs})::text, true)`;
}

// A read waiting for one of the pool's connections. The set keeps arrival order.
type Waiter = { until: number; admit: () => void; expire: () => void };
type Gate = { free: number; waiting: Set<Waiter> };

const gates = new WeakMap<Db, Gate>();

// Postgres stops a late statement itself, and a click's commit can answer just after the
// deadline. Past this, Postgres has stopped answering.
const ANSWER_GRACE_MS = 250;

// A postgres.js pool admits at most its size in reads. The rest wait here, not in the
// driver, so a read whose deadline passes while it waits never sends BEGIN.
function gateFor(db: Db): Gate | undefined {
  const max = (db as { $client?: { options?: { max?: number } } }).$client?.options?.max;
  if (!max || max < 1) return undefined;
  let gate = gates.get(db);
  if (!gate) gates.set(db, (gate = { free: max, waiting: new Set() }));
  return gate;
}

function admitNext(gate: Gate): void {
  for (const waiter of gate.waiting) {
    if (gate.free < 1) return;
    gate.waiting.delete(waiter);
    if (performance.now() >= waiter.until) {
      waiter.expire();
    } else {
      gate.free--;
      waiter.admit();
    }
  }
}

function pooledReadBefore<T>(
  db: Db,
  until: number,
  run: (tx: Db) => Promise<T>,
  isolationLevel?: "repeatable read",
): Promise<T> {
  const gate = gateFor(db);
  return new Promise((resolve, reject) => {
    const waiter: Waiter = {
      until,
      expire() {
        gate?.waiting.delete(waiter);
        clearTimeout(timer);
        reject(new DeadlineExceeded());
      },
      admit() {
        db.transaction((tx) => {
          // The caller waits no longer than this. The read keeps its place on the connection
          // until Postgres answers or the driver's query_timeout closes it.
          expireAt(until + ANSWER_GRACE_MS);
          return run(tx);
        }, isolationLevel && { isolationLevel })
          .finally(() => {
            clearTimeout(timer);
            if (!gate) return;
            gate.free++;
            admitNext(gate);
          })
          .then(resolve, reject);
      },
    };
    let timer: NodeJS.Timeout | undefined;
    const expireAt = (time: number) => {
      clearTimeout(timer);
      timer = setTimeout(waiter.expire, Math.ceil(time - performance.now()));
    };
    expireAt(until);
    if (!gate) return waiter.admit();
    gate.waiting.add(waiter);
    admitNext(gate);
  });
}

export async function count(db: Db, query: SQL | string): Promise<number> {
  const [row] = await rows<{ n: number | string }>(
    db,
    typeof query === "string" ? sql.raw(query) : query,
  );
  return Number(row?.n ?? 0);
}

export function jsonObject(lookups: Record<string, unknown>): SQL {
  const pairs = Object.entries(lookups).flatMap(([key, lookup]) => [
    sql.raw(`'${key}'`),
    lookup instanceof SQL ? lookup : jsonObject(lookup as Record<string, unknown>),
  ]);
  const pairList = sql.join(pairs, sql`, `);
  return sql`json_build_object(${pairList})`;
}

export function countChanged(db: Db, statement: SQL | string): Promise<number> {
  const inner = typeof statement === "string" ? sql.raw(statement) : statement;
  return count(db, sql`WITH changed AS (${inner}) SELECT count(*) AS n FROM changed`);
}
