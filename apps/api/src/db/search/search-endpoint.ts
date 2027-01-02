import { longSearchDb, publicationDb } from "@/db/client";
import { goPath } from "@/db/go-endpoint";
import { canReadAgain, isAborted, isTimedOut, type Db } from "@/db/query";
import { RequestLine } from "@/db/request-line";
import {
  cachedJsonAnswer,
  encodeJsonBytes,
  isCacheableDb,
  readSearchFreshness,
  responseCacheFor,
  type ResponseCache,
  type SearchFreshness,
} from "@/db/response-cache";
import type { SearchResponse } from "@/lib/contract";
import { countsSearchVisitors, getSearchDaemon } from "@/lib/env";
import { errorMessage } from "@/lib/error-message";
import { busyAnswer, clientLeft, refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";
import { areaError, readUrlArea } from "@/lib/search-area";
import { visitorFrom } from "@/lib/visitor";
import { isLongSearch } from "./daemon-search";
import {
  lastPage,
  searchWithTimeLimit,
  TIME_LIMIT_MS,
  type SearchRequest,
  type SearchResult,
} from "./engine";
import { readText, searchedPart, timedOut, warningsFor, type ReadText } from "./refusals";

const MOST_CARDS_A_PAGE = 175;
const MAX_TIMEOUT_MS = 2_147_483_647;

const localDateFormat = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const DAEMON_SLOTS = 24;
const POSTGRES_SLOTS = 4;
const MAX_WAIT_MS = 4_000;
const MAX_WAITING = 480;
// One visitor's searches at a time on the daemon. A long search, or any while Postgres answers
// some, runs alone. The rest wait their turn.
const SLOTS_PER_VISITOR = 6;
const MAX_WAITING_PER_VISITOR = 20;

const KEY = Symbol.for("localcardboard.searchRequests");
const LONG_KEY = Symbol.for("localcardboard.longSearchRequests");
interface Visitor {
  line: RequestLine;
  onPostgres: boolean;
}
interface PendingFreshness {
  readonly order: number;
  readonly done: Promise<void>;
  finish(): void;
}
interface Slots {
  line: RequestLine;
  postgres: number;
  mostPerVisitor: number;
  // By address, only while a visitor's searches wait or run.
  visitors: Map<string, Visitor>;
  waitingForTurn: number;
  // Searches still reading freshness or committing their initial queue place, ordered by
  // arrival so a faster later freshness read cannot steal the last waiting place from an
  // earlier arrival (FullLineKeepsTheFirst).
  pendingFreshness: Set<PendingFreshness>;
}
const holder = globalThis as typeof globalThis & { [KEY]?: Slots; [LONG_KEY]?: Slots };
const newSlots = (mostPerVisitor: number): Slots => ({
  line: new RequestLine(MAX_WAITING),
  postgres: 0,
  mostPerVisitor,
  visitors: new Map(),
  waitingForTurn: 0,
  pendingFreshness: new Set(),
});
// Long searches and all others each have a line and places of their own, whichever of the
// daemon and Postgres answers.
const otherSlots = (holder[KEY] ??= newSlots(SLOTS_PER_VISITOR));
const longSlots = (holder[LONG_KEY] ??= newSlots(1));

// Strictly monotonic arrival sequence shared across searches so queue ordering never ties
// within the same millisecond or under fake timers.
let nextArrivalOrder = 0;

function beginPendingFreshness(slots: Slots, order: number): PendingFreshness {
  let resolve!: () => void;
  const done = new Promise<void>((r) => {
    resolve = r;
  });
  let finished = false;
  const entry: PendingFreshness = {
    order,
    done,
    finish() {
      if (finished) return;
      finished = true;
      slots.pendingFreshness.delete(entry);
      resolve();
    },
  };
  slots.pendingFreshness.add(entry);
  return entry;
}

async function waitForEarlierFreshness(
  slots: Slots,
  order: number,
  signal: AbortSignal,
  until: number,
): Promise<boolean> {
  if (!getSearchDaemon()?.standby) return true;
  for (;;) {
    if (signal.aborted || performance.now() >= until) return false;
    if (!slots.line.full(activeLimit(slots))) return true;
    const earlier: Promise<void>[] = [];
    for (const pending of slots.pendingFreshness) {
      if (pending.order < order) earlier.push(pending.done);
    }
    if (
      earlier.length === 0 ||
      slots.line.waitingCount >= MAX_WAITING ||
      slots.line.waitingCount + earlier.length < MAX_WAITING
    ) {
      return true;
    }
    const leftMs = until - performance.now();
    if (leftMs <= 0) return false;
    let settled = false;
    const woke = await new Promise<boolean>((resolve) => {
      let unsubProgress: (() => void) | undefined;
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        unsubProgress?.();
        unsubProgress = undefined;
      };
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(ok);
      };
      const onAbort = () => done(false);
      const timer = Number.isFinite(leftMs)
        ? setTimeout(() => done(false), Math.min(Math.ceil(leftMs), MAX_TIMEOUT_MS))
        : undefined;
      signal.addEventListener("abort", onAbort, { once: true });
      unsubProgress = slots.line.onProgress(() => done(true));
      void Promise.race(earlier).then(() => done(true));
    });
    if (!woke) return false;
  }
}

