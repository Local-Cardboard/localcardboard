import type { Db } from "@/db/query";
import { getSearchDaemon } from "@/lib/env";
import { errorMessage } from "@/lib/error-message";
import type { Answer } from "@/lib/request-log";
import { areaError, readUrlArea } from "@/lib/search-area";
import { lastPage, searchWithTimeLimit, TIME_LIMIT_MS, type SearchRequest } from "./engine";

const MOST_CARDS_A_PAGE = 175;

const DAEMON_SLOTS = 24;
const POSTGRES_SLOTS = 4;
const MAX_WAIT_MS = 4_000;
const MAX_WAITING = 480;

const KEY = Symbol.for("localcardboard.searchSlots");
type Waiting = (admit: boolean) => void;
type Slots = { active: number; postgres: number; waiting: Set<Waiting> };
const holder = globalThis as typeof globalThis & { [KEY]?: Slots };
const slots = (holder[KEY] ??= { active: 0, postgres: 0, waiting: new Set<Waiting>() });

function full() {
  return slots.active >= (slots.postgres > 0 ? POSTGRES_SLOTS : DAEMON_SLOTS);
}

function waitForSlot(signal: AbortSignal, until: number) {
  const left = until - performance.now();
  if (left <= 0 || signal.aborted || slots.waiting.size >= MAX_WAITING) return false;
  return new Promise<boolean>((resolve) => {
    const cancel = () => finish(false);
    const timer = setTimeout(cancel, left);
    function finish(admit: boolean) {
      slots.waiting.delete(finish);
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      const ready = admit && performance.now() < until;
      if (ready) slots.active++;
      resolve(ready);
    }
    signal.addEventListener("abort", cancel, { once: true });
    slots.waiting.add(finish);
  });
}

function release(postgres: boolean) {
  if (postgres) slots.postgres--;
  slots.active--;
  for (const wake of slots.waiting) {
    if (full()) break;
    wake(true);
  }
}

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
  const until = started + Math.min(MAX_WAIT_MS, timeLimitMs);
  for (;;) {
    if (full()) {
      if (!getSearchDaemon()?.standby || !(await waitForSlot(request.signal, until))) {
        return busyAnswer();
      }
    } else {
      slots.active++;
    }
    let postgres = false;
    try {
      const left = started + timeLimitMs - performance.now();
      const found = await searchWithTimeLimit(db, asked, left, () => {
        if (slots.postgres >= POSTGRES_SLOTS) return "full" as const;
        slots.postgres++;
        postgres = true;
        return undefined;
      });
      if (found === "full") continue;
      if (!found.ok) return answer(200, found, found.refusal === "timed-out");
      return answer(200, { ...found, lastPage: lastPage(found) }, false);
    } finally {
      release(postgres);
    }
  }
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
