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
  options?: {
    maxMs?: number;
    setting?: { name: string; value: string };
    recoverable?: boolean;
    single?: boolean;
  },
) => Promise<T>;

export class DeadlineExceeded extends Error {}

export class AbortedError extends Error {
  constructor() {
    super("The request was aborted");
  }
}

export function isAborted(error: unknown): boolean {
  return error instanceof AbortedError;
}

// Whether a read stopped at its deadline, or Postgres stopped its statement past the
// timeout with "query_canceled" (57014).
export function isTimedOut(error: unknown): boolean {
  if (error instanceof DeadlineExceeded) return true;
  return causeWithCode(error, "57014") !== undefined && !wasCancelled(error);
}

// Whether a cancel request stopped the statement, not a time limit. The driver's own
// query_timeout sends one too. Postgres gives both the same code, so only the message differs.
function wasCancelled(error: unknown): boolean {
  const stopped = causeWithCode(error, "57014");
  return (
    Boolean(stopped?.message.includes("user request")) && !causeWithCode(error, "QUERY_TIMEOUT")
  );
}

// The driver says "destroyed" when a connection it was already closing breaks, and "cancel
// unanswered" when it gives up on one that has gone silent.
const LOST = [
  ...["57P01", "ECONNRESET", "EPIPE"],
  ...["CONNECTION_CLOSED", "CONNECTION_DESTROYED", "CANCEL_UNANSWERED"],
];

export function lostConnection(error: unknown) {
  return LOST.some((code) => causeWithCode(error, code));
}

// A request repeats work that lost its connection once on each pool it uses, whether the pool
// or its endpoint repeats it. A second loss is reported, so an outage never multiplies the work.
let order = 0; // Counts attempts, losses and renewals, to tell which came first.
const firstLosses = new WeakMap<AbortSignal, WeakMap<Db, number>>();
const lostTwice = new WeakSet<Error>();

// Whether work was sent before the request's first loss on the pool, so it was lost with it. A
// caller without a signal has no request to count for, and nothing above it repeats its work.
function isFirstLoss(db: Db, sent: number, signal: AbortSignal | undefined): boolean {
  if (!signal) return true;
  const losses = firstLosses.get(signal) ?? new WeakMap<Db, number>();
  firstLosses.set(signal, losses);
  const lost = losses.get(db) ?? ++order;
  losses.set(db, lost);
  return sent < lost;
}

function noteLostTwice(error: unknown): unknown {
  if (error instanceof Error) lostTwice.add(error);
  return error;
}

// Whether an endpoint may repeat a whole read that lost its connection.
export function canReadAgain(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (lostTwice.has(cause)) return false;
  }
  return lostConnection(error);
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

// Connection-level startup parameters guaranteed on pools opened by openPool().
interface PoolReadSettings {
  readonly settings: Readonly<Record<string, string>>;
  readonly implicitDirect: boolean;
  // Replaces the pool's connections if new ones can be had. The old ones finish their queries.
  readonly renew?: () => Promise<boolean>;
  renewing?: Promise<void>;
  renewed: number;
}
const poolSettings = new WeakMap<Db, PoolReadSettings>();

export function markPoolSettings(
  db: Db,
  settings: Readonly<Record<string, string>>,
  implicitDirect = true,
  renew?: () => Promise<boolean>,
): void {
  poolSettings.set(db, { settings, implicitDirect, renew, renewed: 0 });
}

// What ended one connection, such as a Postgres restart, usually ended the pool's others too,
// and the driver hands out a dead one until it sees the socket close. Work sent before the
// last renewal needs no other, and work lost during one waits for the same one.
async function renewPool(db: Db, sent: number): Promise<void> {
  const pool = poolSettings.get(db);
  if (!pool?.renew || pool.renewed > sent) return;
  pool.renewing ??= pool
    .renew()
    .then((renewed) => void (renewed && (pool.renewed = ++order)))
    .finally(() => (pool.renewing = undefined));
  await pool.renewing;
}