const activeLimit = (slots: Slots) => (slots.postgres > 0 ? POSTGRES_SLOTS : DAEMON_SLOTS);

const visitorLimit = (slots: Slots) => (slots.postgres > 0 ? 1 : slots.mostPerVisitor);

let toldOfNoAddress = false;

function visitorKey(headers: Headers): string | undefined {
  if (!countsSearchVisitors()) return undefined;
  const key = visitorFrom(headers);
  if (!key && !toldOfNoAddress) {
    toldOfNoAddress = true;
    console.error("Some searches came without one valid CF-Connecting-IP. They aren't limited.");
  }
  return key;
}

interface Turn {
  visitor: Visitor;
  // A search can outlast the player who started it, while others wait for it. It then ends
  // the turn itself.
  searching: boolean;
  end(): void;
}

// A visitor's turn to search, or undefined if it doesn't come in time.
async function visitorTurn(
  slots: Slots,
  key: string,
  signal: AbortSignal,
  until: number,
  arrivalOrder: number,
  onBeforeWait?: () => void,
): Promise<Turn | undefined> {
  const visitor = slots.visitors.get(key) ?? {
    line: new RequestLine(MAX_WAITING_PER_VISITOR),
    onPostgres: false,
  };
  const { line } = visitor;
  slots.visitors.set(key, visitor);
  const forgetIfIdle = () => {
    if (line.idle && slots.visitors.get(key) === visitor) slots.visitors.delete(key);
  };
  if (!line.take(visitorLimit(slots))) {
    // Release any pending freshness barrier before waiting on this visitor's own quota so
    // one visitor's queue never stalls unrelated visitors.
    onBeforeWait?.();
    const place = slots.waitingForTurn < MAX_WAITING && line.wait(signal, until, arrivalOrder);
    if (!place) return undefined;
    slots.waitingForTurn++;
    const admitted = await place;
    slots.waitingForTurn--;
    if (!admitted) {
      forgetIfIdle();
      return undefined;
    }
  }
  const end = () => {
    line.release(visitorLimit(slots));
    forgetIfIdle();
  };
  return { visitor, searching: false, end };
}

// Each shop's link names the search page and the pictured printing, the one the player
// looked at there. The price can belong to another printing.
function found(result: Extract<SearchResult, { ok: true }>): SearchResponse {
  const cards = result.cards.map((card) => ({
    ...card,
    shops: card.shops.map((shop) => ({
      ...shop,
      goPath: goPath(shop.slug, "search", card.printing.scryfallId),
    })),
  }));
  return { ...result, cards, lastPage: lastPage(result) };
}

function searchRefusal(result: Extract<SearchResult, { ok: false }>): Answer {
  const { message, warnings } = result;
  const late = result.refusal === "timed-out";
  return refuse({ refusal: late ? "too-slow" : result.refusal, message, warnings }, late);
}

interface CacheContext {
  readonly cache: ResponseCache;
  readonly epoch: SearchFreshness;
  readonly epochSeq: number;
  readonly key: string;
  readonly runKey: string;
}

type SearchOutcome =
  | { readonly kind: "cached"; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly kind: "result"; readonly result: SearchResult | "busy" | "left" };

interface ActiveRun {
  readonly epochSeq: number;
  readonly deadline: number;
  readonly canceled: () => boolean;
  readonly addCaller: (caller: Caller) => () => void;
  readonly result: Promise<ActiveRunOutcome>;
}

