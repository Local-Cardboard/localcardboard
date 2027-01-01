import { spawn, type ChildProcessByStdio } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { z } from "zod";
import {
  postWebhook,
  validateAlertUrl,
  waitAfterFailure,
  type WebhookNotice,
} from "@/lib/alert-webhook";
import { replaceFile } from "@/lib/stock-alert-file";

// Holds alerts.json and alerts.lock for operational watchdog alerts. Separate from
// /var/lib/lcb-stock so watchdog state never interferes with stock alert histories.
export const WATCHDOG_STATE_DIRECTORY = "/var/lib/lcb-watchdog";

export const STATE_CORRUPT_ALERT_UID = "ops:watchdog-state-corrupt";

const STATE_FILE = "alerts.json";
const LOCK_FILE = "alerts.lock";
const NO_RECEIVER_FILE = "no-receiver";
const MAX_CONCURRENT_SENDS = 8;
const PRUNE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const IN_FLIGHT_LEASE_MS = 30_000;
const MAX_CLOCK_BACKWARD_MS = 10 * 60_000;
const MAX_GAP_BACKWARD_MS = 5 * 60_000;
const DEFAULT_LOCK_WAIT_MS = 15_000;
const DEFAULT_DRAIN_BUDGET_MS = 20_000;

const isoTimestamp = z.string().refine((text) => !Number.isNaN(Date.parse(text)), "not a date");

const inFlightClaimSchema = z.object({
  token: z.string().min(1),
  target: z.enum(["alerting", "ok"]),
  claimedAt: isoTimestamp,
  expiresAt: isoTimestamp,
});

const watchdogAlertEntrySchema = z.object({
  active: z.boolean(),
  title: z.string(),
  message: z.string(),
  openedAt: isoTimestamp,
  resolvedAt: isoTimestamp.nullable(),
  failedAt: isoTimestamp.nullable().default(null),
  failedInvocationId: z.string().nullable().default(null),
  deliveredState: z.enum(["alerting", "ok"]).nullable(),
  deliveredAt: isoTimestamp.nullable().default(null),
  uncertainAlerting: z.boolean().default(false),
  triedAt: isoTimestamp.nullable(),
  failures: z.int().nonnegative(),
  updatedRev: z.int().nonnegative().default(0),
  inFlight: inFlightClaimSchema.nullable().default(null),
});

const watchdogStateSchema = z.object({
  version: z.literal(1),
  rev: z.int().nonnegative().default(0),
  knownTimers: z.array(z.string()).default([]),
  retiredTimers: z.array(z.string()).default([]),
  alerts: z.record(z.string(), watchdogAlertEntrySchema),
});

export type InFlightClaim = z.infer<typeof inFlightClaimSchema>;
export type WatchdogAlertEntry = z.infer<typeof watchdogAlertEntrySchema>;
type WatchdogState = z.infer<typeof watchdogStateSchema>;

export interface ActiveAlertInput {
  alert_uid: string;
  title: string;
  message: string;
  failedAt?: string | null;
  failedInvocationId?: string | null;
}

export interface AlertScope {
  /**
   * Prefixes (or exact UIDs) owned by a completed check. Any active entry whose alert_uid
   * starts with one of these prefixes and is absent from `active` transitions to resolved,
   * unless preserved by `preserveUids` or newer than `observedBeforeRev` / `observedAt`.
   */
  managedPrefixes: readonly string[];
  active: readonly ActiveAlertInput[];
  preserveUids?: ReadonlySet<string>;
  observedBeforeRev?: number;
  observedAt?: Date;
}

export interface StateLockOptions {
  maxWaitMs?: number;
}

export interface ReconcileOptions {
  lock?: StateLockOptions;
  addKnownTimers?: readonly string[];
  retireTimers?: readonly string[];
  restoreTimers?: readonly string[];
}

export interface WatchdogSnapshot {
  rev: number;
  knownTimers: readonly string[];
  retiredTimers: readonly string[];
  alerts: Readonly<Record<string, WatchdogAlertEntry>>;
  repairedCorrupt: boolean;
}

export interface DrainOptions {
  directory: string;
  url: string | undefined;
  /** Live clock sampled inside each claim/commit step. Defaults to `() => new Date()`. */
  clock?: () => Date;
  /** Fixed timestamp shorthand for deterministic tests when `clock` is omitted. */
  now?: Date;
  send?: typeof fetch;
  filterUids?: ReadonlySet<string>;
  budgetMs?: number;
  lock?: StateLockOptions;
}

export interface DrainResult {
  validUrl: boolean;
  attempted: number;
  delivered: number;
  failed: number;
  budgetExhausted: boolean;
}