function canReadDirectly(
  db: Db,
  nested: boolean,
  isolationLevel: "repeatable read" | undefined,
  setting: { name: string; value: string } | undefined,
  single: boolean | undefined,
): boolean {
  if (nested || isolationLevel) return false;
  const entry = poolSettings.get(db);
  if (!entry || (!entry.implicitDirect && !single)) return false;
  if (entry.settings.jit !== "off") return false;
  const serverTimeoutMs = Number(entry.settings.statement_timeout);
  if (!Number.isFinite(serverTimeoutMs) || serverTimeoutMs <= 0) return false;
  if (!setting) return true;
  return entry.settings[setting.name] === setting.value;
}

type SignalQuery = { signal?: (signal: AbortSignal) => unknown; cancelled?: boolean };
type SignalClient = {
  unsafe?: (...args: unknown[]) => SignalQuery;
  savepoint?: <T>(fn: (client: SignalClient) => Promise<T>) => Promise<T>;
};
type SignalSession = { client?: SignalClient };
type SignalDb = Db & {
  session?: SignalSession;
  _?: { session?: SignalSession; [key: string]: unknown };
};

function wrapClient(client: SignalClient, signal: AbortSignal): SignalClient {
  const wrapped: SignalClient = Object.assign(Object.create(client) as SignalClient, {
    unsafe(...args: unknown[]) {
      const query = client.unsafe!(...args);
      if (query && typeof query === "object" && typeof query.signal === "function") {
        // Workaround for postgres@4.1.1: pool.cancel(q) returns q.connection.cancel(q)
        // without setting q.cancelled = true, so a 57014 on an unbound prepared statement
        // on an idle connection triggers connection.js's retryable(x) silent retry.
        const markCancelled = () => {
          if (!Object.isFrozen(query)) query.cancelled = true;
        };
        if (signal.aborted) markCancelled();
        else signal.addEventListener("abort", markCancelled, { once: true });
        query.signal(signal);
      }
      return query;
    },
  });
  if (typeof client.savepoint === "function") {
    wrapped.savepoint = (fn) => client.savepoint!((nested) => fn(wrapClient(nested, signal)));
  }
  return wrapped;
}

// Attaches an AbortSignal to postgres.js queries issued through a Drizzle Db or transaction
// without mutating the shared session, so aborting cancels the running Postgres backend query.
// Non-postgres.js backends (such as PGlite or test doubles) are returned unchanged.
function withQuerySignal(db: Db, signal: AbortSignal): Db {
  const candidate = db as SignalDb;
  const session = candidate.session;
  const client = session?.client;
  if (!session || typeof client?.unsafe !== "function") return db;
  const signalSession = Object.assign(Object.create(session) as SignalSession, {
    client: wrapClient(client, signal),
  });
  return Object.assign(Object.create(db) as SignalDb, {
    session: signalSession,
    ...(candidate._ && { _: { ...candidate._, session: signalSession } }),
  }) as Db;
}

// PostgreSQL restarts statement_timeout on every statement. Charge each read to the
// same performance.now() deadline, including time spent waiting for its connection.
export function readsBefore(
  db: Db,
  deadline: number,
  isolationLevel?: "repeatable read",
  signal?: AbortSignal,
): TimedRead {
  const nested = is(db, PgAsyncTransaction);
  return async (query, options) => {
    if (signal?.aborted) throw new AbortedError();
    const maxMs = options?.maxMs;
    const until = maxMs === undefined ? deadline : Math.min(deadline, performance.now() + maxMs);
    if (performance.now() >= until) throw new DeadlineExceeded();
    if (canReadDirectly(db, nested, isolationLevel, options?.setting, options?.single)) {
      const result = await pooledReadBefore(db, until, query, { signal, direct: true });
      if (performance.now() >= until) throw new DeadlineExceeded();
      return result;
    }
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
      ? await nestedBefore(db, run, signal)
      : await pooledReadBefore(db, until, run, { isolationLevel, signal, direct: false });
    if (performance.now() >= until) throw new DeadlineExceeded();
    return result;
  };
}