type ActiveRunOutcome =
  | { readonly kind: "cached"; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly kind: "result"; readonly result: SearchResult | "full" | "busy" };

const activeRunsByDb = new WeakMap<Db, Map<string, ActiveRun>>();

function getActiveRun(db: Db, cacheInfo: CacheContext): ActiveRun | undefined {
  if (cacheInfo.cache.currentEpochSeq !== cacheInfo.epochSeq) return undefined;
  const run = activeRunsByDb.get(db)?.get(cacheInfo.runKey);
  if (!run || run.epochSeq !== cacheInfo.epochSeq || run.canceled()) return undefined;
  return run;
}

async function answerActiveRun(
  result: Promise<ActiveRunOutcome>,
  caller: Caller,
  detach: () => void,
): Promise<ActiveRunOutcome | "left"> {
  if (caller.signal.aborted) {
    detach();
    return "left";
  }
  const leftMs = caller.deadline - performance.now();
  if (leftMs <= 0) {
    detach();
    return { kind: "result", result: timedOut([]) };
  }
  let settled = false;
  return new Promise<ActiveRunOutcome | "left">((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      caller.signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      detach();
      resolve("left");
    };
    const timer = Number.isFinite(leftMs)
      ? setTimeout(
          () => {
            if (settled) return;
            settled = true;
            cleanup();
            detach();
            resolve({ kind: "result", result: timedOut([]) });
          },
          Math.min(Math.ceil(leftMs), MAX_TIMEOUT_MS),
        )
      : undefined;
    caller.signal.addEventListener("abort", onAbort, { once: true });
    result.then(
      (outcome) => {
        if (settled) return;
        settled = true;
        cleanup();
        detach();
        if (caller.signal.aborted) {
          resolve("left");
        } else if (performance.now() >= caller.deadline) {
          resolve({ kind: "result", result: timedOut([]) });
        } else {
          resolve(outcome);
        }
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        detach();
        reject(error);
      },
    );
  });
}