function emptyState(): WatchdogState {
  return { version: 1, rev: 0, knownTimers: [], retiredTimers: [], alerts: {} };
}

function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function resolveClock(clock?: () => Date, now?: Date): () => Date {
  if (clock) return clock;
  if (now) return () => now;
  return () => new Date();
}

// Kernel-managed advisory file lock via flock(2) held by a single /bin/sh process on fd 9
// (brace group `{ IFS= read -r _ || :; }` runs in the same shell process with NO subshell!).
// Never unlinks alerts.lock (preventing unlink/recreate TOCTOU). Automatically released by the
// kernel when this process or the helper PID exits (even on SIGKILL while stdin stays open).
type FlockHolder = ChildProcessByStdio<Writable, Readable, Readable>;

function acquireKernelLock(lockPath: string, maxWaitMs: number): Promise<FlockHolder> {
  const waitSeconds = Math.max(0.05, maxWaitMs / 1000).toFixed(3);
  return new Promise((resolve, reject) => {
    const child = spawn(
      "/bin/sh",
      [
        "-c",
        'exec 9>>"$1" && flock -x -w "$2" 9 && printf "ok\\n" && { IFS= read -r _ || :; }',
        "lcb-watchdog-lock",
        lockPath,
        waitSeconds,
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );

    let settled = false;
    let stdout = "";
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (error) {
        try {
          child.stdin.end();
        } catch {
          // Ignore broken pipe.
        }
        reject(error);
      } else {
        resolve(child);
      }
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.includes("ok\n")) finish();
    });
    child.on("error", () => finish(new Error("Failed to acquire watchdog state lock")));
    child.on("exit", () => finish(new Error("Timed out waiting for watchdog state lock")));
  });
}

function releaseKernelLock(holder: FlockHolder): Promise<void> {
  if (holder.exitCode !== null || holder.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const fallback = setTimeout(() => {
      try {
        holder.kill("SIGKILL");
      } catch {
        // Already exited.
      }
    }, 1_000);
    fallback.unref();
    holder.once("exit", () => {
      clearTimeout(fallback);
      resolve();
    });
    try {
      holder.stdin.end();
    } catch {
      try {
        holder.kill("SIGKILL");
      } catch {
        clearTimeout(fallback);
        resolve();
      }
    }
  });
}

async function withStateLock<T>(
  directory: string,
  work: () => T,
  options: StateLockOptions = {},
): Promise<T> {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lockPath = join(directory, LOCK_FILE);
  // Pre-create with 0600 permissions; never unlink alerts.lock while active.
  closeSync(openSync(lockPath, "a", 0o600));
  const holder = await acquireKernelLock(lockPath, options.maxWaitMs ?? DEFAULT_LOCK_WAIT_MS);
  try {
    return work();
  } finally {
    await releaseKernelLock(holder);
  }
}

interface LoadedState {
  state: WatchdogState;
  repairedCorrupt: boolean;
}

// Preserves the corrupt file via hard link (or copy fallback) WITHOUT removing alerts.json,
// so if atomic replaceFile() fails (e.g. ENOSPC or crash), the original corrupt alerts.json
// stays in place on disk and the next run still detects corruption!
function backupCorruptStateInPlace(directory: string, statePath: string): void {
  const backupPath = join(
    directory,
    `${STATE_FILE}.corrupt.${Date.now()}.${randomUUID().slice(0, 8)}`,
  );
  try {
    linkSync(statePath, backupPath);
  } catch (error) {
    if (
      isErrno(error, "EXDEV") ||
      isErrno(error, "EPERM") ||
      isErrno(error, "EOPNOTSUPP") ||
      isErrno(error, "EEXIST")
    ) {
      copyFileSync(statePath, backupPath);
      return;
    }
    throw error;
  }
}

// Distinguishes ENOENT (clean fresh state), corrupt JSON/schema (preserve copy + repair
// atomically + raise integrity alert), and OS/filesystem I/O errors (re-throw so transient
// EACCES/EIO never overwrites alerts.json with empty state).
function loadStateUnlocked(directory: string, nowIso?: string): LoadedState {
  const path = join(directory, STATE_FILE);
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if (isErrno(error, "ENOENT")) return { state: emptyState(), repairedCorrupt: false };
    throw error;
  }

  try {
    const parsed = watchdogStateSchema.parse(JSON.parse(raw));
    return { state: parsed, repairedCorrupt: false };
  } catch {
    console.error("Watchdog state file is corrupt; preserving backup and repairing.");
    backupCorruptStateInPlace(directory, path);
    const fresh = emptyState();
    const openedAt = nowIso ?? new Date().toISOString();
    applyActive(
      fresh,
      {
        alert_uid: STATE_CORRUPT_ALERT_UID,
        title: "Watchdog alert state was corrupt and reset",
        message:
          "The watchdog state file was unreadable and was backed up so monitoring could continue.",
      },
      openedAt,
    );
    return { state: fresh, repairedCorrupt: true };
  }
}

