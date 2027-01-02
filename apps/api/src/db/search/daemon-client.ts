import { setTimeout as delay } from "node:timers/promises";
import { is } from "drizzle-orm";
import { PgAsyncTransaction } from "drizzle-orm/pg-core";
import { publicationDb } from "@/db/client";
import {
  AbortedError,
  DeadlineExceeded,
  isAborted,
  isTimedOut,
  readsBefore,
  type Db,
} from "@/db/query";
import { searchPublication } from "@/db/schema";
import { getSearchDaemon } from "@/lib/env";
import { errorMessage } from "@/lib/error-message";
import { DaemonConnection, isSupportedMessages, within, type Reply } from "./daemon-connection";
import type { Meta } from "./daemon-ops";
import type { Suggestion } from "@/lib/search/suggest-types";
import type { Ranker } from "./suggest";

const ANSWER_GRACE_MS = 1_000;
// A player is waiting on each suggestion, so give up soon after its time limit. A running
// daemon reports its own timeout a few milliseconds past the limit, and that reply must get in.
const SUGGEST_GRACE_MS = 50;

const MOST_ATTEMPTS = 3;

const TABLES_TIME_LIMIT_MS = 5_000;

const WARN_EVERY_MS = 60_000;
const HEAD_START_MS = 50;
const PUBLICATION_WAIT_MS = 1_250;
const PUBLICATION_RECHECK_MS = 40;
const TRY_READER_AGAIN_MS = 1_000;
const CHECK_READER_AFTER_MS = 100;
const READER_CHECK_MS = 50;
const stillWaiting = new Error("first reader still answering");
const silent = new Error("the search daemon stopped answering");

export interface Tables {
  meta: Meta;
  closedIndex: Map<string, number>;
  keywords: Set<string>;
  cardTypes: Set<string>;
  printingSetCodes: Set<string>;
  extraSetCodes: Set<string>;
  dateFormat: Intl.DateTimeFormat;
}

export type Send = (body: Record<string, unknown>) => Promise<Reply>;

class StaleGeneration extends Error {
  constructor() {
    super("the search daemon is not serving the published generation");
  }
}

export class DaemonUnavailable extends Error {}

/** The daemon used up its half of the player's time. The other half is for Postgres. */
export class DaemonOutOfTime extends Error {
  constructor() {
    super("the search daemon ran out of time");
  }
}

const pendingStock = new WeakMap<Db, { generation: string; until: number }>();

type PublicationRow = typeof searchPublication.$inferSelect;
type PublicationQuery = (tx: Db) => Promise<PublicationRow[]>;

// One shared read and the callers still waiting for it. When the last of them leaves, the
// read is cancelled in Postgres.
interface PublicationBatch {
  waiting: number;
  cancel: AbortController;
}

interface PublicationWaiter {
  deadline: number;
  query: PublicationQuery;
  resolve: (rows: PublicationRow[]) => void;
  reject: (error: unknown) => void;
  timer: NodeJS.Timeout | undefined;
  settled: boolean;
  signal: AbortSignal | undefined;
  onAbort: (() => void) | undefined;
  batch: PublicationBatch | undefined;
}

interface PublicationBatcher {
  inFlight: number;
  waiting: Set<PublicationWaiter>;
}

const publicationBatches = new WeakMap<Db, PublicationBatcher>();
const MAX_TIMEOUT_MS = 2_147_483_647;

// Allow up to two concurrent publication reads on pools with >=2 connections so a single
// silent connection never stalls other lookups behind it, while larger bursts coalesce into
// one strictly linearizable next-batch SELECT whose query begins after every waiter arrived.
function publicationConcurrency(db: Db): number {
  const max = (db as { $client?: { options?: { max?: number } } }).$client?.options?.max;
  return max && max > 1 ? 2 : 1;
}

function settlePublicationWaiter(waiter: PublicationWaiter, settle: () => void): void {
  if (waiter.settled) return;
  waiter.settled = true;
  clearTimeout(waiter.timer);
  waiter.timer = undefined;
  if (waiter.onAbort) waiter.signal?.removeEventListener("abort", waiter.onAbort);
  settle();
}

// A caller that aborts or runs out of time stops waiting at once. The others keep the read.
function leavePublicationBatch(
  batcher: PublicationBatcher,
  waiter: PublicationWaiter,
  error: Error,
): void {
  if (waiter.settled) return;
  batcher.waiting.delete(waiter);
  settlePublicationWaiter(waiter, () => waiter.reject(error));
  const { batch } = waiter;
  if (batch && --batch.waiting === 0) batch.cancel.abort();
}

