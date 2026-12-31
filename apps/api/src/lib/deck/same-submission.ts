import { createHash, randomBytes } from "node:crypto";
import { clientLeft, refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";
import type { Claim, SubmissionAttempt } from "./submission-claims";

const MAX_ANSWERS = 64;
const STOPPED = "The check was stopped";

export interface RepeatLimits {
  repeatWindowMs?: number;
  maxReplyBytes?: number;
}

// The body stays plain. Next.js drops a route's Content-Encoding header and compresses every
// reply itself, so one compressed here would reach clients compressed twice.
interface Snapshot {
  status: number;
  headers: Headers;
  body: Uint8Array<ArrayBuffer>;
  late: boolean;
}

export interface DirectReply {
  status?: number;
  headers?: HeadersInit;
  bodyBytes: Uint8Array;
  late: boolean;
}

/** A JSON reply written out once, for `answerOnce` to keep and send without reading it back. */
export function jsonReply(
  value: unknown,
  { status = 200, headers: given }: { status?: number; headers?: HeadersInit } = {},
  late = false,
): DirectReply {
  const headers = new Headers(given);
  if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return { status, headers, bodyBytes: Buffer.from(JSON.stringify(value), "utf8"), late };
}

// The work stopped before it started. `refused` answers the request whose own submission
// ID could not start it, and each copy of that attempt. Other copies that joined look again.
type Stopped = { aborted: true } | { refused: () => Answer };
type Work = (
  signal: AbortSignal,
  attempt?: SharedAttempt,
) => Promise<Answer | DirectReply | Stopped>;

/** An attempt as its copies in this process share it, with one claim for them all. */
export interface SharedAttempt extends SubmissionAttempt {
  copies: number;
  // Whether anything started under the claim, or it recorded the ID for another's answer.
  started: boolean;
}

// The submission IDs sharing one answer. An ID that joined maps to the claim recording it,
// and its copies wait for that claim too. The ID that starts the work claims within it.
type Ids = Map<string, { attempt: SharedAttempt; claim: Promise<Claim> } | undefined>;

interface Answering {
  kind: "answering";
  // The attempt that started the work.
  starter?: SharedAttempt;
  ids: Ids;
  connected: number;
  controller: AbortController;
  answer: Promise<Snapshot | Stopped>;
}

interface Answered {
  kind: "answered";
  ids: Ids;
  reply: Snapshot;
  expires: number;
  timer: NodeJS.Timeout;
}

interface Submissions {
  salt: Buffer;
  entries: Map<string, Answering | Answered>;
  // Each submission ID sent with a body in entries, and that body's key.
  ids: Map<string, string>;
  attempts: Map<string, SharedAttempt>;
  kept: number;
  bytes: number;
}

const KEY = Symbol.for("localcardboard.deckSubmissions");
type WithSubmissions = typeof globalThis & { [KEY]?: Submissions };

function submissions(): Submissions {
  const holder = globalThis as WithSubmissions;
  holder[KEY] ??= {
    salt: randomBytes(32),
    entries: new Map(),
    ids: new Map(),
    attempts: new Map(),
    kept: 0,
    bytes: 0,
  };
  return holder[KEY];
}

// @internal Tests change the stock and the stand-in between cases.
export function resetDeckSubmissions(): void {
  const holder = globalThis as WithSubmissions;
  for (const entry of holder[KEY]?.entries.values() ?? []) {
    if (entry.kind === "answered") clearTimeout(entry.timer);
  }
  delete holder[KEY];
}

// @internal Tests check that nothing is held after the window.
export function keptDeckSubmissions(): { answers: number; bytes: number } {
  const state = (globalThis as WithSubmissions)[KEY];
  return { answers: state?.kept ?? 0, bytes: state?.bytes ?? 0 };
}

/** Whether this process is answering a submission with this ID, or still holds its reply. */
export function isKnownSubmission(id: string): boolean {
  return submissions().ids.has(id);
}

function forget(state: Submissions, ids: Ids) {
  for (const id of ids.keys()) state.ids.delete(id);
  ids.clear();
}

function remove(state: Submissions, key: string, entry: Answered) {
  forget(state, entry.ids);
  clearTimeout(entry.timer);
  state.entries.delete(key);
  state.kept--;
  state.bytes -= entry.reply.body.byteLength;
}

function keep(
  state: Submissions,
  key: string,
  ids: Ids,
  reply: Snapshot,
  { repeatWindowMs = 2_000, maxReplyBytes = 16 * 1024 * 1024 }: RepeatLimits,
) {
  const size = reply.body.byteLength;
  if (reply.status === 503 || size > maxReplyBytes) return forget(state, ids);
  for (const [oldKey, entry] of state.entries) {
    if (state.kept < MAX_ANSWERS && state.bytes + size <= maxReplyBytes) break;
    if (entry.kind === "answered") remove(state, oldKey, entry);
  }
  const kept: Answered = {
    kind: "answered",
    ids,
    reply,
    expires: performance.now() + repeatWindowMs,
    timer: setTimeout(() => remove(state, key, kept), repeatWindowMs).unref(),
  };
  state.entries.set(key, kept);
  state.kept++;
  state.bytes += size;
}

function detachBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

async function run(
  state: Submissions,
  key: string,
  ids: Ids,
  attempt: SharedAttempt | undefined,
  work: () => ReturnType<Work>,
  limits: RepeatLimits,
): Promise<Snapshot | Stopped> {
  let reply: Snapshot | undefined;
  try {
    const answer = await work();
    // Give back an unused claim before anyone looks again. A copy that still needs it claims anew.
    if (attempt && !attempt.started) await attempt.release();
    if ("bodyBytes" in answer) {
      const headers = new Headers(answer.headers);
      const body = detachBytes(answer.bodyBytes);
      reply = { status: answer.status ?? 200, headers, body, late: answer.late };
    } else if ("response" in answer) {
      const { response, late } = answer;
      const body = new Uint8Array(await response.arrayBuffer());
      reply = { status: response.status, headers: response.headers, body, late };
    } else {
      return answer;
    }
  } finally {
    // Reinsert in completion order so the oldest finished answer goes first.
    state.entries.delete(key);
    if (!reply) forget(state, ids);
  }
  keep(state, key, ids, reply, limits);
  return reply;
}

async function follow(entry: Answering, signal: AbortSignal) {
  const leave = () => {
    if (--entry.connected === 0) entry.controller.abort();
  };
  entry.connected++;
  if (signal.aborted) leave();
  else signal.addEventListener("abort", leave, { once: true });
  try {
    return await entry.answer;
  } finally {
    signal.removeEventListener("abort", leave);
  }
}

function respond({ body, status, headers, late }: Snapshot, repeat: boolean): Answer {
  return {
    response: new Response(body, { status, headers }),
    late,
    ...(repeat && { repeat: true }),
  };
}

interface Arrival {
  submission?: SubmissionAttempt;
  // Called when this request needs no check place of its own.
  onReuse?: () => void;
}

/**
 * Answers a body once for all its copies. Those of one attempt share its claim, so none is
 * refused for a claim another one holds. The last to leave gives back a claim under which
 * nothing started.
 */
export async function answerOnce(
  bytes: Uint8Array,
  signal: AbortSignal,
  work: Work,
  limits: RepeatLimits,
  { submission, onReuse }: Arrival = {},
): Promise<Answer> {
  const state = submissions();
  if (!submission) return answerShared(state, bytes, signal, work, limits, { onReuse });
  const name = `${submission.id} ${submission.recovery}`;
  const attempt = state.attempts.get(name) ?? { ...submission, copies: 0, started: false };
  state.attempts.set(name, attempt);
  attempt.copies++;
  try {
    return await answerShared(state, bytes, signal, work, limits, { attempt, onReuse });
  } finally {
    if (--attempt.copies === 0) {
      state.attempts.delete(name);
      if (!attempt.started) await attempt.release();
    }
  }
}

async function answerShared(
  state: Submissions,
  bytes: Uint8Array,
  signal: AbortSignal,
  work: Work,
  limits: RepeatLimits,
  { attempt, onReuse }: { attempt?: SharedAttempt; onReuse?: () => void },
): Promise<Answer> {
  const key = createHash("sha256").update(state.salt).update(bytes).digest("hex");
  let recorded: Promise<Claim> | undefined;
  for (;;) {
    const sentWith = attempt && state.ids.get(attempt.id);
    if (sentWith !== undefined && sentWith !== key) {
      onReuse?.();
      const message = "This submission ID belongs to a different deck check: send a new ID";
      return refuse({ refusal: "bad-request", message });
    }
    let entry = state.entries.get(key);
    if (entry?.kind === "answered" && performance.now() >= entry.expires) {
      remove(state, key, entry);
      entry = undefined;
    }
    if (entry) onReuse?.();
    let recordsOwn = false;
    if (entry && attempt) {
      // Record a new ID before it shares another submission's answer, then look again.
      const { ids } = entry;
      const { id } = attempt;
      if (!ids.has(id)) {
        ids.set(id, { attempt, claim: attempt.claim() });
        state.ids.set(id, key);
      }
      const recording = ids.get(id);
      if (recording && recording.claim !== recorded) {
        recorded = recording.claim;
        if ((await recorded) !== "uncertain") continue;
        if (ids.get(id) === recording) {
          ids.delete(id);
          state.ids.delete(id);
        }
        return unrecorded();
      }
      recordsOwn = recording?.attempt === attempt;
    }
    // Sharing another submission's answer uses up the ID recorded for it, even if its
    // check fails.
    const share = () => {
      if (attempt && recordsOwn) attempt.started = true;
    };
    if (entry?.kind === "answered") {
      share();
      return respond(entry.reply, true);
    }
    const joined = entry !== undefined;
    if (!entry) {
      // A copy that already left starts no work, so it cannot hand a later copy its refusal.
      if (signal.aborted) {
        onReuse?.();
        return clientLeft(STOPPED);
      }
      const controller = new AbortController();
      const ids: Ids = new Map();
      if (attempt) {
        ids.set(attempt.id, undefined);
        state.ids.set(attempt.id, key);
      }
      entry = {
        kind: "answering",
        starter: attempt,
        ids,
        connected: 0,
        controller,
        // Register the first connection before work sees the signal.
        answer: Promise.resolve().then(() =>
          run(state, key, ids, attempt, () => work(controller.signal, attempt), limits),
        ),
      };
      state.entries.set(key, entry);
    }
    const reply = await follow(entry, signal).catch((error: unknown) => {
      share();
      throw error;
    });
    if ("status" in reply) {
      share();
      return respond(reply, joined);
    }
    // A copy of the refused attempt would be refused the same way, and only after waiting
    // for Postgres again if the claim went unconfirmed.
    if ("refused" in reply && (!joined || entry.starter === attempt)) {
      return reply.refused();
    }
    // The last connection left just before this copy joined. A copy still connected looks
    // again. It ends when it finds an answer or starts the work itself.
    if (signal.aborted) return clientLeft(STOPPED);
    if (!joined) return refuse({ refusal: "aborted", message: STOPPED });
  }
}

/** Refuses a submission Postgres could not record. Nothing started for it. */
export const unrecorded = () =>
  refuse({
    refusal: "unavailable",
    message: "Deck checks are unavailable right now. Try again later.",
  });