async function runSearch(
  db: Db,
  asked: SearchRequest,
  read: ReadText,
  visitor: string | undefined,
  started: number,
  arrivalOrder: number,
  timeLimitMs: number,
  signal: AbortSignal,
  initialCacheInfo?: CacheContext,
  pending?: PendingFreshness,
): Promise<SearchOutcome> {
  const long = "reading" in read && isLongSearch(read.reading);
  const slots = long ? longSlots : otherSlots;
  const from = long ? longSearchDb(db) : db;
  const until = started + Math.min(MAX_WAIT_MS, timeLimitMs);
  const caller: Caller = { deadline: started + timeLimitMs, signal };
  let firstRead: ReadText | undefined = read;
  let cacheInfo = initialCacheInfo;
  try {
    for (;;) {
      if (slots.postgres > 0) cacheInfo = undefined;

      let waitedForVisitor = false;
      if (visitor) {
        caller.turn = await visitorTurn(slots, visitor, signal, until, arrivalOrder, () => {
          waitedForVisitor = true;
          pending?.finish();
        });
        if (!caller.turn) return { kind: "result", result: signal.aborted ? "left" : "busy" };
      }

      const parsed = firstRead;
      firstRead = undefined;
      let outcome: ActiveRunOutcome | "left";
      try {
        // If another visitor populated the response cache while we waited for our visitor
        // turn, serve the linearizable warm hit immediately without taking a search slot.
        if (waitedForVisitor && cacheInfo && slots.postgres === 0) {
          const looked = cacheInfo.cache.lookupEpoch(cacheInfo.epoch, cacheInfo.key);
          if (looked.hit) {
            pending?.finish();
            if (signal.aborted) return { kind: "result", result: "left" };
            if (performance.now() >= caller.deadline) {
              return { kind: "result", result: timedOut([]) };
            }
            return { kind: "cached", bytes: looked.bytes };
          }
        }

        // If the search line is already saturated and no matching active run exists, wait
        // for any earlier freshness reads that could still claim a waiting place before
        // entering queue admission (applies even when this request skipped the cache probe).
        if (
          slots.pendingFreshness.size > 0 &&
          slots.line.full(activeLimit(slots)) &&
          (!cacheInfo || !getActiveRun(from, cacheInfo))
        ) {
          const canContinue = await waitForEarlierFreshness(slots, arrivalOrder, signal, until);
          if (!canContinue) {
            return { kind: "result", result: signal.aborted ? "left" : "busy" };
          }
          if (slots.postgres > 0) cacheInfo = undefined;
          if (cacheInfo) {
            const looked = cacheInfo.cache.lookupEpoch(cacheInfo.epoch, cacheInfo.key);
            if (looked.hit) {
              pending?.finish();
              if (signal.aborted) return { kind: "result", result: "left" };
              if (performance.now() >= caller.deadline) {
                return { kind: "result", result: timedOut([]) };
              }
              return { kind: "cached", bytes: looked.bytes };
            }
          }
        }

        const existingRun = cacheInfo ? getActiveRun(from, cacheInfo) : undefined;
        if (existingRun) {
          pending?.finish();
          const detach = existingRun.addCaller(caller);
          try {
            outcome = await answerActiveRun(existingRun.result, caller, detach);
          } catch (error) {
            if (
              isTimedOut(error) &&
              existingRun.deadline < caller.deadline &&
              performance.now() < caller.deadline &&
              !signal.aborted
            ) {
              continue;
            }
            throw error;
          }
          if (
            outcome !== "left" &&
            outcome.kind === "result" &&
            typeof outcome.result === "object" &&
            !outcome.result.ok &&
            outcome.result.refusal === "timed-out" &&
            existingRun.deadline < caller.deadline &&
            performance.now() < caller.deadline &&
            !signal.aborted
          ) {
            continue;
          }
        } else if (slots.line.take(activeLimit(slots))) {
          pending?.finish();
          const startedLookUp = lookUp(
            from,
            slots,
            asked,
            caller,
            caller.deadline,
            [caller],
            parsed,
            cacheInfo,
          );
          outcome = cacheInfo
            ? await answerActiveRun(startedLookUp.result, caller, () =>
                startedLookUp.detach(caller),
              )
            : await startedLookUp.result;
        } else {
          outcome = await waitForSearch(
            from,
            slots,
            asked,
            caller,
            arrivalOrder,
            until,
            timeLimitMs,
            parsed,
            cacheInfo,
            () => pending?.finish(),
          );
        }
      } finally {
        if (!caller.turn?.searching) caller.turn?.end();
      }
      // Whatever the search found, a player who left can't receive it.
      if (signal.aborted || outcome === "left") return { kind: "result", result: "left" };
      if (outcome.kind === "cached") return outcome;
      if (outcome.result === "full") continue;
      return { kind: "result", result: outcome.result };
    }
  } finally {
    pending?.finish();
  }
}