function drainPublicationBatch(db: Db, batcher: PublicationBatcher): void {
  const limit = publicationConcurrency(db);
  while (batcher.inFlight < limit && batcher.waiting.size > 0) {
    const now = performance.now();
    const live: PublicationWaiter[] = [];
    let maxDeadline = -Infinity;
    for (const waiter of batcher.waiting) {
      batcher.waiting.delete(waiter);
      if (waiter.settled) continue;
      if (now >= waiter.deadline) {
        settlePublicationWaiter(waiter, () => waiter.reject(new DeadlineExceeded()));
      } else {
        live.push(waiter);
        if (waiter.deadline > maxDeadline) maxDeadline = waiter.deadline;
      }
    }
    if (live.length === 0) return;

    batcher.inFlight++;
    void runPublicationBatch(db, batcher, live, maxDeadline);
  }
}

async function runPublicationBatch(
  db: Db,
  batcher: PublicationBatcher,
  live: PublicationWaiter[],
  maxDeadline: number,
): Promise<void> {
  const batch: PublicationBatch = { waiting: live.length, cancel: new AbortController() };
  for (const waiter of live) waiter.batch = batch;
  try {
    const read = readsBefore(db, maxDeadline, undefined, batch.cancel.signal);
    const result = await read(live[0]!.query);
    const finishedAt = performance.now();
    for (const waiter of live) {
      if (waiter.settled) continue;
      if (finishedAt >= waiter.deadline) {
        settlePublicationWaiter(waiter, () => waiter.reject(new DeadlineExceeded()));
      } else {
        settlePublicationWaiter(waiter, () => waiter.resolve(result));
      }
    }
  } catch (error) {
    for (const waiter of live) {
      if (waiter.settled) continue;
      settlePublicationWaiter(waiter, () => waiter.reject(error));
    }
  } finally {
    batcher.inFlight--;
    drainPublicationBatch(db, batcher);
  }
}

