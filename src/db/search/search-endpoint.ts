import type { Db } from "@/db/query";
import { RequestLine } from "@/db/request-line";
import { getSearchDaemon } from "@/lib/env";
import { errorMessage } from "@/lib/error-message";
import type { Answer } from "@/lib/request-log";
import { areaError, readUrlArea } from "@/lib/search-area";
import {
  lastPage,
  searchWithTimeLimit,
  TIME_LIMIT_MS,
  type SearchRequest,
  type SearchResult,
} from "./engine";

const MOST_CARDS_A_PAGE = 175;

const DAEMON_SLOTS = 24;
const POSTGRES_SLOTS = 4;
const MAX_WAIT_MS = 4_000;
const MAX_WAITING = 480;

const KEY = Symbol.for("localcardboard.searchRequests");
type Slots = { line: RequestLine; postgres: number };
const holder = globalThis as typeof globalThis & { [KEY]?: Slots };
const slots = (holder[KEY] ??= { line: new RequestLine(MAX_WAITING), postgres: 0 });

const activeLimit = () => (slots.postgres > 0 ? POSTGRES_SLOTS : DAEMON_SLOTS);

const answer = (status: number, body: object, late: boolean): Answer => ({
  response: Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  }),
  late,
});

function busyAnswer(): Answer {
  const busy = answer(
    503,
    {
      ok: false,
      refusal: "busy",
      message: "The site is busy right now. Try again in a second.",
      warnings: [],
    },
    false,
  );
  busy.response.headers.set("Retry-After", "1");
  return busy;
}

export async function answerSearch(
  db: Db,
  request: Request,
  timeLimitMs = TIME_LIMIT_MS,
): Promise<Answer> {
  const asked = readRequest(new URL(request.url).searchParams);
  if ("error" in asked) return answer(400, asked, false);
  const started = performance.now();
  for (;;) {
    const found = slots.line.take(activeLimit())
      ? await lookUp(db, asked, started + timeLimitMs)
      : await waitForSearch(db, asked, request.signal, started, timeLimitMs);
    if (found === "full") continue;
    if (found === "busy") return busyAnswer();
    if (!found.ok) return answer(200, found, found.refusal === "timed-out");
    return answer(200, { ...found, lastPage: lastPage(found) }, false);
  }
}

async function lookUp(db: Db, asked: SearchRequest, deadline: number) {
  let postgres = false;
  try {
    return await searchWithTimeLimit(db, asked, deadline - performance.now(), () => {
      if (slots.postgres >= POSTGRES_SLOTS) return "full" as const;
      slots.postgres++;
      postgres = true;
      return undefined;
    });
  } finally {
    if (postgres) slots.postgres--;
    slots.line.release(activeLimit());
  }
}

interface WaitingSearch {
  started: AbortController;
  waiting: number;
  result?: Promise<SearchResult | "full">;
}

const waiting = new WeakMap<Db, Map<string, WaitingSearch>>();

async function waitForSearch(
  db: Db,
  asked: SearchRequest,
  signal: AbortSignal,
  started: number,
  timeLimitMs: number,
): Promise<SearchResult | "full" | "busy"> {
  if (!getSearchDaemon()?.standby) return "busy";
  let searches = waiting.get(db);
  if (!searches) waiting.set(db, (searches = new Map()));
  const until = started + Math.min(MAX_WAIT_MS, timeLimitMs);
  const key = JSON.stringify([asked, timeLimitMs]);
  const batch: WaitingSearch = searches.get(key) ?? { started: new AbortController(), waiting: 0 };
  const place = slots.line.wait(AbortSignal.any([signal, batch.started.signal]), until);
  if (!place) return "busy";
  searches.set(key, batch);
  batch.waiting++;
  const admitted = await place;
  batch.waiting--;
  if (batch.result) {
    if (admitted) slots.line.release(activeLimit());
    return signal.aborted || performance.now() >= until ? "busy" : batch.result;
  }
  if (!admitted) {
    if (!batch.waiting) searches.delete(key);
    return "busy";
  }
  searches.delete(key);
  batch.result = lookUp(db, asked, started + timeLimitMs);
  batch.started.abort();
  return batch.result;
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