export async function answerSearch(
  db: Db,
  request: Request,
  timeLimitMs = TIME_LIMIT_MS,
): Promise<Answer> {
  const asked = readRequest(new URL(request.url).searchParams);
  if ("error" in asked) return refuse({ refusal: "bad-request", message: asked.error });
  if (request.signal.aborted) return clientLeft();
  const started = performance.now();
  const arrivalOrder = ++nextArrivalOrder;
  const read = readText(asked.text);
  const precheck =
    "reading" in read
      ? searchedPart(read.reading, read.displayOptions, warningsFor(read.reading, []))
      : read;
  const runnable = !("ok" in precheck);

  let cacheInfo: CacheContext | undefined;
  let pending: PendingFreshness | undefined;

  const daemon = getSearchDaemon();
  if (daemon && runnable && "reading" in read && timeLimitMs > 0 && isCacheableDb(db)) {
    const long = isLongSearch(read.reading);
    const slots = long ? longSlots : otherSlots;
    // Cache strictly immutable daemon-backed searches. When Postgres fallback is active,
    // skip freshness probing and caching so SQL queries always see live edits directly.
    if (slots.postgres === 0) {
      const deadline = started + timeLimitMs;
      pending = beginPendingFreshness(slots, arrivalOrder);
      let freshness: SearchFreshness | null = null;
      try {
        freshness = await readSearchFreshness(publicationDb(db), deadline, request.signal);
      } catch (error) {
        if (isAborted(error)) {
          pending.finish();
          return clientLeft();
        }
        if (isTimedOut(error)) {
          pending.finish();
          return searchRefusal(timedOut([]));
        }
        // Fall through to runSearch so Postgres-unavailable errors keep daemon-mode
        // wrapping, logging and fallback semantics unchanged.
      }
      if (freshness !== null && slots.postgres === 0) {
        const now = new Date();
        const jsToday = now.toISOString().slice(0, 10);
        const localToday = localDateFormat.format(now);
        const areaKey = asked.area
          ? `${asked.area.place.lat},${asked.area.place.lng},${asked.area.miles}`
          : "";
        const cacheKey = `${freshness.revision}\0${freshness.generation}\0${freshness.today}\0${jsToday}\0${localToday}\0${daemon.socket}\0${daemon.standby ?? ""}\0${asked.page ?? 1}\0${asked.pageSize ?? MOST_CARDS_A_PAGE}\0${areaKey}\0${asked.text}`;
        const cache = responseCacheFor(db, "search");
        const looked = cache.lookupEpoch(freshness, cacheKey);
        if (looked.hit) {
          pending.finish();
          if (request.signal.aborted) return clientLeft();
          if (performance.now() >= deadline) return searchRefusal(timedOut([]));
          return cachedJsonAnswer(looked.bytes);
        }
        if (looked.epochSeq !== undefined) {
          cacheInfo = {
            cache,
            epoch: freshness,
            epochSeq: looked.epochSeq,
            key: cacheKey,
            runKey: `${looked.epochSeq}\0${freshness.filenode}\0${freshness.revision}\0${cacheKey}`,
          };
        }
      }
    }
  }

  const visitor = visitorKey(request.headers);
  const outcome = await runSearch(
    db,
    asked,
    read,
    visitor,
    started,
    arrivalOrder,
    timeLimitMs,
    request.signal,
    cacheInfo,
    pending,
  );
  if (outcome.kind === "cached") return cachedJsonAnswer(outcome.bytes);
  const { result } = outcome;
  if (result === "left") return clientLeft();
  if (result === "busy") return busyAnswer();
  if (result.ok) {
    const headers = { "Cache-Control": "no-store" };
    return { response: Response.json(found(result), { headers }), late: false };
  }
  return searchRefusal(result);
}

type Caller = { deadline: number; signal: AbortSignal; turn?: Turn };

interface StartedLookUp {
  readonly result: Promise<ActiveRunOutcome>;
  readonly detach: (caller: Caller) => void;
  readonly onExtend: (listener: (newDeadline: number) => void) => () => void;
  readonly currentDeadline: () => number;
}

