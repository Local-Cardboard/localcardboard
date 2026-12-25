import { longSearchDb } from "@/db/client";
import { goPath } from "@/db/go-endpoint";
import { DeadlineExceeded, lostConnection, type Db } from "@/db/query";
import { RequestLine } from "@/db/request-line";
import type { SearchResponse } from "@/lib/contract";
import { getSearchDaemon } from "@/lib/env";
import { errorMessage } from "@/lib/error-message";
import { BUSY_SECONDS, refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";
import { areaError, readUrlArea } from "@/lib/search-area";
import { within } from "./daemon-connection";
import {
  lastPage,
  searchWithTimeLimit,
  TIME_LIMIT_MS,
  type SearchRequest,
  type SearchResult,
} from "./engine";
import { readText, timedOut } from "./refusals";

const MOST_CARDS_A_PAGE = 175;

const DAEMON_SLOTS = 24;
const POSTGRES_SLOTS = 4;
const MAX_WAIT_MS = 4_000;
const MAX_WAITING = 480;
const MOST_SHORT_TERMS = 4;
const MOST_SHORT_WORDS = 30;

const KEY = Symbol.for("localcardboard.searchRequests");
const LONG_KEY = Symbol.for("localcardboard.longSearchRequests");
type Slots = { line: RequestLine; postgres: number };
const holder = globalThis as typeof globalThis & { [KEY]?: Slots; [LONG_KEY]?: Slots };
const newSlots = (): Slots => ({ line: new RequestLine(MAX_WAITING), postgres: 0 });
// Long searches and all others each have a line and places of their own, whichever of the
// daemon and Postgres answers.
const otherSlots = (holder[KEY] ??= newSlots());
const longSlots = (holder[LONG_KEY] ??= newSlots());

const activeLimit = (slots: Slots) => (slots.postgres > 0 ? POSTGRES_SLOTS : DAEMON_SLOTS);

// One with a pattern, or with more terms than most players type. Words of a name have a limit
// of their own, above the longest card name's. An exact name is a term like any other.
function isLong(text: string): boolean {
  const read = readText(text);
  if (!("reading" in read)) return false;
  const searched = read.reading.terms.filter(({ treatment }) => treatment.kind === "searched");
  const words = searched.filter(({ word, exact }) => word === "name" && !exact).length;
  return (
    searched.some(({ form }) => form === "regex") ||
    searched.length - words > MOST_SHORT_TERMS ||
    words > MOST_SHORT_WORDS
  );
}

const busyAnswer = () =>
  refuse({
    refusal: "busy",
    message: "The site is busy right now. Try again in a second.",
    retryAfterSeconds: BUSY_SECONDS,
  });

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
  const started = performance.now();
  const long = isLong(asked.text);
  const slots = long ? longSlots : otherSlots;
  const from = long ? longSearchDb(db) : db;
  const caller = { deadline: started + timeLimitMs, signal: request.signal };
  for (;;) {
    const result = slots.line.take(activeLimit(slots))
      ? await lookUp(from, slots, asked, caller.deadline, [caller])
      : await waitForSearch(from, slots, asked, caller, started, timeLimitMs);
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

type Caller = { deadline: number; signal: AbortSignal };

async function lookUp(
  db: Db,
  slots: Slots,
  asked: SearchRequest,
  deadline: number,
  callers: Caller[],
) {
  let postgres = false;
  const read = (ms: number) =>
    searchWithTimeLimit(db, asked, ms, () => {
      if (postgres) return undefined;
      if (slots.postgres >= POSTGRES_SLOTS) return "full" as const;
      slots.postgres++;
      postgres = true;
      return undefined;
    });
  try {
    return await read(deadline - performance.now());
  } catch (error) {
    if (!lostConnection(error)) throw error;
    // A player who left can no longer extend the group's time or cause a retry.
    const retryBy = Math.max(...callers.map((c) => (c.signal.aborted ? 0 : c.deadline)));
    const remaining = retryBy - performance.now();
    if (remaining <= 0) throw error;
    return await read(remaining);
  } finally {
    // Count this search off Postgres first. The last one to leave it makes room for more.
    if (postgres) slots.postgres--;
    slots.line.release(activeLimit(slots));
  }
}

interface SharedRead {
  deadline: number;
  result: Promise<SearchResult | "full">;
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
  timeLimitMs: number,
): Promise<SearchResult | "full" | "busy"> {
  if (!getSearchDaemon()?.standby) return "busy";
  let searches = waiting.get(db);
  if (!searches) waiting.set(db, (searches = new Map()));
  const until = started + Math.min(MAX_WAIT_MS, timeLimitMs);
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
    batch.read = { deadline, result: lookUp(db, slots, asked, deadline, callers) };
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