// Runs work in a savepoint of the caller's transaction. An abort cancels its running statement.
async function nestedBefore<T>(
  db: Db,
  run: (tx: Db) => Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  let nestedCancel: AbortController | undefined;
  let forwardAbort: (() => void) | undefined;
  if (signal) {
    nestedCancel = new AbortController();
    forwardAbort = () => nestedCancel!.abort();
    if (signal.aborted) nestedCancel.abort();
    else signal.addEventListener("abort", forwardAbort, { once: true });
  }
  try {
    return await db
      .transaction((tx) => run(nestedCancel ? withQuerySignal(tx, nestedCancel.signal) : tx))
      .catch((error: unknown) => {
        if (signal?.aborted && (isAborted(error) || causeWithCode(error, "57014"))) {
          throw new AbortedError();
        }
        throw error;
      });
  } finally {
    if (signal && forwardAbort) signal.removeEventListener("abort", forwardAbort);
  }
}

// Share one snapshot and JIT setting across several statements. Only a read with
// its own settings or a recoverable error needs a savepoint.
export function readSnapshot<T>(
  db: Db,
  deadline: number,
  work: (read: TimedRead) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const snapshot = readsBefore(db, deadline, "repeatable read", signal);
  return snapshot((tx) => {
    let first = true;
    return work(async (query, options) => {
      if (signal?.aborted) throw new AbortedError();
      if (performance.now() >= deadline) throw new DeadlineExceeded();
      const refresh = !first;
      first = false;
      if (options?.setting || options?.maxMs !== undefined) {
        return readsBefore(tx, deadline, undefined, signal)(query, options);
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
// A caller's transaction commits its own way. An abort cancels the running statement, and the
// write rolls back.
export function writeBefore<T>(
  db: Db,
  deadline: number,
  write: (tx: Db) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) return Promise.reject(new AbortedError());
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
  return nested ? nestedBefore(db, run, signal) : pooledReadBefore(db, deadline, run, { signal });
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
type Waiter = {
  until: number;
  aborted: () => boolean;
  admit: () => void;
  expire: () => void;
  abort: () => void;
};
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
    if (waiter.aborted()) {
      waiter.abort();
    } else if (performance.now() >= waiter.until) {
      waiter.expire();
    } else {
      gate.free--;
      waiter.admit();
    }
  }
}

interface PooledOptions {
  isolationLevel?: "repeatable read";
  signal?: AbortSignal;
  direct?: boolean;
}

function pooledReadBefore<T>(
  db: Db,
  until: number,
  run: (tx: Db) => Promise<T>,
  { isolationLevel, signal, direct = false }: PooledOptions = {},
): Promise<T> {
  if (signal?.aborted) return Promise.reject(new AbortedError());
  const gate = gateFor(db);
  return new Promise((resolve, reject) => {
    let settled = false;
    let admitted = false;
    let cancelReason: "none" | "abort" | "timeout" = "none";
    let timer: NodeJS.Timeout | undefined;
    let cancelTimer: NodeJS.Timeout | undefined;
    const cancelController = new AbortController();

    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(cancelTimer);
      signal?.removeEventListener("abort", onAbort);
    };
    const finishResolve = (value: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const finishReject = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const releaseGate = () => {
      if (!gate) return;
      gate.free++;
      admitNext(gate);
    };
    const onAbort = () => {
      if (!admitted) {
        gate?.waiting.delete(waiter);
        finishReject(new AbortedError());
        return;
      }
      // Cancel the running Postgres query and wait for it to settle so callers never
      // release their request-line or pool place while the query is still active.
      if (cancelReason === "none" && performance.now() < until) cancelReason = "abort";
      cancelController.abort();
    };
    const expireAt = (time: number) => {
      clearTimeout(timer);
      timer = setTimeout(waiter.expire, Math.max(0, Math.ceil(time - performance.now())));
    };

    const waiter: Waiter = {
      until,
      aborted: () => Boolean(signal?.aborted),
      abort: () => {
        gate?.waiting.delete(waiter);
        finishReject(new AbortedError());
      },
      expire() {
        gate?.waiting.delete(waiter);
        if (admitted) {
          if (cancelReason === "none") cancelReason = "timeout";
          cancelController.abort();
        }
        finishReject(new DeadlineExceeded());
      },
      admit() {
        if (settled || signal?.aborted) {
          releaseGate();
          finishReject(new AbortedError());
          return;
        }
        admitted = true;
        let attempt: () => Promise<T>;
        // Whether a transaction got past its BEGIN, so its work may have reached Postgres. A
        // direct read never does.
        let begun = false;
        if (direct) {
          const remaining = Math.ceil(until - performance.now());
          if (remaining <= 0) {
            releaseGate();
            finishReject(new DeadlineExceeded());
            return;
          }
          expireAt(until + ANSWER_GRACE_MS);
          cancelTimer = setTimeout(() => {
            if (cancelReason === "none") cancelReason = "timeout";
            cancelController.abort();
          }, remaining);
          const signaled = withQuerySignal(db, cancelController.signal);
          attempt = async () => run(signaled);
        } else {
          attempt = () =>
            db.transaction((tx) => {
              begun = true;
              // The caller waits no longer than this. The read keeps its place on the connection
              // until Postgres answers or the driver's query_timeout closes it.
              expireAt(until + ANSWER_GRACE_MS);
              return run(withQuerySignal(tx, cancelController.signal));
            }, isolationLevel && { isolationLevel });
        }
        // A cancel names a connection, not a statement. One sent as its own read ended can arrive
        // late and stop this work instead. Postgres rolled that back, so send it again. Each
        // repeat uses up a cancel, so this ends.
        const uncancelled = async (): Promise<T> => {
          try {
            return await attempt();
          } catch (error) {
            const ours = cancelController.signal.aborted || performance.now() >= until;
            if (ours || !wasCancelled(error)) throw error;
            return uncancelled();
          }
        };
        // Postgres can end a session while its connection is idle, and the next query then dies
        // with it. Repeat what is safe to repeat, in the same place and time limit: a direct
        // read, or a transaction lost at its BEGIN, before any of its work was sent. Later than
        // that a write may have been stored, so it is never repeated here.
        const sent = ++order;
        const stopped = new Promise<void>((resolve) => {
          cancelController.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        uncancelled()
          .catch(async (error: unknown) => {
            if (!lostConnection(error)) throw error;
            const renewed = renewPool(db, sent);
            if (!isFirstLoss(db, sent, signal)) throw noteLostTwice(error);
            // Whoever repeats the work needs a new connection, but only while there is time.
            if (!cancelController.signal.aborted) await Promise.race([renewed, stopped]);
            if (begun || cancelController.signal.aborted || performance.now() >= until) {
              throw error;
            }
            return uncancelled().catch((again: unknown) => {
              throw lostConnection(again) ? noteLostTwice(again) : again;
            });
          })
          .finally(() => {
            clearTimeout(cancelTimer);
            releaseGate();
          })
          .then(
            (value) => finishResolve(value),
            (error: unknown) => {
              if (
                cancelReason === "abort" &&
                performance.now() < until &&
                (isAborted(error) || causeWithCode(error, "57014"))
              ) {
                finishReject(new AbortedError());
              } else if (wasCancelled(error) || (direct && causeWithCode(error, "57014"))) {
                finishReject(new DeadlineExceeded());
              } else finishReject(error);
            },
          );
      },
    };

    signal?.addEventListener("abort", onAbort, { once: true });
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
