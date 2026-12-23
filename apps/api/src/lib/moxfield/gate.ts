import { setTimeout as delay } from "node:timers/promises";
import type { Db } from "@/db/query";
import { errorMessage } from "@/lib/error-message";
import type { MoxfieldAnswer } from "@/lib/http-client/moxfield";
import { claimMoxfieldSlot, finishMoxfieldSlot } from "@/lib/moxfield/pace";

// Requests for the same deck share a queued or in-flight call. Moxfield answers
// no-store, so the gate drops the upstream reply as soon as the call ends.

const GAP_MS = 1_100;
const MAX_WAITING = 4;
const MAX_WAIT_MS = 5_000;
const TROUBLE_MS = 30_000;
const REFUSED_MS = 900_000;
const LEASE_POLL_MS = 100;

type StopAnswer = Extract<MoxfieldAnswer, { kind: "limited" | "refused" }>;

export type GateAnswer =
  | Exclude<MoxfieldAnswer, StopAnswer>
  | (StopAnswer & { waitMs: number })
  | { kind: "paused"; waitMs: number }
  | { kind: "busy" }
  | { kind: "aborted" };

// Whether the request went out. False only when nothing was sent for this caller. A call
// that throws leaves it unknown.
type Gated = GateAnswer & { sent: boolean };

interface Call {
  requests: number;
  sent: boolean;
  drop: AbortController;
}

interface Shared {
  call: Call;
  answer: Promise<GateAnswer>;
}

interface Gate {
  lastEndedAt: number;
  pausedUntil: number;
  running: boolean;
  waiting: (() => void)[];
  timer: NodeJS.Timeout | undefined;
  calls: Map<string, Shared>;
}

// On globalThis, so the dev server's reloaded modules and Next's bundles share one gate.
const KEY = Symbol.for("localcardboard.moxfield");
type WithGate = typeof globalThis & { [KEY]?: Gate };

function theGate(): Gate {
  const holder = globalThis as WithGate;
  holder[KEY] ??= {
    lastEndedAt: -Infinity,
    pausedUntil: -Infinity,
    running: false,
    waiting: [],
    timer: undefined,
    calls: new Map(),
  };
  return holder[KEY];
}

// @internal Tests start each case with an empty gate.
export function resetMoxfieldGate(): void {
  const holder = globalThis as WithGate;
  clearTimeout(holder[KEY]?.timer);
  delete holder[KEY];
}

export function callMoxfield(
  db: Db,
  publicId: string,
  send: () => Promise<MoxfieldAnswer>,
  signal?: AbortSignal,
): Promise<Gated> {
  if (signal?.aborted) return Promise.resolve({ kind: "aborted", sent: false });
  const gate = theGate();
  let shared = gate.calls.get(publicId);
  if (!shared) {
    const call: Call = { requests: 0, sent: false, drop: new AbortController() };
    const answer = run(gate, db, call, send).finally(() => forget(gate, publicId, call));
    shared = { call, answer };
    gate.calls.set(publicId, shared);
  }
  return follow(gate, publicId, shared, signal);
}

function forget(gate: Gate, publicId: string, call: Call): void {
  if (gate.calls.get(publicId)?.call === call) gate.calls.delete(publicId);
}

function follow(
  gate: Gate,
  publicId: string,
  { call, answer: shared }: Shared,
  signal: AbortSignal | undefined,
): Promise<Gated> {
  call.requests++;
  const answer = shared.then((answered) => ({ ...answered, sent: call.sent }));
  if (!signal) return answer;
  return new Promise((resolve, reject) => {
    const leave = () => {
      // The read is spent once sent, so its follower waits for the answer.
      if (call.sent) return;
      call.requests--;
      if (call.requests === 0 && !call.sent) {
        forget(gate, publicId, call);
        call.drop.abort();
      }
      resolve({ kind: "aborted", sent: false });
    };
    signal.addEventListener("abort", leave, { once: true });
    answer.then(
      (answered) => {
        signal.removeEventListener("abort", leave);
        resolve(answered);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", leave);
        reject(error);
      },
    );
  });
}