function saveStateUnlocked(directory: string, state: WatchdogState): void {
  const path = join(directory, STATE_FILE);
  replaceFile(path, JSON.stringify(state, null, 2) + "\n");
}

function settlementTimeMs(entry: WatchdogAlertEntry): number {
  const times = [entry.resolvedAt, entry.deliveredAt, entry.triedAt, entry.openedAt]
    .filter((value): value is string => value !== null)
    .map((value) => Date.parse(value))
    .filter((ms) => !Number.isNaN(ms));
  return times.length > 0 ? Math.max(...times) : NaN;
}

function isClaimActive(claim: InFlightClaim | null, nowMs: number): boolean {
  if (!claim) return false;
  const claimedMs = Date.parse(claim.claimedAt);
  const expiresMs = Date.parse(claim.expiresAt);
  if (Number.isNaN(claimedMs) || Number.isNaN(expiresMs)) return false;
  // Recover if the system clock jumped backwards by more than 10 minutes.
  if (claimedMs - nowMs > MAX_CLOCK_BACKWARD_MS) return false;
  return nowMs < expiresMs;
}

const DEFINITE_NON_ACCEPTANCE_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
]);

const DEFINITE_TLS_PREFIXES = ["CERT_", "ERR_TLS_", "DEPTH_ZERO_", "SELF_SIGNED_", "UNABLE_TO_"];

function isDefiniteNonAcceptance(problem: string): boolean {
  if (DEFINITE_NON_ACCEPTANCE_CODES.has(problem)) return true;
  if (DEFINITE_TLS_PREFIXES.some((prefix) => problem.startsWith(prefix))) return true;
  return /^HTTP 4\d\d$/.test(problem);
}

function laterIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (Number.isNaN(aMs)) return b;
  if (Number.isNaN(bMs)) return a;
  return bMs > aMs ? b : a;
}

function latestRefIso(entry: WatchdogAlertEntry): string | null {
  return laterIso(laterIso(entry.deliveredAt, entry.triedAt), entry.inFlight?.claimedAt ?? null);
}

function pruneSettled(state: WatchdogState, now: Date): boolean {
  let changed = false;
  const nowMs = now.getTime();
  for (const [uid, entry] of Object.entries(state.alerts)) {
    // Clear expired in-flight leases so interrupted sends never make settled entries unprunable,
    // while preserving the abandoned claim timestamp and uncertainty for interrupted alerting sends.
    if (entry.inFlight && !isClaimActive(entry.inFlight, nowMs)) {
      const nextTriedAt = laterIso(entry.triedAt, entry.inFlight.claimedAt);
      const nextUncertainAlerting =
        entry.uncertainAlerting ||
        (entry.inFlight.target === "alerting" && entry.deliveredState !== "alerting");
      state.alerts[uid] = {
        ...entry,
        triedAt: nextTriedAt,
        uncertainAlerting: nextUncertainAlerting,
        inFlight: null,
      };
      changed = true;
    }
    const current = state.alerts[uid]!;
    if (
      current.active ||
      current.deliveredState === "alerting" ||
      current.uncertainAlerting ||
      current.inFlight !== null
    ) {
      continue;
    }
    const settledAt = settlementTimeMs(current);
    if (!Number.isNaN(settledAt) && nowMs - settledAt > PRUNE_AFTER_MS) {
      delete state.alerts[uid];
      changed = true;
    }
  }
  return changed;
}

function bumpRev(state: WatchdogState): number {
  state.rev += 1;
  return state.rev;
}

