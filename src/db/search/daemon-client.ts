import { setTimeout as delay } from "node:timers/promises";
import { eq, is } from "drizzle-orm";
import { PgAsyncTransaction } from "drizzle-orm/pg-core";
import { DeadlineExceeded, isTimedOut, readsBefore, type Db } from "@/db/query";
import { searchPublication } from "@/db/schema";
import { getSearchDaemon } from "@/lib/env";
import { errorMessage } from "@/lib/error-message";
import { DaemonConnection, within, type Reply } from "./daemon-connection";
import type { Meta } from "./daemon-ops";
import type { Suggestion } from "@/lib/search/suggest-types";
import type { Ranker } from "./suggest";

const ANSWER_GRACE_MS = 1_000;

const MOST_ATTEMPTS = 3;

const TABLES_TIME_LIMIT_MS = 5_000;

const WARN_EVERY_MS = 60_000;
const HEAD_START_MS = 50;
const PUBLICATION_WAIT_MS = 1_250;
const PUBLICATION_RECHECK_MS = 40;
const TRY_PRIMARY_AGAIN_MS = 1_000;
const stillWaiting = new Error("first reader still answering");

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

export async function publishedGeneration(db: Db, deadline: number) {
  const { revision, publishedRevision, generation } = searchPublication;
  const read = readsBefore(db, deadline);
  const [current] = await read((tx) =>
    tx.select({ generation }).from(searchPublication).where(eq(revision, publishedRevision)),
  );
  return current?.generation;
}

const pendingUntil = new WeakMap<Db, number>();

async function latestGeneration(db: Db, deadline: number, paired: boolean) {
  let generation = await publishedGeneration(db, deadline);
  if (!paired) return generation;
  if (generation === undefined && deadline - performance.now() >= 2 * PUBLICATION_WAIT_MS) {
    const until = pendingUntil.get(db) ?? performance.now() + PUBLICATION_WAIT_MS;
    pendingUntil.set(db, until);
    while (generation === undefined && performance.now() < until) {
      await delay(PUBLICATION_RECHECK_MS);
      generation = await publishedGeneration(db, deadline);
    }
  }
  if (generation !== undefined) pendingUntil.delete(db);
  return generation;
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
      );
      const { syntax, names, confident, readKeys } = reply;
      // A daemon older than this code sends rows to rank instead. Postgres answers then.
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

  private async send(
    body: Record<string, unknown>,
    deadline: number,
    reserveFallback: boolean,
    generation?: string,
  ) {
    const timeLimitMs = deadline - performance.now();
    if (timeLimitMs <= 0) throw new DeadlineExceeded();
    const waitMs = reserveFallback ? timeLimitMs / 2 : timeLimitMs + ANSWER_GRACE_MS;
    const daemonLimitMs = reserveFallback
      ? waitMs - Math.min(ANSWER_GRACE_MS, waitMs / 5)
      : timeLimitMs;
    const request = {
      ...body,
      timeLimitMs: daemonLimitMs,
      ...(generation !== undefined && { gen: generation }),
    };
    const reply = await this.connection.call(request, waitMs);
    if (reply.ok) return reply;
    if (performance.now() >= deadline) throw new DeadlineExceeded();
    if (reply.error === "stale generation") throw new StaleGeneration();
    if (reply.timedOut) throw new DeadlineExceeded();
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

export async function throughDaemon<T extends object>(
  db: Db,
  deadline: number,
  ask: (daemon: SearchDaemon, reserveFallback: boolean, generation: string) => Promise<T>,
): Promise<T | undefined> {
  const settings = getSearchDaemon();
  if (!settings || is(db, PgAsyncTransaction)) return undefined;
  let readingPublication = true;
  try {
    const generation = await latestGeneration(db, deadline, !!settings.standby);
    readingPublication = false;
    if (!generation) throw new Error("search publication is pending or unverified");
    const attempt = (reader: SearchDaemon) =>
      ask(reader, settings.fallback === "postgres", generation);
    const primary = daemonAt(settings.socket);
    if (!settings.standby) return await attempt(primary);
    return await readPair(primary, daemonAt(settings.standby), attempt, deadline);
  } catch (error) {
    if (isTimedOut(error)) throw error;
    const reason = readingPublication
      ? "couldn't read the search publication"
      : errorMessage(error);
    if (settings.fallback === "off") throw new DaemonUnavailable(reason);
    if (performance.now() - warnedAt >= WARN_EVERY_MS) {
      warnedAt = performance.now();
      console.warn(`${reason}. Trying Postgres instead (said once a minute)`);
    }
    return undefined;
  }
}

const preferStandbyUntil = new WeakMap<SearchDaemon, number>();

async function readPair<T>(
  primary: SearchDaemon,
  standby: SearchDaemon,
  attempt: (reader: SearchDaemon) => Promise<T>,
  deadline: number,
) {
  const now = performance.now();
  const retryAt = preferStandbyUntil.get(primary);
  const preferStandby = retryAt !== undefined && now < retryAt;
  if (retryAt !== undefined && !preferStandby) {
    preferStandbyUntil.set(primary, now + TRY_PRIMARY_AGAIN_MS);
  }
  const first = preferStandby ? standby : primary;
  const second = preferStandby ? primary : standby;
  const read = async (reader: SearchDaemon) => ({ reader, answer: await attempt(reader) });
  const { reader, answer } = await firstAnswer(read(first), () => read(second), deadline);
  if (reader === primary && retryAt !== undefined) preferStandbyUntil.delete(primary);
  if (reader === standby && !preferStandby) {
    preferStandbyUntil.set(primary, performance.now() + TRY_PRIMARY_AGAIN_MS);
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

function daemonAt(socket: string): SearchDaemon {
  let daemon = daemons.get(socket);
  if (!daemon) daemons.set(socket, (daemon = new SearchDaemon(socket)));
  return daemon;
}

export function daemonGeneration(socket: string, waitMs: number) {
  return daemonAt(socket).generation(waitMs);
}

// @internal
export function closeSearchDaemons(): void {
  for (const daemon of daemons.values()) daemon.close();
  daemons.clear();
  warnedAt = -Infinity;
}