function lookUp(
  db: Db,
  slots: Slots,
  asked: SearchRequest,
  { turn }: Caller,
  deadline: number,
  initialCallers: Caller[],
  parsed?: ReadText,
  cacheInfo?: CacheContext,
): StartedLookUp {
  if (turn) turn.searching = true;
  let postgres = false;
  let finished = false;
  let activeDeadline = deadline;
  // Cancel the shared lookup only once every player still waiting for it has left or timed out.
  const groupCancel = new AbortController();
  const activeCallers = new Set<Caller>();
  const abortListeners = new Map<Caller, () => void>();
  const detachers = new Map<Caller, () => void>();
  const extendListeners = new Set<(newDeadline: number) => void>();

  let activeRun: ActiveRun | undefined;
  let runs: Map<string, ActiveRun> | undefined;
  const evictActiveRun = () => {
    if (activeRun && runs && cacheInfo && runs.get(cacheInfo.runKey) === activeRun) {
      runs.delete(cacheInfo.runKey);
    }
  };

  const checkCallers = () => {
    if (finished) return;
    for (const c of activeCallers) {
      if (!c.signal.aborted) return;
    }
    if (!groupCancel.signal.aborted) groupCancel.abort();
    evictActiveRun();
  };

  const attachCaller = (c: Caller): (() => void) => {
    const existing = detachers.get(c);
    if (existing) return existing;
    if (finished || groupCancel.signal.aborted) return () => {};
    let detached = false;
    activeCallers.add(c);
    const detach = () => {
      if (detached) return;
      detached = true;
      activeCallers.delete(c);
      const onAbort = abortListeners.get(c);
      if (onAbort) {
        abortListeners.delete(c);
        c.signal.removeEventListener("abort", onAbort);
      }
      checkCallers();
    };
    detachers.set(c, detach);
    if (c.signal.aborted) {
      detach();
      return detach;
    }
    const onAbort = () => detach();
    abortListeners.set(c, onAbort);
    c.signal.addEventListener("abort", onAbort, { once: true });
    return detach;
  };

  for (const c of initialCallers) attachCaller(c);
  checkCallers();

  let nextRead = parsed;
  const read = (ms: number) => {
    const pass = nextRead;
    nextRead = undefined;
    return searchWithTimeLimit(
      db,
      asked,
      ms,
      () => {
        if (postgres) return undefined;
        if (slots.postgres >= POSTGRES_SLOTS || turn?.visitor.onPostgres) return "full" as const;
        slots.postgres++;
        if (turn) turn.visitor.onPostgres = true;
        postgres = true;
        evictActiveRun();
        return undefined;
      },
      groupCancel.signal,
      pass,
    );
  };

  const cacheOutcome = (result: SearchResult | "full"): ActiveRunOutcome => {
    // Only persist daemon-backed results, and never cache an empty result without didYouMean
    // (whose correction lookup may have timed out and returned dym: null).
    if (
      cacheInfo &&
      !postgres &&
      typeof result === "object" &&
      result.ok &&
      !(result.total === 0 && result.leftOut === 0 && result.didYouMean === undefined)
    ) {
      const bytes = encodeJsonBytes(found(result));
      cacheInfo.cache.setForEpoch(cacheInfo.epochSeq, cacheInfo.epoch, cacheInfo.key, bytes);
      return { kind: "cached", bytes };
    }
    return { kind: "result", result };
  };

  const work = (async (): Promise<ActiveRunOutcome> => {
    try {
      const result = await read(deadline - performance.now());
      return cacheOutcome(result);
    } catch (error) {
      if (isAborted(error)) return { kind: "result", result: "busy" };
      if (!canReadAgain(error)) throw error;
      // A player who left or timed out can no longer extend the group's time or cause a retry.
      let retryBy = 0;
      for (const c of activeCallers) {
        if (!c.signal.aborted && c.deadline > retryBy) retryBy = c.deadline;
      }
      const remaining = retryBy - performance.now();
      if (remaining <= 0) throw error;
      if (retryBy > activeDeadline) {
        activeDeadline = retryBy;
        for (const listener of [...extendListeners]) listener(retryBy);
      }
      try {
        const result = await read(remaining);
        return cacheOutcome(result);
      } catch (retryError) {
        if (isAborted(retryError)) return { kind: "result", result: "busy" };
        throw retryError;
      }
    } finally {
      finished = true;
      evictActiveRun();
      extendListeners.clear();
      for (const [c, onAbort] of abortListeners) {
        c.signal.removeEventListener("abort", onAbort);
      }
      abortListeners.clear();
      activeCallers.clear();
      // Count this search off Postgres first. The last one to leave it makes room for more.
      if (postgres) {
        slots.postgres--;
        if (turn) turn.visitor.onPostgres = false;
      }
      slots.line.release(activeLimit(slots));
      turn?.end();
    }
  })();

  // Callers may time out or leave early while lookUp settles; silence detached rejections on
  // the shared handle without altering rejections observed by callers awaiting `work`.
  void work.catch(() => {});

  if (cacheInfo && !postgres && !groupCancel.signal.aborted && !finished) {
    runs = activeRunsByDb.get(db);
    if (!runs) activeRunsByDb.set(db, (runs = new Map()));
    activeRun = {
      epochSeq: cacheInfo.epochSeq,
      deadline,
      canceled: () => finished || postgres || groupCancel.signal.aborted,
      addCaller: attachCaller,
      result: work,
    };
    runs.set(cacheInfo.runKey, activeRun);
  }

  return {
    result: work,
    detach: (c: Caller) => detachers.get(c)?.(),
    onExtend: (listener: (newDeadline: number) => void) => {
      if (finished) return () => {};
      extendListeners.add(listener);
      return () => {
        extendListeners.delete(listener);
      };
    },
    currentDeadline: () => activeDeadline,
  };
}

interface SharedRead {
  readonly started: StartedLookUp;
}

