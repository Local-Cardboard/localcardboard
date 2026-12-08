import { is } from "drizzle-orm";
import { PgAsyncTransaction } from "drizzle-orm/pg-core";
import { marksAsRead, nameLettersAsRead, nameWordAsMatched } from "@/db/fold";
import { DeadlineExceeded, isTimedOut, type Db } from "@/db/query";
import { getSearchDaemon } from "@/lib/env";
import { errorMessage } from "@/lib/error-message";
import { DaemonConnection, type Reply } from "./daemon-connection";
import { foldName, nameAsSpaced, type Meta } from "./daemon-ops";
import type { NameRows } from "./suggest";

// The search daemon (decision 159) answers searches and suggestions from its snapshot of
// Postgres, when LCB_SEARCH_SOCKET names its socket. Postgres answers otherwise, and
// inside a caller's transaction, whose own writes only Postgres sees.

// How long past its time limit a request may take to come back: the daemon stops a
// search at the limit, so a later reply means a daemon in trouble.
const ANSWER_GRACE_MS = 1_000;

// How many times a request is sent again after the daemon moved to a newer snapshot.
const MOST_ATTEMPTS = 3;

// How long reading the daemon's tables (one shared meta op) may take, independent of any
// single caller's deadline so a caller with a tight budget can't fail another's read.
const TABLES_TIME_LIMIT_MS = 5_000;

const WARN_EVERY_MS = 60_000;

// The snapshot's tables a search is turned into ops with (daemon-search.ts).
export interface Tables {
  meta: Meta;
  closedIndex: Map<string, number>;
  keywords: Set<string>;
  cardTypes: Set<string>;
  printingSetCodes: Set<string>;
  extraSetCodes: Set<string>;
  dateFormat: Intl.DateTimeFormat;
}

// Sends one op against the tables it was compiled with.
export type Send = (body: Record<string, unknown>) => Promise<Reply>;

// A reply saying the daemon maps a newer snapshot than the tables a request was made with.
class StaleGeneration extends Error {}

export class SearchDaemon {
  private readonly connection: DaemonConnection;
  private tables: Promise<Tables> | undefined;

  constructor(address: string) {
    // A daemon started again may map another snapshot: read its tables again.
    this.connection = new DaemonConnection(address, () => (this.tables = undefined));
  }

  // Runs work with the daemon's tables, and again with its new ones when the daemon
  // moved to a newer snapshot meanwhile, at most MOST_ATTEMPTS times in all.
  async withTables<T>(deadline: number, work: (tables: Tables, send: Send) => Promise<T>) {
    for (let attempt = 1; ; attempt++) {
      if (deadline <= performance.now()) throw new DeadlineExceeded();
      const reading = (this.tables ??= this.startReadTables());
      const tables = await awaitBefore(reading, deadline);
      const generation = tables.meta.generation;
      try {
        return await work(tables, (body) => this.send(body, deadline, generation));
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

  // suggest.ts's rankingQueries: the typed text's half here, card_name's in the daemon.
  nameRows(deadline: number): NameRows {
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
      const reply = await this.send({ ...op, every: statement === "every" }, deadline);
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
    // Clear only this read on failure, so a newer read after onClose() stays put, and
    // absorb a rejection nobody is still awaiting after timing out first.
    reading.catch(() => {
      if (this.tables === reading) this.tables = undefined;
    });
    return reading;
  }

  private async readTables(deadline: number): Promise<Tables> {
    const reply = await this.send({ op: "meta" }, deadline);
    const meta = { ...(reply.meta as Meta), generation: String(reply.generation) };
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

  // Sends one op with what is left of the deadline as its time limit. With a generation,
  // the daemon refuses it once it maps a newer snapshot.
  private async send(body: Record<string, unknown>, deadline: number, generation?: string) {
    const timeLimitMs = deadline - performance.now();
    if (timeLimitMs <= 0) throw new DeadlineExceeded();
    const request = { ...body, timeLimitMs, ...(generation !== undefined && { gen: generation }) };
    const reply = await this.connection.call(request, timeLimitMs + ANSWER_GRACE_MS);
    // Connecting and waiting count too, as for Postgres (query.ts).
    if (performance.now() >= deadline) throw new DeadlineExceeded();
    if (reply.ok) return reply;
    if (reply.error === "stale generation") throw new StaleGeneration();
    if (reply.timedOut) throw new DeadlineExceeded();
    throw new Error(`the search daemon refused ${String(body.op)}: ${reply.error}`);
  }
}

// Waits for a shared read up to this caller's deadline without cancelling the read for
// other callers.
function awaitBefore<T>(promise: Promise<T>, deadline: number): Promise<T> {
  const remainingMs = deadline - performance.now();
  if (remainingMs <= 0) return Promise.reject(new DeadlineExceeded());
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new DeadlineExceeded()), remainingMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

// Days as YYYY-MM-DD in the snapshot's time zone, Postgres's own (lcb-search build reads
// it), or this machine's should Intl not know it.
function dateFormatIn(timeZone: string): Intl.DateTimeFormat {
  const day = { year: "numeric", month: "2-digit", day: "2-digit" } as const;
  try {
    return new Intl.DateTimeFormat("en-CA", { ...day, timeZone });
  } catch {
    return new Intl.DateTimeFormat("en-CA", day);
  }
}

// suggest.ts's NameRow as the daemon sends it.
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

// The daemon's answer, or undefined when Postgres answers instead: with no
// LCB_SEARCH_SOCKET, inside a caller's transaction, or when the daemon fails (it can't be
// reached, it went away, it is busy) and LCB_SEARCH_FALLBACK isn't off. A time limit the
// daemon ran past is an answer, as Postgres would take longer.
export async function throughDaemon<T extends object>(
  db: Db,
  ask: (daemon: SearchDaemon) => Promise<T>,
): Promise<T | undefined> {
  const settings = getSearchDaemon();
  if (!settings || is(db, PgAsyncTransaction)) return undefined;
  let daemon = daemons.get(settings.socket);
  if (!daemon) daemons.set(settings.socket, (daemon = new SearchDaemon(settings.socket)));
  try {
    return await ask(daemon);
  } catch (error) {
    if (isTimedOut(error) || settings.fallback === "off") throw error;
    if (performance.now() - warnedAt >= WARN_EVERY_MS) {
      warnedAt = performance.now();
      console.warn(`${errorMessage(error)}; Postgres answers instead (said once a minute)`);
    }
    return undefined;
  }
}

// Closes the connections throughDaemon opened. A server keeps its connection while it
// runs, and an idle one keeps no command from exiting, so only a test that stops its
// daemon calls this.
// @internal
export function closeSearchDaemons(): void {
  for (const daemon of daemons.values()) daemon.close();
  daemons.clear();
}