function applyActive(
  state: WatchdogState,
  input: ActiveAlertInput,
  nowIso: string,
  forceBumpRev = false,
): boolean {
  const inputFailedAt = input.failedAt === undefined ? undefined : (input.failedAt ?? null);
  const inputFailedInvocationId =
    input.failedInvocationId === undefined ? undefined : input.failedInvocationId || null;

  const existing = state.alerts[input.alert_uid];
  if (!existing) {
    const rev = bumpRev(state);
    state.alerts[input.alert_uid] = {
      active: true,
      title: input.title,
      message: input.message,
      openedAt: nowIso,
      resolvedAt: null,
      failedAt: inputFailedAt ?? null,
      failedInvocationId: inputFailedInvocationId ?? null,
      deliveredState: null,
      deliveredAt: null,
      uncertainAlerting: false,
      triedAt: null,
      failures: 0,
      updatedRev: rev,
      inFlight: null,
    };
    return true;
  }

  if (!existing.active) {
    // Transition inactive -> active. Keep openedAt if Grafana still considers it open.
    const stillOpenAtReceiver = existing.deliveredState === "alerting";
    const rev = bumpRev(state);
    state.alerts[input.alert_uid] = {
      ...existing,
      active: true,
      title: input.title,
      message: input.message,
      openedAt: stillOpenAtReceiver ? existing.openedAt : nowIso,
      resolvedAt: null,
      failedAt: inputFailedAt ?? null,
      failedInvocationId: inputFailedInvocationId ?? null,
      failures: 0,
      updatedRev: rev,
    };
    return true;
  }

  const nextFailedAt = inputFailedAt !== undefined ? inputFailedAt : existing.failedAt;
  const nextFailedInvocationId =
    inputFailedInvocationId !== undefined ? inputFailedInvocationId : existing.failedInvocationId;

  if (
    forceBumpRev ||
    existing.title !== input.title ||
    existing.message !== input.message ||
    existing.failedAt !== nextFailedAt ||
    existing.failedInvocationId !== nextFailedInvocationId
  ) {
    const rev = bumpRev(state);
    state.alerts[input.alert_uid] = {
      ...existing,
      title: input.title,
      message: input.message,
      failedAt: nextFailedAt,
      failedInvocationId: nextFailedInvocationId,
      updatedRev: rev,
    };
    return true;
  }

  return false;
}

function applyResolved(state: WatchdogState, uid: string, nowIso: string): boolean {
  const existing = state.alerts[uid];
  if (!existing || !existing.active) return false;
  const rev = bumpRev(state);
  const openedMs = Date.parse(existing.openedAt);
  const nowMs = Date.parse(nowIso);
  const resolvedAt = !Number.isNaN(openedMs) && nowMs < openedMs ? existing.openedAt : nowIso;
  state.alerts[uid] = {
    ...existing,
    active: false,
    resolvedAt,
    failures: 0,
    updatedRev: rev,
  };
  return true;
}

function matchesPrefix(uid: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => uid.startsWith(prefix));
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function updateTimerLists(
  state: WatchdogState,
  addKnown: readonly string[] | undefined,
  retire: readonly string[] | undefined,
  restore: readonly string[] | undefined,
): boolean {
  if (!addKnown?.length && !retire?.length && !restore?.length) return false;

  const restored = new Set(restore ?? []);
  const nextRetiredSet = new Set(state.retiredTimers.filter((timer) => !restored.has(timer)));
  for (const timer of retire ?? []) {
    if (!restored.has(timer)) nextRetiredSet.add(timer);
  }
  const nextRetired = [...nextRetiredSet].toSorted();

  // Never add or keep a retired timer in knownTimers; restoring re-adds it to knownTimers
  // so absent timers with no independent discovery source immediately resume monitoring.
  const nextKnownSet = new Set(state.knownTimers.filter((timer) => !nextRetiredSet.has(timer)));
  for (const timer of addKnown ?? []) {
    if (!nextRetiredSet.has(timer)) nextKnownSet.add(timer);
  }
  for (const timer of restored) {
    nextKnownSet.add(timer);
  }
  const nextKnown = [...nextKnownSet].toSorted();

  const retiredChanged = !arraysEqual(nextRetired, state.retiredTimers);
  const knownChanged = !arraysEqual(nextKnown, state.knownTimers);
  if (!retiredChanged && !knownChanged) return false;

  state.retiredTimers = nextRetired;
  state.knownTimers = nextKnown;
  if (retiredChanged || (restored.size > 0 && knownChanged)) bumpRev(state);
  return true;
}

/**
 * Captures the current revision, known timers, retired timers, and active alerts before checks
 * begin. If alerts.json is corrupt, backs it up in place and atomically repairs it on disk.
 */
export async function snapshotWatchdogState(
  directory: string,
  now: Date,
  lock?: StateLockOptions,
): Promise<WatchdogSnapshot> {
  const nowIso = now.toISOString();
  return withStateLock(
    directory,
    () => {
      const { state, repairedCorrupt } = loadStateUnlocked(directory, nowIso);
      const pruned = pruneSettled(state, now);
      if (repairedCorrupt || pruned) saveStateUnlocked(directory, state);
      return {
        rev: state.rev,
        knownTimers: [...state.knownTimers],
        retiredTimers: [...state.retiredTimers],
        alerts: structuredClone(state.alerts),
        repairedCorrupt,
      };
    },
    lock,
  );
}

