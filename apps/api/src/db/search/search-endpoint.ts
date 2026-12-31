import { longSearchDb } from "@/db/client";
import { goPath } from "@/db/go-endpoint";
import { canReadAgain, DeadlineExceeded, isAborted, type Db } from "@/db/query";
import { RequestLine } from "@/db/request-line";
import type { SearchResponse } from "@/lib/contract";
import { countsSearchVisitors, getSearchDaemon } from "@/lib/env";
import { errorMessage } from "@/lib/error-message";
import { busyAnswer, clientLeft, refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";
import { areaError, readUrlArea } from "@/lib/search-area";
import { visitorFrom } from "@/lib/visitor";
import { within } from "./daemon-connection";
import { isLongSearch } from "./daemon-search";
import {
  lastPage,
  searchWithTimeLimit,
  TIME_LIMIT_MS,
  type SearchRequest,
  type SearchResult,
} from "./engine";
import { readText, timedOut, type ReadText } from "./refusals";

const MOST_CARDS_A_PAGE = 175;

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
interface Slots {
  line: RequestLine;
  postgres: number;
  mostPerVisitor: number;
  // By address, only while a visitor's searches wait or run.
  visitors: Map<string, Visitor>;
  waitingForTurn: number;
}
const holder = globalThis as typeof globalThis & { [KEY]?: Slots; [LONG_KEY]?: Slots };
const newSlots = (mostPerVisitor: number): Slots => ({
  line: new RequestLine(MAX_WAITING),
  postgres: 0,
  mostPerVisitor,
  visitors: new Map(),
  waitingForTurn: 0,
});
// Long searches and all others each have a line and places of their own, whichever of the
// daemon and Postgres answers.
const otherSlots = (holder[KEY] ??= newSlots(SLOTS_PER_VISITOR));
const longSlots = (holder[LONG_KEY] ??= newSlots(1));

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
  started: number,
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
    const place = slots.waitingForTurn < MAX_WAITING && line.wait(signal, until, started);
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

export async function answerSearch(
  db: Db,
  request: Request,
  timeLimitMs = TIME_LIMIT_MS,
): Promise<Answer> {
  const asked = readRequest(new URL(request.url).searchParams);
  if ("error" in asked) return refuse({ refusal: "bad-request", message: asked.error });
  if (request.signal.aborted) return clientLeft();
  const started = performance.now();
  const read = readText(asked.text);
  const long = "reading" in read && isLongSearch(read.reading);
  const slots = long ? longSlots : otherSlots;
  const from = long ? longSearchDb(db) : db;
  const until = started + Math.min(MAX_WAIT_MS, timeLimitMs);
  const visitor = visitorKey(request.headers);
  const caller: Caller = { deadline: started + timeLimitMs, signal: request.signal };
  let firstRead: ReadText | undefined = read;
  for (;;) {
    if (visitor) {
      caller.turn = await visitorTurn(slots, visitor, request.signal, until, started);
      if (!caller.turn) return request.signal.aborted ? clientLeft() : busyAnswer();
    }
    const parsed = firstRead;
    firstRead = undefined;
    let result: SearchResult | "full" | "busy";
    try {
      result = slots.line.take(activeLimit(slots))
        ? await lookUp(from, slots, asked, caller, caller.deadline, [caller], parsed)
        : await waitForSearch(from, slots, asked, caller, started, until, timeLimitMs, parsed);
    } finally {
      if (!caller.turn?.searching) caller.turn?.end();
    }
    // Whatever the search found, a player who left can't receive it.
    if (request.signal.aborted) return clientLeft();
    if (result === "full") continue;
    if (result === "busy") return busyAnswer();
    if (result.ok) {
      const headers = { "Cache-Control": "no-store" };
      return { response: Response.json(found(result), { headers }), late: false };
    }
    const { message, warnings } = result;
    const late = result.refusal === "timed-out";
    return refuse({ refusal: late ? "too-slow" : result.refusal, message, warnings }, late);
  }
}

type Caller = { deadline: number; signal: AbortSignal; turn?: Turn };

async function lookUp(
  db: Db,
  slots: Slots,
  asked: SearchRequest,
  { turn }: Caller,
  deadline: number,
  callers: Caller[],
  parsed?: ReadText,
) {
  if (turn) turn.searching = true;
  let postgres = false;
  // Cancel the shared lookup only once every player waiting for it has left.
  const groupCancel = new AbortController();
  const checkCallers = () => {
    if (callers.every((c) => c.signal.aborted)) groupCancel.abort();
  };
  for (const c of callers) {
    if (!c.signal.aborted) c.signal.addEventListener("abort", checkCallers, { once: true });
  }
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
        return undefined;
      },
      groupCancel.signal,
      pass,
    );
  };
  try {
    return await read(deadline - performance.now());
  } catch (error) {
    if (isAborted(error)) return "busy" as const;
    if (!canReadAgain(error)) throw error;
    // A player who left can no longer extend the group's time or cause a retry.
    const retryBy = Math.max(...callers.map((c) => (c.signal.aborted ? 0 : c.deadline)));
    const remaining = retryBy - performance.now();
    if (remaining <= 0) throw error;
    try {
      return await read(remaining);
    } catch (retryError) {
      if (isAborted(retryError)) return "busy" as const;
      throw retryError;
    }
  } finally {
    for (const c of callers) c.signal.removeEventListener("abort", checkCallers);
    // Count this search off Postgres first. The last one to leave it makes room for more.
    if (postgres) {
      slots.postgres--;
      if (turn) turn.visitor.onPostgres = false;
    }
    slots.line.release(activeLimit(slots));
    turn?.end();
  }
}

interface SharedRead {
  deadline: number;
  result: Promise<SearchResult | "full" | "busy">;
}

async function answerBy(read: SharedRead, deadline: number) {
  if (deadline === read.deadline) return read.result;
  try {
    const result = await within(
      read.result,
      Math.ceil(deadline - performance.now()),
      () => new DeadlineExceeded(),
    );
    return performance.now() >= deadline ? timedOut([]) : result;
  } catch (error) {
    if (error instanceof DeadlineExceeded) return timedOut([]);
    throw error;
  }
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
  started: number,
  until: number,
  timeLimitMs: number,
  parsed?: ReadText,
): Promise<SearchResult | "full" | "busy"> {
  if (!getSearchDaemon()?.standby) return "busy";
  let searches = waiting.get(db);
  if (!searches) waiting.set(db, (searches = new Map()));
  const { signal } = caller;
  const key = JSON.stringify([asked, timeLimitMs]);
  const batch: WaitingSearch = searches.get(key) ?? {
    started: new AbortController(),
    waiting: new Set(),
  };
  const leave = AbortSignal.any([signal, batch.started.signal]);
  const place = slots.line.wait(leave, until, started);
  if (!place) return "busy";
  searches.set(key, batch);
  batch.waiting.add(caller);
  const admitted = await place;
  batch.waiting.delete(caller);
  if (batch.read) {
    if (admitted) slots.line.release(activeLimit(slots));
    if (signal.aborted || performance.now() >= until) return "busy";
  } else if (!admitted) {
    if (!batch.waiting.size) searches.delete(key);
    return "busy";
  } else {
    searches.delete(key);
    const callers = [caller, ...batch.waiting];
    const deadline = Math.max(...callers.map((other) => other.deadline));
    batch.read = { deadline, result: lookUp(db, slots, asked, caller, deadline, callers, parsed) };
    batch.started.abort();
  }
  return answerBy(batch.read, caller.deadline);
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