async function answerBy(read: SharedRead, caller: Caller): Promise<ActiveRunOutcome> {
  const detach = () => read.started.detach(caller);
  const needTimer = () => caller.deadline < read.started.currentDeadline();
  let settled = false;
  return new Promise<ActiveRunOutcome>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      timer = undefined;
      unsubExtend();
    };
    const armTimer = () => {
      if (settled || timer !== undefined || !needTimer()) return;
      const leftMs = caller.deadline - performance.now();
      if (leftMs <= 0) {
        settled = true;
        cleanup();
        detach();
        resolve({ kind: "result", result: timedOut([]) });
        return;
      }
      if (Number.isFinite(leftMs)) {
        timer = setTimeout(
          () => {
            if (settled) return;
            settled = true;
            cleanup();
            detach();
            resolve({ kind: "result", result: timedOut([]) });
          },
          Math.min(Math.ceil(leftMs), MAX_TIMEOUT_MS),
        );
      }
    };
    const unsubExtend = read.started.onExtend(() => armTimer());
    armTimer();
    if (settled) return;
    read.started.result.then(
      (outcome) => {
        if (settled) return;
        settled = true;
        cleanup();
        detach();
        if (needTimer() && performance.now() >= caller.deadline) {
          resolve({ kind: "result", result: timedOut([]) });
        } else {
          resolve(outcome);
        }
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        detach();
        reject(error);
      },
    );
  });
}

interface WaitingSearch {
  started: AbortController;
  waiting: Set<Caller>;
  read?: SharedRead;
}

const waiting = new WeakMap<Db, Map<string, WaitingSearch>>();

async function waitForSearch(
  db: Db,
  slots: Slots,
  asked: SearchRequest,
  caller: Caller,
  arrivalOrder: number,
  until: number,
  timeLimitMs: number,
  parsed?: ReadText,
  cacheInfo?: CacheContext,
  onEnqueued?: () => void,
): Promise<ActiveRunOutcome> {
  if (!getSearchDaemon()?.standby) {
    onEnqueued?.();
    return { kind: "result", result: "busy" };
  }
  let searches = waiting.get(db);
  if (!searches) waiting.set(db, (searches = new Map()));
  const { signal } = caller;
  const key = JSON.stringify([asked, timeLimitMs, cacheInfo?.runKey ?? null]);
  const batch: WaitingSearch = searches.get(key) ?? {
    started: new AbortController(),
    waiting: new Set(),
  };
  const leave = AbortSignal.any([signal, batch.started.signal]);
  const place = slots.line.wait(leave, until, arrivalOrder);
  if (!place) {
    onEnqueued?.();
    return { kind: "result", result: "busy" };
  }
  searches.set(key, batch);
  batch.waiting.add(caller);
  onEnqueued?.();
  const admitted = await place;
  batch.waiting.delete(caller);
  if (batch.read) {
    if (admitted) slots.line.release(activeLimit(slots));
    if (signal.aborted || performance.now() >= until) {
      batch.read.started.detach(caller);
      return { kind: "result", result: "busy" };
    }
  } else if (!admitted) {
    if (!batch.waiting.size) searches.delete(key);
    return { kind: "result", result: "busy" };
  } else {
    searches.delete(key);
    const callers = [caller, ...batch.waiting];
    const deadline = Math.max(...callers.map((other) => other.deadline));
    batch.read = {
      started: lookUp(db, slots, asked, caller, deadline, callers, parsed, cacheInfo),
    };
    batch.started.abort();
  }
  return answerBy(batch.read, caller);
}

function readRequest(params: URLSearchParams): SearchRequest | { error: string } {
  const given = (name: string) => params.get(name) ?? undefined;
  try {
    const page = wholeNumber("page", given("page"));
    const pageSize = wholeNumber("pageSize", given("pageSize"), MOST_CARDS_A_PAGE);
    const asked = readUrlArea(params);
    if ("invalid" in asked) return { error: areaError(asked) };
    return { text: given("q") ?? "", page, pageSize, area: asked.area };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

function wholeNumber(name: string, typed: string | undefined, most = Number.MAX_SAFE_INTEGER) {
  if (typed === undefined) return undefined;
  const number = Number(typed);
  if (/^\d+$/.test(typed) && number >= 1 && number <= most) return number;
  const range = most === Number.MAX_SAFE_INTEGER ? "from 1" : `from 1 to ${most}`;
  throw new RangeError(`${name} takes a whole number ${range}, not ${typed}`);
}