/**
 * Explicitly retires a monitored timer: persists it in `retiredTimers`, removes it from
 * `knownTimers`, bumps `rev`, and resolves any active `ops:timer-stale:<timer>` alert so
 * subsequent or overlapping watchdog passes do not re-discover or reopen it.
 */
export async function retireWatchdogTimer(
  directory: string,
  timerUnit: string,
  now: Date,
  lock?: StateLockOptions,
): Promise<boolean> {
  const nowIso = now.toISOString();
  return withStateLock(
    directory,
    () => {
      const { state, repairedCorrupt } = loadStateUnlocked(directory, nowIso);
      const updatedLists = updateTimerLists(state, undefined, [timerUnit], undefined);
      const resolvedAlert = applyResolved(state, `ops:timer-stale:${timerUnit}`, nowIso);
      const pruned = pruneSettled(state, now);
      if (repairedCorrupt || updatedLists || resolvedAlert || pruned) {
        saveStateUnlocked(directory, state);
      }
      return updatedLists || resolvedAlert;
    },
    lock,
  );
}

/** Removes a timer from `retiredTimers` so future watchdog passes resume monitoring it. */
export async function restoreWatchdogTimer(
  directory: string,
  timerUnit: string,
  now: Date,
  lock?: StateLockOptions,
): Promise<boolean> {
  const nowIso = now.toISOString();
  return withStateLock(
    directory,
    () => {
      const { state, repairedCorrupt } = loadStateUnlocked(directory, nowIso);
      const updatedLists = updateTimerLists(state, undefined, undefined, [timerUnit]);
      const pruned = pruneSettled(state, now);
      if (repairedCorrupt || updatedLists || pruned) {
        saveStateUnlocked(directory, state);
      }
      return updatedLists;
    },
    lock,
  );
}

/** Opens or refreshes a single operational alert without touching other tracked alerts. */
export async function openWatchdogAlert(
  directory: string,
  alert: ActiveAlertInput,
  now: Date,
  lock?: StateLockOptions,
): Promise<void> {
  const nowIso = now.toISOString();
  await withStateLock(
    directory,
    () => {
      const { state, repairedCorrupt } = loadStateUnlocked(directory, nowIso);
      // Always bump updatedRev on an explicit event-driven alert so a concurrent stale watchdog
      // snapshot can never resolve a repeat failure with identical title/message.
      const updated = applyActive(state, alert, nowIso, true);
      const pruned = pruneSettled(state, now);
      if (repairedCorrupt || updated || pruned) saveStateUnlocked(directory, state);
    },
    lock,
  );
}

/**
 * Reconciles one or more completed watchdog check scopes into `<directory>/alerts.json`.
 * Only prefixes listed in `managedPrefixes` auto-resolve when absent from `active`, and any
 * entry modified after a scope's `observedBeforeRev` (or listed in `preserveUids`) is protected.
 * Any timer listed in on-disk `retiredTimers` is ignored so stale overlapping passes cannot
 * resurrect retired timers.
 */
export async function reconcileWatchdogState(
  directory: string,
  scopes: readonly AlertScope[],
  now: Date,
  options: ReconcileOptions | StateLockOptions = {},
): Promise<void> {
  const opts: ReconcileOptions =
    "maxWaitMs" in options ? { lock: options } : (options as ReconcileOptions);
  const nowIso = now.toISOString();
  await withStateLock(
    directory,
    () => {
      const { state, repairedCorrupt } = loadStateUnlocked(directory, nowIso);
      let changed = repairedCorrupt;

      if (updateTimerLists(state, opts.addKnownTimers, opts.retireTimers, opts.restoreTimers)) {
        changed = true;
      }

      const retiredSet = new Set(state.retiredTimers);
      const activeUids = new Set<string>();
      for (const scope of scopes) {
        for (const alert of scope.active) {
          if (alert.alert_uid.startsWith("ops:timer-stale:")) {
            const timer = alert.alert_uid.slice("ops:timer-stale:".length);
            if (retiredSet.has(timer)) continue;
          }
          const existing = state.alerts[alert.alert_uid];
          if (
            existing &&
            scope.observedBeforeRev !== undefined &&
            existing.updatedRev > scope.observedBeforeRev
          ) {
            continue;
          }
          activeUids.add(alert.alert_uid);
          if (applyActive(state, alert, nowIso)) changed = true;
        }
      }

      for (const scope of scopes) {
        if (scope.managedPrefixes.length === 0) continue;
        const observedAtMs = scope.observedAt?.getTime();
        for (const [uid, entry] of Object.entries(state.alerts)) {
          if (!entry.active || activeUids.has(uid)) continue;
          if (!matchesPrefix(uid, scope.managedPrefixes)) continue;
          if (scope.preserveUids?.has(uid)) continue;
          if (scope.observedBeforeRev !== undefined && entry.updatedRev > scope.observedBeforeRev) {
            continue;
          }
          if (observedAtMs !== undefined && Date.parse(entry.openedAt) > observedAtMs) {
            continue;
          }
          if (applyResolved(state, uid, nowIso)) changed = true;
        }
      }

      for (const retired of retiredSet) {
        if (applyResolved(state, `ops:timer-stale:${retired}`, nowIso)) changed = true;
      }

      if (pruneSettled(state, now)) changed = true;
      if (changed) saveStateUnlocked(directory, state);
    },
    opts.lock,
  );
}

