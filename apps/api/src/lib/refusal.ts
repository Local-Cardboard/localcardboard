import type { Refusal } from "./contract";
import type { Answer } from "./request-log";

// The one status rule (docs/api/README.md). 200: the server answered, and the player's own
// text can't be used as written. 4xx: the client must send something different. 5xx: the
// server did not finish.
export const REFUSAL_STATUS = {
  "too-long": 200,
  "nul-character": 200,
  empty: 200,
  "all-ignored": 200,
  "option-in-brackets": 200,
  "unpaired-bracket": 200,
  "too-slow": 200,
  "unreadable-list": 200,
  "unreadable-place": 200,
  "unreadable-link": 200,
  "bad-request": 400,
  "invalid-cursor": 400,
  "not-found": 404,
  "not-found-or-private": 404,
  private: 404,
  "printing-unavailable": 409,
  "already-submitted": 409,
  "too-large": 413,
  mismatch: 502,
  shape: 502,
  "upstream-too-large": 502,
  aborted: 502,
  trouble: 502,
  busy: 503,
  "timed-out": 503,
  paused: 503,
  "upstream-busy": 503,
  unconfigured: 503,
  unavailable: 503,
} as const satisfies Record<Refusal["refusal"], number>;

type Body<R> = R extends unknown ? Omit<R, "ok"> : never;

/** Builds the JSON response for a refusal. `late` marks a request that ran out of time. */
export function refuse(body: Body<Refusal>, late = false): Answer {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if ("retryAfterSeconds" in body && body.retryAfterSeconds !== undefined) {
    headers.set("Retry-After", String(body.retryAfterSeconds));
  }
  const status = REFUSAL_STATUS[body.refusal];
  return { response: Response.json({ ok: false, ...body }, { status, headers }), late };
}

// `unread`: the server stopped reading the body, so the client must open a new connection.
export function refuseTooLarge(message: string, { unread }: { unread: boolean }): Answer {
  const answer = refuse({ refusal: "too-large", message });
  if (unread) answer.response.headers.set("Connection", "close");
  return answer;
}

/** How long a client is asked to wait after a busy or timed-out refusal. */
export const BUSY_SECONDS = 1;

export const busyAnswer = () =>
  refuse({
    refusal: "busy",
    message: "The site is busy right now. Try again in a second.",
    retryAfterSeconds: BUSY_SECONDS,
  });

/**
 * 499 is the status nginx logs for a client that closed its request. It is not a 5xx, so
 * the request log does not count it as our failure. No one receives this answer.
 */
export const CLIENT_LEFT = 499;

export function clientLeft(message = "The client closed the connection"): Answer {
  const headers = new Headers({ "Cache-Control": "no-store" });
  return {
    response: Response.json(
      { ok: false, refusal: "left", message },
      { status: CLIENT_LEFT, headers },
    ),
    late: false,
  };
}
