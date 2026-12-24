import { setTimeout as delay } from "node:timers/promises";
import { errorCode, isTimedOut, type Db } from "@/db/query";
import { errorMessage } from "@/lib/error-message";
import type { MoxfieldAnswer } from "@/lib/http-client/moxfield";
import {
  claimMoxfieldSlot,
  finishMoxfieldSlot,
  LEASE_MS,
  type SlotClaim,
  type SlotEnd,
} from "@/lib/moxfield/pace";

// Requests for the same deck share a queued or in-flight call. Moxfield answers
// no-store, so the gate drops the upstream reply as soon as the call ends.

const GAP_MS = 1_100;
const MAX_WAITING = 4;
const MAX_WAIT_MS = 5_000;
const TROUBLE_MS = 30_000;
const REFUSED_MS = 900_000;
const LEASE_POLL_MS = 100;
// A reservation outlasts its request and the gap after it only if the request starts soon after
// the claim (verify-invariants/smt/deck.py). So nothing is sent on a claim that took longer.
const MAX_CLAIM_MS = 1_500;
const SAVE_AGAIN_MS = 250;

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
  saves: Set<Promise<void>>;
  // Said in the log, until nothing is left to save.
  savesFail: boolean;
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
    saves: new Set(),
    savesFail: false,
  };
  return holder[KEY];
}

// @internal Tests start each case with an empty gate.
export function resetMoxfieldGate(): void {
  const holder = globalThis as WithGate;
  clearTimeout(holder[KEY]?.timer);
  delete holder[KEY];
}

/**
 * Waits until the end of every call so far is stored or over. A command calls it before it
 * closes its connection, or other processes would never hear of a pause.
 */
export async function moxfieldSaves(): Promise<void> {
  await Promise.all(theGate().saves);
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
    save(gate, db, lease, { gapMs: GAP_MS, pauseMs, reason });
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
    const now = performance.now();
    if (now >= deadline) return { kind: "busy" };
    const claim = await claimBefore(gate, db, Math.min(deadline, now + MAX_CLAIM_MS));
    if (!claim) continue;
    if (claim.ok) {
      if (drop.aborted) {
        save(gate, db, claim.lease, UNSENT);
        return { kind: "aborted" };
      }
      call.sent = true;
      return claim.lease;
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

const UNSENT: SlotEnd = { gapMs: 0, pauseMs: 0, reason: "unsent" };

// The claim, or undefined when Postgres didn't confirm one by `until`. statement_timeout covers
// neither a commit waiting for the disk nor a silent connection, so the wait has a timer of its
// own. A reservation that comes later is given back.
async function claimBefore(gate: Gate, db: Db, until: number): Promise<SlotClaim | undefined> {
  let late = false;
  let timer: NodeJS.Timeout | undefined;
  const timeUp = new Promise<undefined>((resolve) => {
    timer = setTimeout(
      () => {
        late = true;
        resolve(undefined);
      },
      Math.ceil(until - performance.now()),
    );
  });
  const claim = claimMoxfieldSlot(db, until).then(
    (claimed) => {
      if (!late && performance.now() < until) return claimed;
      if (claimed.ok) save(gate, db, claimed.lease, UNSENT);
      return undefined;
    },
    (error: unknown) => {
      if (late || isTimedOut(error)) return undefined;
      throw error;
    },
  );
  try {
    return await Promise.race([claim, timeUp]);
  } finally {
    clearTimeout(timer);
  }
}

// Stores how a call ended for other processes. No player waits for it: until it is stored, the
// reservation holds the others off.
function save(gate: Gate, db: Db, lease: string, end: SlotEnd): void {
  const saving = saveUntilStored(gate, db, lease, end).finally(() => {
    gate.saves.delete(saving);
    if (!gate.savesFail || gate.saves.size > 0) return;
    gate.savesFail = false;
    console.error("Moxfield pacing is up to date again");
  });
  gate.saves.add(saving);
}

// Tries again until it is stored, or its gap, its pause and its reservation are all over.
async function saveUntilStored(gate: Gate, db: Db, lease: string, end: SlotEnd): Promise<void> {
  const ended = performance.now();
  const left = (ms: number) => Math.max(0, ended + ms - performance.now());
  do {
    const [gapMs, pauseMs] = [left(end.gapMs), left(end.pauseMs)];
    try {
      return await finishMoxfieldSlot(db, lease, { ...end, gapMs, pauseMs });
    } catch (error) {
      if (!gate.savesFail) {
        console.error(`Moxfield pacing can't be saved yet (${errorCode(error) ?? "failed"})`);
      }
      gate.savesFail = true;
    }
    await delay(SAVE_AGAIN_MS);
  } while (left(Math.max(end.gapMs, end.pauseMs, LEASE_MS)) > 0);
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