function wantedState(entry: WatchdogAlertEntry): "alerting" | "ok" | null {
  if (entry.active) return entry.deliveredState === "alerting" ? null : "alerting";
  // Send "ok" when alerting was accepted OR had an uncertain outcome (timeout, mid-flight reset,
  // HTTP 5xx, or worker crash before commit), while never sending an orphan "ok" for alerts that
  // definitely never reached the receiver.
  return entry.deliveredState === "alerting" || entry.uncertainAlerting ? "ok" : null;
}

function canAttemptNow(entry: WatchdogAlertEntry, nowMs: number): boolean {
  if (isClaimActive(entry.inFlight, nowMs)) return false;
  const refIso = entry.failures > 0 ? entry.triedAt : latestRefIso(entry);
  if (!refIso) return true;
  const refMs = Date.parse(refIso);
  if (Number.isNaN(refMs)) return true;
  const elapsedMs = nowMs - refMs;
  const requiredGapMs = waitAfterFailure(entry.failures);
  if (elapsedMs >= requiredGapMs) return true;
  // Only bypass the gap on a large clock step backward (> 5m), not minor inter-process skew.
  return -elapsedMs > MAX_GAP_BACKWARD_MS;
}

function noticeForEntry(
  alert_uid: string,
  entry: WatchdogAlertEntry,
  target: "alerting" | "ok",
  nowIso: string,
): WebhookNotice {
  if (target === "alerting") {
    const trimmed = entry.message.trim();
    const body =
      trimmed.length === 0
        ? `Open since ${entry.openedAt}.`
        : `${trimmed.endsWith(".") ? trimmed : `${trimmed}.`} Open since ${entry.openedAt}.`;
    return { alert_uid, title: entry.title, state: "alerting", message: body };
  }
  return {
    alert_uid,
    title: `Cleared: ${entry.title}`,
    state: "ok",
    message: `Open from ${entry.openedAt} to ${entry.resolvedAt ?? nowIso}.`,
  };
}

interface PendingDelivery {
  alert_uid: string;
  token: string;
  target: "alerting" | "ok";
  notice: WebhookNotice;
  priorUncertainAlerting: boolean;
}

interface DeliveryOutcome {
  item: PendingDelivery;
  problem: string | undefined;
  finishedAt: Date;
}

function hasRemainingDueUnlocked(
  state: WatchdogState,
  nowMs: number,
  attemptedUids: ReadonlySet<string>,
  filterUids?: ReadonlySet<string>,
): boolean {
  for (const [uid, entry] of Object.entries(state.alerts)) {
    if (attemptedUids.has(uid)) continue;
    if (filterUids && !filterUids.has(uid)) continue;
    if (wantedState(entry) && canAttemptNow(entry, nowMs)) return true;
  }
  return false;
}

function claimDueUnlocked(
  state: WatchdogState,
  limit: number,
  claimNow: Date,
  attemptedUids: Set<string>,
  filterUids?: ReadonlySet<string>,
): PendingDelivery[] {
  const claimed: PendingDelivery[] = [];
  if (limit <= 0) return claimed;
  const nowMs = claimNow.getTime();
  const nowIso = claimNow.toISOString();
  const expiresIso = new Date(nowMs + IN_FLIGHT_LEASE_MS).toISOString();

  for (const [uid, entry] of Object.entries(state.alerts)) {
    if (claimed.length >= limit) break;
    if (attemptedUids.has(uid)) continue;
    if (filterUids && !filterUids.has(uid)) continue;
    const target = wantedState(entry);
    if (!target) continue;
    if (!canAttemptNow(entry, nowMs)) continue;

    const token = randomUUID();
    const notice = noticeForEntry(uid, entry, target, nowIso);
    const priorUncertainAlerting = entry.uncertainAlerting;
    state.alerts[uid] = {
      ...entry,
      // Persist uncertainty BEFORE dispatching an alerting webhook so a worker crash mid-send
      // still triggers a reconciling "ok" once the incident clears.
      uncertainAlerting: target === "alerting" ? true : entry.uncertainAlerting,
      inFlight: {
        token,
        target,
        claimedAt: nowIso,
        expiresAt: expiresIso,
      },
    };
    attemptedUids.add(uid);
    claimed.push({ alert_uid: uid, token, target, notice, priorUncertainAlerting });
  }
  return claimed;
}

