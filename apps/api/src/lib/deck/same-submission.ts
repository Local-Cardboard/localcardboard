import { createHash, randomBytes } from "node:crypto";
import { refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";
import type { Claim, SubmissionAttempt } from "./submission-claims";

const MAX_ANSWERS = 64;
const STOPPED = "The check was stopped";

export interface RepeatLimits {
  repeatWindowMs?: number;
  maxReplyBytes?: number;
}

interface Snapshot {
  status: number;
  headers: Headers;
  body: ArrayBuffer;
  late: boolean;
}

// The work stopped before it started. `refused` answers the request whose own submission
// ID could not start it, and each copy of that attempt. Other copies that joined look again.
type Stopped = { aborted: true } | { refused: () => Answer };
type Work = (signal: AbortSignal) => Promise<Answer | Stopped>;

// The submission IDs sharing one answer. An ID that joined maps to the claim recording it,
// and its copies wait for that claim too. The ID that starts the work claims within it.
type Ids = Map<string, Promise<Claim> | undefined>;

interface Answering {
  kind: "answering";
  // The attempt that started the work.
  starter?: SubmissionAttempt;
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
  kept: number;
  bytes: number;
}

const KEY = Symbol.for("localcardboard.deckSubmissions");
type WithSubmissions = typeof globalThis & { [KEY]?: Submissions };

function submissions(): Submissions {
  const holder = globalThis as WithSubmissions;
  holder[KEY] ??= { salt: randomBytes(32), entries: new Map(), ids: new Map(), kept: 0, bytes: 0 };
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

async function run(
  state: Submissions,
  key: string,
  ids: Ids,
  work: Work,
  signal: AbortSignal,
  limits: RepeatLimits,
): Promise<Snapshot | Stopped> {
  let reply: Snapshot | undefined;
  try {
    const answer = await work(signal);
    if (!("response" in answer)) return answer;
    const { response, late } = answer;
    const body = await response.arrayBuffer();
    reply = { status: response.status, headers: response.headers, body, late };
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

const isCopy = (starter?: SubmissionAttempt, copy?: SubmissionAttempt) =>
  starter !== undefined && starter.id === copy?.id && starter.recovery === copy.recovery;

interface Arrival {
  submission?: SubmissionAttempt;
  // Called when this request needs no check place of its own.
  onReuse?: () => void;
}

export async function answerOnce(
  bytes: Uint8Array,
  signal: AbortSignal,
  work: Work,
  limits: RepeatLimits,
  { submission, onReuse }: Arrival = {},
): Promise<Answer> {
  const state = submissions();
  const key = createHash("sha256").update(state.salt).update(bytes).digest("hex");
  let recorded: Promise<Claim> | undefined;
  for (;;) {
    const sentWith = submission && state.ids.get(submission.id);
    if (sentWith !== undefined && sentWith !== key) {
      onReuse?.();
      await submission?.release();
      const message = "This submission ID belongs to a different deck check: send a new ID";
      return refuse({ refusal: "bad-request", message });
    }
    let entry = state.entries.get(key);
    if (entry?.kind === "answered" && performance.now() >= entry.expires) {
      remove(state, key, entry);
      entry = undefined;
    }
    if (entry) onReuse?.();
    if (entry && submission) {
      // Record a new ID before it shares another submission's answer, then look again.
      const { ids } = entry;
      const { id } = submission;
      if (!ids.has(id)) {
        ids.set(id, submission.claim());
        state.ids.set(id, key);
      }
      const claim = ids.get(id);
      if (claim && claim !== recorded) {
        recorded = claim;
        if ((await claim) !== "uncertain") continue;
        if (ids.get(id) === claim) {
          ids.delete(id);
          state.ids.delete(id);
        }
        return unrecorded();
      }
    }
    if (entry?.kind === "answered") return respond(entry.reply, true);
    const joined = entry !== undefined;
    if (!entry) {
      // A copy that already left starts no work, so it cannot hand a later copy its refusal.
      if (signal.aborted) {
        onReuse?.();
        await submission?.release();
        return refuse({ refusal: "aborted", message: STOPPED });
      }
      const controller = new AbortController();
      const ids: Ids = new Map();
      if (submission) {
        ids.set(submission.id, undefined);
        state.ids.set(submission.id, key);
      }
      entry = {
        kind: "answering",
        starter: submission,
        ids,
        connected: 0,
        controller,
        // Register the first connection before work sees the signal.
        answer: Promise.resolve().then(() => run(state, key, ids, work, controller.signal, limits)),
      };
      state.entries.set(key, entry);
    }
    const reply = await follow(entry, signal);
    if ("status" in reply) return respond(reply, joined);
    // A copy of the refused attempt would be refused the same way, and only after waiting
    // for Postgres again if the claim went unconfirmed.
    if ("refused" in reply && (!joined || isCopy(entry.starter, submission))) {
      return reply.refused();
    }
    // The last connection left just before this copy joined. A copy still connected looks
    // again. It ends when it finds an answer or starts the work itself.
    if (!joined || signal.aborted) {
      await submission?.release();
      return refuse({ refusal: "aborted", message: STOPPED });
    }
  }
}

/** Refuses a submission Postgres could not record. Nothing started for it. */
export const unrecorded = () =>
  refuse({
    refusal: "unavailable",
    message: "Deck checks are unavailable right now. Try again later.",
  });