async function run(
  gate: Gate,
  db: Db,
  call: Call,
  send: () => Promise<MoxfieldAnswer>,
): Promise<GateAnswer> {
  const deadline = performance.now() + MAX_WAIT_MS;
  const paused = pausedAnswer(gate);
  if (paused) return paused;
  if (gate.waiting.length >= MAX_WAITING) return { kind: "busy" };
  const turn = await waitForTurn(gate, call.drop.signal, deadline);
  if (turn !== "go") return { kind: turn };
  try {
    const lease = await claimSlot(gate, db, call, deadline);
    if (typeof lease !== "string") return lease;
    let answer: MoxfieldAnswer;
    try {
      answer = await send();
    } catch (error) {
      answer = { kind: "trouble", problem: errorMessage(error) };
    }
    gate.lastEndedAt = performance.now();
    const pauseMs = pauseAfter(answer);
    if (pauseMs > 0) gate.pausedUntil = Math.max(gate.pausedUntil, gate.lastEndedAt + pauseMs);
    const reason = answer.kind === "trouble" ? `trouble: ${answer.problem}` : answer.kind;
    await finishMoxfieldSlot(db, lease, { gapMs: GAP_MS, pauseMs, reason });
    return answer.kind === "limited" || answer.kind === "refused"
      ? { ...answer, waitMs: pauseMs }
      : answer;
  } finally {
    gate.running = false;
    letNextIn(gate);
  }
}

async function claimSlot(
  gate: Gate,
  db: Db,
  call: Call,
  deadline: number,
): Promise<string | GateAnswer> {
  const drop = call.drop.signal;
  for (;;) {
    const paused = pausedAnswer(gate);
    if (paused) return paused;
    if (drop.aborted) return { kind: "aborted" };
    const claim = await claimMoxfieldSlot(db);
    if (claim.ok) {
      if (!drop.aborted && performance.now() <= deadline) {
        call.sent = true;
        return claim.lease;
      }
      await finishMoxfieldSlot(db, claim.lease, { gapMs: 0, pauseMs: 0, reason: "unsent" });
      return { kind: drop.aborted ? "aborted" : "busy" };
    }
    if (claim.why === "paused") {
      gate.pausedUntil = Math.max(gate.pausedUntil, performance.now() + claim.waitMs);
      continue;
    }
    const waitMs = claim.why === "in-flight" ? Math.min(claim.waitMs, LEASE_POLL_MS) : claim.waitMs;
    if (performance.now() + waitMs > deadline) return { kind: "busy" };
    try {
      await delay(waitMs, undefined, { signal: drop });
    } catch {
      return { kind: "aborted" };
    }
  }
}

function waitForTurn(
  gate: Gate,
  drop: AbortSignal,
  deadline: number,
): Promise<"go" | "busy" | "aborted"> {
  return new Promise((resolve) => {
    if (drop.aborted) return resolve("aborted");
    const settle = (outcome: "go" | "busy" | "aborted") => {
      clearTimeout(timer);
      drop.removeEventListener("abort", onAbort);
      resolve(outcome);
    };
    const go = () => settle("go");
    const leave = (outcome: "busy" | "aborted") => {
      const place = gate.waiting.indexOf(go);
      if (place >= 0) gate.waiting.splice(place, 1);
      settle(outcome);
    };
    const onAbort = () => leave("aborted");
    const timer = setTimeout(() => leave("busy"), deadline - performance.now());
    drop.addEventListener("abort", onAbort, { once: true });
    gate.waiting.push(go);
    letNextIn(gate);
  });
}

function letNextIn(gate: Gate): void {
  if (gate.running || gate.timer || gate.waiting.length === 0) return;
  const waitMs = gate.lastEndedAt + GAP_MS - performance.now();
  if (waitMs > 0) {
    gate.timer = setTimeout(() => {
      gate.timer = undefined;
      letNextIn(gate);
    }, waitMs);
    return;
  }
  gate.running = true;
  gate.waiting.shift()!();
}

function pausedAnswer(gate: Gate): GateAnswer | undefined {
  const waitMs = gate.pausedUntil - performance.now();
  return waitMs > 0 ? { kind: "paused", waitMs: Math.ceil(waitMs) } : undefined;
}

function pauseAfter(answer: MoxfieldAnswer): number {
  switch (answer.kind) {
    case "limited":
      return Math.max(answer.retryAfterMs ?? 0, REFUSED_MS);
    case "refused":
      return REFUSED_MS;
    case "trouble":
      return TROUBLE_MS;
    default:
      return 0;
  }
}