/**
 * Drains pending watchdog transitions to `url` with bounded concurrency across distinct
 * alert_uids, explicit expiring in-flight claim tokens sampled from a live clock inside each
 * claim transaction, incremental per-completion commits with live completion timestamps, an
 * overall post-lock time budget, >= 30s post-delivery separation between alerting and ok, and
 * exponential backoff on receiver errors.
 */
export async function drainWatchdogAlerts(options: DrainOptions): Promise<DrainResult> {
  const { directory, url, send, filterUids, lock } = options;
  const clock = resolveClock(options.clock, options.now);
  const budgetMs = options.budgetMs ?? DEFAULT_DRAIN_BUDGET_MS;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const noReceiverPath = join(directory, NO_RECEIVER_FILE);

  if (!url) {
    if (!existsSync(noReceiverPath)) {
      console.log("LCB_ALERT_URL is not set. Watchdog alerts are staying on this server.");
      writeFileSync(noReceiverPath, "", { mode: 0o600 });
    }
    return { validUrl: true, attempted: 0, delivered: 0, failed: 0, budgetExhausted: false };
  }
  rmSync(noReceiverPath, { force: true });

  const urlProblem = validateAlertUrl(url);
  if (urlProblem) {
    console.error(`LCB_ALERT_URL ${urlProblem}. Watchdog alerts are waiting on this server.`);
    return { validUrl: false, attempted: 0, delivered: 0, failed: 0, budgetExhausted: false };
  }

  const drainDeadline = performance.now() + budgetMs;
  const attemptedUids = new Set<string>();
  let budgetExhausted = false;

  // Claim up to MAX_CONCURRENT_SENDS upfront; re-check deadline and sample live clock AFTER
  // acquiring the lock so lock waits never backdate leases or overshoot the drain budget.
  const initialBatch = await withStateLock(
    directory,
    () => {
      const claimNow = clock();
      const { state, repairedCorrupt } = loadStateUnlocked(directory, claimNow.toISOString());
      const pruned = pruneSettled(state, claimNow);
      let claimed: PendingDelivery[] = [];

      if (performance.now() < drainDeadline) {
        claimed = claimDueUnlocked(
          state,
          MAX_CONCURRENT_SENDS,
          claimNow,
          attemptedUids,
          filterUids,
        );
      } else if (hasRemainingDueUnlocked(state, claimNow.getTime(), attemptedUids, filterUids)) {
        budgetExhausted = true;
      }

      if (repairedCorrupt || claimed.length > 0 || pruned) {
        saveStateUnlocked(directory, state);
      }
      return claimed;
    },
    lock,
  );

  if (initialBatch.length === 0) {
    return { validUrl: true, attempted: 0, delivered: 0, failed: 0, budgetExhausted };
  }

  let attempted = 0;
  let delivered = 0;
  let failed = 0;

  const deliverOne = async (item: PendingDelivery): Promise<DeliveryOutcome> => {
    const problem = await postWebhook(url, item.notice, send);
    const finishedAt = clock();
    return { item, problem, finishedAt };
  };

  // Commit each completed send immediately under lock and, if still within budget AFTER
  // acquiring the lock, claim the next due alert with a fresh live clock timestamp.
  const commitAndClaimNext = async (
    outcome: DeliveryOutcome,
  ): Promise<PendingDelivery | undefined> => {
    const { item, problem, finishedAt } = outcome;
    const finishedIso = finishedAt.toISOString();

    return withStateLock(
      directory,
      () => {
        const lockNow = clock();
        const { state, repairedCorrupt } = loadStateUnlocked(directory, lockNow.toISOString());
        let changed = repairedCorrupt;
        const current = state.alerts[item.alert_uid];

        if (current && current.inFlight?.token === item.token) {
          attempted++;
          if (problem === undefined) {
            delivered++;
            state.alerts[item.alert_uid] = {
              ...current,
              deliveredState: item.target,
              deliveredAt: finishedIso,
              uncertainAlerting: false,
              triedAt: finishedIso,
              failures: 0,
              inFlight: null,
            };
            console.log(`Watchdog ${item.target} for ${item.alert_uid}: delivered.`);
          } else {
            failed++;
            const failures = current.failures + 1;
            const nextUncertainAlerting =
              item.target === "alerting"
                ? current.deliveredState === "alerting"
                  ? false
                  : isDefiniteNonAcceptance(problem)
                    ? item.priorUncertainAlerting
                    : true
                : current.uncertainAlerting;
            const nextFailures =
              item.target === "alerting" && !current.active && nextUncertainAlerting ? 0 : failures;
            state.alerts[item.alert_uid] = {
              ...current,
              uncertainAlerting: nextUncertainAlerting,
              triedAt: finishedIso,
              failures: nextFailures,
              inFlight: null,
            };
            console.error(
              `Watchdog ${item.target} for ${item.alert_uid}: not delivered, ${problem}. Failed tries: ${failures}.`,
            );
          }
          changed = true;
        }

        if (pruneSettled(state, lockNow)) changed = true;

        let nextItem: PendingDelivery | undefined;
        if (performance.now() < drainDeadline) {
          const [claimed] = claimDueUnlocked(state, 1, lockNow, attemptedUids, filterUids);
          nextItem = claimed;
          if (nextItem) changed = true;
        } else if (hasRemainingDueUnlocked(state, lockNow.getTime(), attemptedUids, filterUids)) {
          budgetExhausted = true;
        }

        if (changed) saveStateUnlocked(directory, state);
        return nextItem;
      },
      lock,
    );
  };

  const releaseSkippedClaim = async (item: PendingDelivery): Promise<void> => {
    await withStateLock(
      directory,
      () => {
        const releaseNow = clock();
        const { state, repairedCorrupt } = loadStateUnlocked(directory, releaseNow.toISOString());
        let changed = repairedCorrupt;
        const current = state.alerts[item.alert_uid];
        if (current && current.inFlight?.token === item.token) {
          state.alerts[item.alert_uid] = {
            ...current,
            uncertainAlerting:
              item.target === "alerting" ? item.priorUncertainAlerting : current.uncertainAlerting,
            inFlight: null,
          };
          changed = true;
        }
        if (pruneSettled(state, releaseNow)) changed = true;
        if (changed) saveStateUnlocked(directory, state);
      },
      lock,
    );
  };

  // Run one worker loop per initially claimed slot (bounded to MAX_CONCURRENT_SENDS).
  // Re-check drainDeadline right before dispatching postWebhook so slow persistence or lock
  // release never dispatches past the budget.
  await Promise.all(
    initialBatch.map(async (firstItem) => {
      let current: PendingDelivery | undefined = firstItem;
      while (current) {
        if (performance.now() >= drainDeadline) {
          budgetExhausted = true;
          await releaseSkippedClaim(current);
          break;
        }
        const outcome = await deliverOne(current);
        current = await commitAndClaimNext(outcome);
      }
    }),
  );

  return { validUrl: true, attempted, delivered, failed, budgetExhausted };
}

