import { createHash, randomBytes } from "node:crypto";
import { refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";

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

type Aborted = { aborted: true };
type Work = (signal: AbortSignal) => Promise<Answer | Aborted>;

interface Answering {
  kind: "answering";
  connected: number;
  controller: AbortController;
  answer: Promise<Snapshot | Aborted>;
}

interface Answered {
  kind: "answered";
  reply: Snapshot;
  expires: number;
  timer: NodeJS.Timeout;
}

interface Submissions {
  salt: Buffer;
  entries: Map<string, Answering | Answered>;
  kept: number;
  bytes: number;
}

const KEY = Symbol.for("localcardboard.deckSubmissions");
type WithSubmissions = typeof globalThis & { [KEY]?: Submissions };

function submissions(): Submissions {
  const holder = globalThis as WithSubmissions;
  holder[KEY] ??= { salt: randomBytes(32), entries: new Map(), kept: 0, bytes: 0 };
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

function remove(state: Submissions, key: string, entry: Answered) {
  clearTimeout(entry.timer);
  state.entries.delete(key);
  state.kept--;
  state.bytes -= entry.reply.body.byteLength;
}

function keep(
  state: Submissions,
  key: string,
  reply: Snapshot,
  { repeatWindowMs = 2_000, maxReplyBytes = 16 * 1024 * 1024 }: RepeatLimits,
) {
  const size = reply.body.byteLength;
  if (reply.status === 503 || size > maxReplyBytes) return;
  for (const [oldKey, entry] of state.entries) {
    if (state.kept < MAX_ANSWERS && state.bytes + size <= maxReplyBytes) break;
    if (entry.kind === "answered") remove(state, oldKey, entry);
  }
  const kept: Answered = {
    kind: "answered",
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
  work: Work,
  signal: AbortSignal,
  limits: RepeatLimits,
): Promise<Snapshot | Aborted> {
  let reply: Snapshot;
  try {
    const answer = await work(signal);
    if ("aborted" in answer) return answer;
    const { response, late } = answer;
    const body = await response.arrayBuffer();
    reply = { status: response.status, headers: response.headers, body, late };
  } finally {
    // Reinsert in completion order so the oldest finished answer goes first.
    state.entries.delete(key);
  }
  keep(state, key, reply, limits);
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

export async function answerOnce(
  bytes: Uint8Array,
  signal: AbortSignal,
  work: Work,
  limits: RepeatLimits,
  onReuse?: () => void,
): Promise<Answer> {
  const state = submissions();
  const key = createHash("sha256").update(state.salt).update(bytes).digest("hex");
  for (;;) {
    let entry = state.entries.get(key);
    if (entry?.kind === "answered") {
      if (performance.now() < entry.expires) {
        onReuse?.();
        return respond(entry.reply, true);
      }
      remove(state, key, entry);
      entry = undefined;
    }
    const joined = entry !== undefined;
    if (!entry) {
      // A copy that already left starts no work, so it cannot hand a later copy its refusal.
      if (signal.aborted) {
        onReuse?.();
        return refuse({ refusal: "aborted", message: STOPPED });
      }
      const controller = new AbortController();
      entry = {
        kind: "answering",
        connected: 0,
        controller,
        // Register the first connection before work sees the signal.
        answer: Promise.resolve().then(() => run(state, key, work, controller.signal, limits)),
      };
      state.entries.set(key, entry);
    } else {
      onReuse?.();
    }
    const reply = await follow(entry, signal);
    if (!("aborted" in reply)) return respond(reply, joined);
    // The last connection left just before this copy joined. A copy still connected looks
    // again. It ends when it finds an answer or starts the work itself.
    if (!joined || signal.aborted) return refuse({ refusal: "aborted", message: STOPPED });
  }
}
