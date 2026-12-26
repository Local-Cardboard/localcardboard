import {
  AbortedError,
  canReadAgain,
  isAborted,
  isTimedOut,
  lostConnection,
  readsBefore,
  type Db,
} from "@/db/query";
import type { SuggestResponse as Suggested } from "@/lib/contract";
import { clientLeft } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";
import type { SuggestResponse } from "@/lib/search/suggest-types";
import { immediateSuggest, suggestFromDaemon, suggestWhileTyping } from "./suggest";

const TIME_LIMIT_MS = 200;
const PAIRED_READER_BUDGET_MS = TIME_LIMIT_MS / 3;
const KEPT_AN_HOUR = "public, max-age=3600";

const answer = (names: SuggestResponse, late: boolean): Answer => {
  const body: Suggested = { ok: true, ...names };
  const headers = { "Cache-Control": late ? "no-store" : KEPT_AN_HOUR };
  return { response: Response.json(body, { headers }), late };
};

interface WaitingNames {
  deadline: number;
  connected: number;
  controller: AbortController;
  leave: () => void;
  names: Promise<SuggestResponse>;
}

const waiting = new WeakMap<Db, Map<string, WaitingNames>>();

// Follow a shared lookup for one caller. If this caller leaves while others stay, only
// this caller stops waiting; when the last caller leaves, the shared Postgres read cancels.
function followLookup(group: WaitingNames, signal: AbortSignal): Promise<SuggestResponse> {
  if (signal.aborted) return Promise.reject(new AbortedError());
  group.connected++;
  return new Promise<SuggestResponse>((resolve, reject) => {
    const onAbort = () => {
      if (--group.connected === 0) {
        group.leave();
        group.controller.abort();
      }
      reject(new AbortedError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    group.names.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

// A lookup shared with an earlier player ends at that player's deadline, or loses its
// connection too late to read again. A player with time left joins the next one, or starts
// their own.
async function fromPostgres(
  db: Db,
  text: string,
  deadline: number,
  signal: AbortSignal,
): Promise<SuggestResponse> {
  for (;;) {
    if (signal.aborted) throw new AbortedError();
    const lookup = joinLookup(db, text, deadline);
    try {
      return await followLookup(lookup, signal);
    } catch (error) {
      if (signal.aborted) throw new AbortedError();
      if (isAborted(error)) {
        if (performance.now() >= deadline) throw error;
        continue;
      }
      const endedEarly =
        isTimedOut(error) || (lostConnection(error) && performance.now() >= lookup.deadline);
      if (!endedEarly || lookup.deadline === deadline || performance.now() >= deadline) throw error;
    }
  }
}

function joinLookup(db: Db, text: string, deadline: number): WaitingNames {
  let line = waiting.get(db);
  if (!line) {
    line = new Map();
    waiting.set(db, line);
  }
  const ahead = line.get(text);
  if (ahead && ahead.deadline <= deadline && !ahead.controller.signal.aborted) return ahead;
  const controller = new AbortController();
  const leave = () => {
    if (line.get(text) === group) line.delete(text);
  };
  const read = readsBefore(db, deadline, undefined, controller.signal);
  const lookup = () =>
    read(
      (tx) => {
        leave();
        return suggestWhileTyping(tx, text);
      },
      { setting: { name: "plan_cache_mode", value: "force_generic_plan" } },
    );
  const names = Promise.resolve()
    .then(lookup)
    .catch((error: unknown) => {
      if (
        isAborted(error) ||
        controller.signal.aborted ||
        !canReadAgain(error) ||
        performance.now() >= deadline
      ) {
        throw error;
      }
      return lookup();
    })
    .finally(leave);
  const group: WaitingNames = { deadline, connected: 0, controller, leave, names };
  line.set(text, group);
  return group;
}

export async function answerSuggest(db: Db, request: Request): Promise<Answer> {
  if (request.signal.aborted) return clientLeft();
  const text = new URL(request.url).searchParams.get("q") ?? "";
  const immediate = immediateSuggest(text);
  if (immediate) return answer(immediate, false);
  const noNames: SuggestResponse = { mode: "name", query: text, names: [], confident: false };
  const deadline = performance.now() + TIME_LIMIT_MS;
  try {
    const names =
      (await suggestFromDaemon(db, text, deadline, PAIRED_READER_BUDGET_MS, request.signal)) ??
      (await fromPostgres(db, text, deadline, request.signal));
    return answer(names, false);
  } catch (error) {
    if (isAborted(error) || request.signal.aborted) return clientLeft();
    // A connection lost once the player's time is up doesn't change the answer.
    const late = isTimedOut(error) || (lostConnection(error) && performance.now() >= deadline);
    if (!late) throw error;
    return answer(noNames, true);
  }
}