/** @internal Exported for tests. */
export function readWatchdogAlerts(directory: string): Record<string, WatchdogAlertEntry> {
  const path = join(directory, STATE_FILE);
  if (!existsSync(path)) return {};
  return watchdogStateSchema.parse(JSON.parse(readFileSync(path, "utf8"))).alerts;
}

/** @internal Exported for tests. */
export function readWatchdogKnownTimers(directory: string): string[] {
  const path = join(directory, STATE_FILE);
  if (!existsSync(path)) return [];
  return watchdogStateSchema.parse(JSON.parse(readFileSync(path, "utf8"))).knownTimers;
}

/** @internal Exported for tests. */
export function readWatchdogRetiredTimers(directory: string): string[] {
  const path = join(directory, STATE_FILE);
  if (!existsSync(path)) return [];
  return watchdogStateSchema.parse(JSON.parse(readFileSync(path, "utf8"))).retiredTimers;
}

/** @internal Exported for tests. */
export async function acquireWatchdogLockHandleForTest(
  directory: string,
  maxWaitMs = DEFAULT_LOCK_WAIT_MS,
): Promise<{
  pid: number | undefined;
  killWithoutClosingStdin: () => Promise<void>;
  release: () => Promise<void>;
}> {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lockPath = join(directory, LOCK_FILE);
  closeSync(openSync(lockPath, "a", 0o600));
  const holder = await acquireKernelLock(lockPath, maxWaitMs);
  return {
    pid: holder.pid,
    killWithoutClosingStdin: async () => {
      if (holder.exitCode !== null || holder.signalCode !== null) return;
      const exited = new Promise<void>((resolve) => holder.once("exit", () => resolve()));
      holder.kill("SIGKILL");
      await exited;
    },
    release: () => releaseKernelLock(holder),
  };
}
