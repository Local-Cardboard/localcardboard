import { is } from "drizzle-orm";
import { PgAsyncTransaction } from "drizzle-orm/pg-core";
import { marksAsRead, nameLettersAsRead, nameWordAsMatched } from "@/db/fold";
import { DeadlineExceeded, isTimedOut, type Db } from "@/db/query";
import { getSearchDaemon } from "@/lib/env";
import { errorMessage } from "@/lib/error-message";
import { DaemonConnection, within, type Reply } from "./daemon-connection";
import { foldName, nameAsSpaced, type Meta } from "./daemon-ops";
import type { NameRows } from "./suggest";

const ANSWER_GRACE_MS = 1_000;

const MOST_ATTEMPTS = 3;

const TABLES_TIME_LIMIT_MS = 5_000;

const WARN_EVERY_MS = 60_000;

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

class StaleGeneration extends Error {}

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
        return await work(tables, (body) => this.send(body, deadline, reserveFallback, generation));
      } catch (error) {
        if (!(error instanceof StaleGeneration)) throw error;
        if (this.tables === reading) this.tables = undefined;
        if (attempt === MOST_ATTEMPTS) {
          throw new Error(`the search daemon moved to a new snapshot ${attempt} times in a row`);
        }
      }
    }
  }

  close(): void {
    this.connection.close();
  }

  nameRows(deadline: number, reserveFallback: boolean): NameRows {
    return async (text, joinedByOr, statement) => {
      const typed = nameLettersAsRead(text);
      const typedFolded = foldName(typed);
      const typedSpaced = nameAsSpaced(typed);
      const readWords = typed
        .split(/\s+/)
        .map((word) => foldName(word))
        .filter((word) => word !== "");
      const markedWords = text
        .split(/\s+/)
        .map((word) => nameWordAsMatched(marksAsRead(word)))
        .filter((word) => /[^a-z0-9]/.test(word));
      const op = { op: "suggest", typedFolded, typedSpaced, readWords, markedWords, joinedByOr };
      const body = { ...op, every: statement === "every" };
      const reply = await this.send(body, deadline, reserveFallback);
      const shared = {
        best_whole_key: reply.bestWholeKey as string,
        typo_keys: reply.typoKeys as string[],
        letters: typedFolded.length,
        typed_spaced: typedSpaced,
      };
      return (reply.rows as DaemonNameRow[]).map((row) => ({
        card_key: row.cardKey,
        name: row.name,
        face: row.face,
        tier: row.tier,
        score: row.score,
        whole: row.whole,
        spaced: row.spaced,
        prior: row.prior,
        shared: row.shared,
        fits: row.fits,
        best_whole: row.bestWhole,
        similar_first_key: row.similarFirstKey,
        similar_next_score: row.similarNextScore,
        similar_next_whole: row.similarNextWhole,
        ...shared,
      }));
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

type DaemonNameRow = {
  cardKey: string;
  name: string;
  face: string;
  tier: number;
  score: number | null;
  prior: number | null;
  shared: boolean;
  whole: number;
  spaced: string;
  fits: number;
  bestWhole: number;
  similarFirstKey: string | null;
  similarNextScore: number;
  similarNextWhole: number;
};

const daemons = new Map<string, SearchDaemon>();
let warnedAt = -Infinity;

export async function throughDaemon<T extends object>(
  db: Db,
  ask: (daemon: SearchDaemon, reserveFallback: boolean) => Promise<T>,
): Promise<T | undefined> {
  const settings = getSearchDaemon();
  if (!settings || is(db, PgAsyncTransaction)) return undefined;
  let daemon = daemons.get(settings.socket);
  if (!daemon) daemons.set(settings.socket, (daemon = new SearchDaemon(settings.socket)));
  try {
    return await ask(daemon, settings.fallback === "postgres");
  } catch (error) {
    if (isTimedOut(error) || settings.fallback === "off") throw error;
    if (performance.now() - warnedAt >= WARN_EVERY_MS) {
      warnedAt = performance.now();
      console.warn(`${errorMessage(error)}; Postgres answers instead (said once a minute)`);
    }
    return undefined;
  }
}

// @internal
export function closeSearchDaemons(): void {
  for (const daemon of daemons.values()) daemon.close();
  daemons.clear();
  warnedAt = -Infinity;
}