function publicationReader(db: Db, deadline: number, signal?: AbortSignal) {
  if (is(db, PgAsyncTransaction)) return readsBefore(db, deadline, undefined, signal);
  return async (query: PublicationQuery): Promise<PublicationRow[]> => {
    if (signal?.aborted) throw new AbortedError();
    const leftMs = deadline - performance.now();
    if (leftMs <= 0) throw new DeadlineExceeded();

    let batcher = publicationBatches.get(db);
    if (!batcher) {
      batcher = { inFlight: 0, waiting: new Set() };
      publicationBatches.set(db, batcher);
    }
    if (batcher.inFlight < publicationConcurrency(db)) {
      batcher.inFlight++;
      try {
        // No other caller shares this read, so its caller's abort cancels it.
        return await readsBefore(db, deadline, undefined, signal)(query);
      } finally {
        batcher.inFlight--;
        drainPublicationBatch(db, batcher);
      }
    }

    return new Promise<PublicationRow[]>((resolve, reject) => {
      const waiter: PublicationWaiter = {
        deadline,
        query,
        resolve,
        reject,
        timer: undefined,
        settled: false,
        signal,
        onAbort: undefined,
        batch: undefined,
      };
      if (Number.isFinite(leftMs)) {
        waiter.timer = setTimeout(
          () => leavePublicationBatch(batcher, waiter, new DeadlineExceeded()),
          Math.min(Math.ceil(leftMs), MAX_TIMEOUT_MS),
        );
      }
      if (signal) {
        waiter.onAbort = () => leavePublicationBatch(batcher, waiter, new AbortedError());
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      batcher.waiting.add(waiter);
    });
  };
}

// Check Postgres on each new lookup, even after a successful health check.
// An importer can commit without a socket or stop before sending a notification.
export async function publishedGeneration(
  db: Db,
  deadline: number,
  waitForStock = false,
  signal?: AbortSignal,
) {
  const read = publicationReader(db, deadline, signal);
  for (;;) {
    const [row] = await read((tx) => tx.select().from(searchPublication));
    if (!row?.generation) return undefined;
    if (row.revision === row.publishedRevision) return row.generation;
    if (!waitForStock || row.fullRevision > row.publishedRevision) return undefined;

    const now = performance.now();
    if (deadline - now < 2 * PUBLICATION_WAIT_MS) return undefined;
    const pending = pendingStock.get(db);
    if (pending?.generation !== row.generation) {
      pendingStock.set(db, { generation: row.generation, until: now + PUBLICATION_WAIT_MS });
    } else if (now >= pending.until) {
      return undefined;
    }
    if (signal) {
      await delay(PUBLICATION_RECHECK_MS, undefined, { signal }).catch((error: unknown) => {
        if (signal.aborted) throw new AbortedError();
        throw error;
      });
    } else {
      await delay(PUBLICATION_RECHECK_MS);
    }
  }
}

export class SearchDaemon {
  private readonly connection: DaemonConnection;
  private tables: Promise<Tables> | undefined;

  constructor(address: string) {
    this.connection = new DaemonConnection(address, () => (this.tables = undefined));
  }

  async withTables<T>(
    deadline: number,
    work: (tables: Tables, send: Send) => Promise<T>,
    reserveFallback: boolean,
    expected: string,
  ) {
    for (let attempt = 1; ; attempt++) {
      const remainingMs = deadline - performance.now();
      if (remainingMs <= 0) throw new DeadlineExceeded();
      const reading = (this.tables ??= this.startReadTables());
      const waitMs = reserveFallback ? remainingMs / 2 : remainingMs + ANSWER_GRACE_MS;
      const tables = await within(
        reading,
        waitMs,
        () => new Error(`the search daemon didn't send its tables in ${Math.round(waitMs)} ms`),
      );
      const generation = tables.meta.generation;
      try {
        if (generation !== expected) throw new StaleGeneration();
        return await work(tables, (body) => this.send(body, deadline, reserveFallback, generation));
      } catch (error) {
        if (!(error instanceof StaleGeneration)) throw error;
        if (this.tables === reading) this.tables = undefined;
        if (attempt === MOST_ATTEMPTS) throw error;
      }
    }
  }

  close(): void {
    this.connection.close();
  }

  async generation(waitMs: number) {
    const reply = await this.connection.call({ op: "stats" }, waitMs);
    if (
      !reply.ok ||
      typeof reply.generation !== "string" ||
      !/^[0-9a-f]{64}$/.test(reply.generation)
    ) {
      throw new Error("the search daemon did not report a generation");
    }
    return reply.generation;
  }

  ranker(deadline: number, reserveFallback: boolean, generation: string): Ranker {
    return async (query, every) => {
      const reply = await this.send(
        { op: "suggest", ...query, every },
        deadline,
        reserveFallback,
        generation,
        SUGGEST_GRACE_MS,
      );
      const { syntax, names, confident, readKeys } = reply;
      if (
        typeof syntax !== "boolean" ||
        !Array.isArray(names) ||
        typeof confident !== "boolean" ||
        !Array.isArray(readKeys)
      ) {
        throw new Error("the search daemon sent a suggest reply this code can't read");
      }
      return {
        syntax,
        names: names as Suggestion[],
        confident,
        readKeys: readKeys as string[],
      };
    };
  }

  private startReadTables(): Promise<Tables> {
    const reading = this.readTables(performance.now() + TABLES_TIME_LIMIT_MS);
    reading.catch(() => {
      if (this.tables === reading) this.tables = undefined;
    });
    return reading;
  }

  private async readTables(deadline: number): Promise<Tables> {
    const reply = await this.send({ op: "meta" }, deadline, false).catch((error: unknown) => {
      if (!(error instanceof DeadlineExceeded)) throw error;
      // A slow tables read is the daemon failing, not the search timing out, so callers fall back.
      throw new Error(`the search daemon didn't send its tables in ${TABLES_TIME_LIMIT_MS} ms`);
    });
    const { generation } = reply;
    const meta = reply.meta as Meta | undefined;
    if (
      typeof generation !== "string" ||
      !/^[0-9a-f]{64}$/.test(generation) ||
      meta?.generation !== generation
    ) {
      throw new Error("the search daemon sent tables with a bad generation");
    }
    const { arrived, slug } = (meta.shops as Partial<Meta["shops"]> | undefined) ?? {};
    if (
      !Array.isArray(arrived) ||
      arrived.length !== slug?.length ||
      arrived.some((flag) => typeof flag !== "boolean")
    ) {
      throw new Error("the search daemon sent shops without stock arrival flags");
    }
    return {
      meta,
      closedIndex: new Map(meta.closedKeys.map((key, k) => [key, k])),
      keywords: new Set(meta.keywords),
      cardTypes: new Set(meta.cardTypes),
      printingSetCodes: new Set(meta.printingSetCodes),
      extraSetCodes: new Set(meta.extraSetCodes),
      dateFormat: dateFormatIn(meta.timeZone),
    };
  }

  // While every worker is busy, a request waits unanswered, but `stats` still gets an answer.
  // Such a daemon used all of the player's time. One that stays silent is unavailable.
  private async orOutOfTime(answer: Promise<Reply>, timeLimitMs: number, waitMs: number) {
    const until = performance.now() + waitMs;
    try {
      return await within(answer, timeLimitMs, () => stillWaiting);
    } catch (error) {
      if (error !== stillWaiting) throw error;
    }
    const leftMs = until - performance.now();
    if (leftMs <= 0) return answer;
    const running = this.generation(leftMs).catch(() => undefined);
    try {
      return await answer;
    } catch (error) {
      throw (await running) ? new DeadlineExceeded() : error;
    }
  }

  private async send(
    body: Record<string, unknown>,
    deadline: number,
    reserveFallback: boolean,
    generation?: string,
    graceMs = ANSWER_GRACE_MS,
  ) {
    const timeLimitMs = deadline - performance.now();
    if (timeLimitMs <= 0) throw new DeadlineExceeded();
    const waitMs = reserveFallback ? timeLimitMs / 2 : timeLimitMs + graceMs;
    const daemonLimitMs = reserveFallback
      ? waitMs - Math.min(ANSWER_GRACE_MS, waitMs / 5)
      : timeLimitMs;
    const request = {
      ...body,
      timeLimitMs: daemonLimitMs,
      ...(generation !== undefined && { gen: generation }),
    };
    const answer = this.connection.call(request, waitMs);
    const reply = await (reserveFallback ? answer : this.orOutOfTime(answer, timeLimitMs, waitMs));
    if (reply.ok) {
      // A release restarts the website before the daemon. Accept supported wire versions
      // (MIN_MESSAGES..=MESSAGES) seamlessly and reject older/newer incompatible ones.
      if (!isSupportedMessages(reply.messages)) {
        throw new Error("the search daemon comes from another release");
      }
      return reply;
    }
    if (performance.now() >= deadline) throw new DeadlineExceeded();
    if (reply.error === "stale generation") throw new StaleGeneration();
    if (reply.timedOut) throw reserveFallback ? new DaemonOutOfTime() : new DeadlineExceeded();
    throw new Error(`the search daemon refused ${String(body.op)}: ${reply.error}`);
  }
}

function dateFormatIn(timeZone: string): Intl.DateTimeFormat {
  const day = { year: "numeric", month: "2-digit", day: "2-digit" } as const;
  try {
    return new Intl.DateTimeFormat("en-CA", { ...day, timeZone });
  } catch {
    return new Intl.DateTimeFormat("en-CA", day);
  }
}

const daemons = new Map<string, SearchDaemon>();
let warnedAt = -Infinity;

// True at most once a minute, so a rush of players during an outage can't flood the log.
export function daemonWarningDue(): boolean {
  if (performance.now() - warnedAt < WARN_EVERY_MS) return false;
  warnedAt = performance.now();
  return true;
}

export async function throughDaemon<T extends object, Hit extends object = never>(
  db: Db,
  deadline: number,
  ask: (
    daemon: SearchDaemon,
    reserveFallback: boolean,
    generation: string,
    until: number,
  ) => Promise<T>,
  pairedBudgetMs?: number,
  signal?: AbortSignal,
  onGeneration?: (generation: string) => Hit | undefined,
): Promise<T | Hit | undefined> {
  if (signal?.aborted) throw new AbortedError();
  const settings = getSearchDaemon();
  if (!settings || is(db, PgAsyncTransaction)) return undefined;
  let readingPublication = true;
  let until = deadline;
  try {
    const generation = await publishedGeneration(
      publicationDb(db),
      deadline,
      !!settings.standby,
      signal,
    );
    readingPublication = false;
    if (signal?.aborted) throw new AbortedError();
    if (!generation) throw new Error("search publication is pending or unverified");
    if (pairedBudgetMs !== undefined && settings.standby && settings.fallback === "postgres") {
      until = Math.min(deadline, performance.now() + pairedBudgetMs);
    }
    const attempt = (reader: SearchDaemon) =>
      ask(reader, settings.fallback === "postgres", generation, until);
    const cached = onGeneration?.(generation);
    if (cached !== undefined) {
      if (performance.now() >= deadline) throw new DeadlineExceeded();
      return cached;
    }
    const primary = daemonAt(settings.socket);
    const read =
      settings.fallback === "off"
        ? attempt
        : (reader: SearchDaemon) => whileResponsive(reader, attempt, until);
    if (!settings.standby) return await read(primary);
    return await readPair(primary, daemonAt(settings.standby), read, until);
  } catch (error) {
    if (isAborted(error)) throw error;
    if (isTimedOut(error) && (until === deadline || performance.now() >= deadline)) throw error;
    const reason = readingPublication
      ? "couldn't read the search publication"
      : isTimedOut(error)
        ? "the search daemon ran out of time"
        : errorMessage(error);
    if (settings.fallback === "off") throw new DaemonUnavailable(reason, { cause: error });
    if (daemonWarningDue()) {
      console.warn(`${reason}. Trying Postgres instead (said once a minute)`);
    }
    return undefined;
  }
}

const preferStandbyUntil = new WeakMap<SearchDaemon, number>();
const silentUntil = new WeakMap<SearchDaemon, number>();

async function whileResponsive<T extends object>(
  reader: SearchDaemon,
  attempt: (reader: SearchDaemon) => Promise<T>,
  deadline: number,
) {
  const now = performance.now();
  if (now >= deadline) throw new DeadlineExceeded();
  const checkAfter = silentUntil.get(reader);
  if (checkAfter !== undefined) {
    if (now < checkAfter) throw silent;
    silentUntil.set(reader, now + TRY_READER_AGAIN_MS);
    await reader.generation(Math.min(READER_CHECK_MS, (deadline - now) / 4));
    silentUntil.delete(reader);
  }
  const answer = attempt(reader);
  if (deadline - performance.now() <= 2 * (CHECK_READER_AFTER_MS + READER_CHECK_MS)) return answer;
  try {
    return await within(answer, CHECK_READER_AFTER_MS, () => stillWaiting);
  } catch (error) {
    if (error !== stillWaiting) throw error;
  }

  // A stale reader can answer stats. Only the lookup checks the requested generation.
  const heartbeat = reader.generation(READER_CHECK_MS).catch(() => undefined);
  if ((await Promise.race([answer, heartbeat])) === undefined) {
    silentUntil.set(reader, performance.now() + TRY_READER_AGAIN_MS);
    throw silent;
  }
  return answer;
}

async function readPair<T>(
  primary: SearchDaemon,
  standby: SearchDaemon,
  attempt: (reader: SearchDaemon) => Promise<T>,
  deadline: number,
) {
  const now = performance.now();
  const retryAt = preferStandbyUntil.get(primary);
  // While it is marked quiet, trying the primary would fail unasked and put off the next try.
  const quietUntil = silentUntil.get(primary) ?? now;
  const preferStandby = retryAt !== undefined && now < Math.max(retryAt, quietUntil);
  if (retryAt !== undefined && !preferStandby) {
    preferStandbyUntil.set(primary, now + TRY_READER_AGAIN_MS);
  }
  const first = preferStandby ? standby : primary;
  const second = preferStandby ? primary : standby;
  const read = async (reader: SearchDaemon) => ({ reader, answer: await attempt(reader) });
  const { reader, answer } = await firstAnswer(read(first), () => read(second), deadline);
  if (reader === primary && retryAt !== undefined) preferStandbyUntil.delete(primary);
  if (reader === standby && !preferStandby) {
    preferStandbyUntil.set(primary, performance.now() + TRY_READER_AGAIN_MS);
  }
  return answer;
}

async function firstAnswer<T>(first: Promise<T>, start: () => Promise<T>, deadline: number) {
  const wait = Math.min(HEAD_START_MS, (deadline - performance.now()) / 4);
  if (wait <= 0) return first;
  try {
    return await within(first, wait, () => stillWaiting);
  } catch (error) {
    if (isTimedOut(error)) throw error;
    if (performance.now() >= deadline) return first;
  }

  try {
    return await Promise.any([first, start()]);
  } catch (error) {
    if (!(error instanceof AggregateError)) throw error;
    throw (
      error.errors.find(isTimedOut) ??
      error.errors.find((cause) => cause instanceof StaleGeneration) ??
      error.errors[1]
    );
  }
}

export function daemonAt(socket: string): SearchDaemon {
  let daemon = daemons.get(socket);
  if (!daemon) daemons.set(socket, (daemon = new SearchDaemon(socket)));
  return daemon;
}

// @internal
export function closeSearchDaemons(): void {
  for (const daemon of daemons.values()) daemon.close();
  daemons.clear();
  warnedAt = -Infinity;
}
