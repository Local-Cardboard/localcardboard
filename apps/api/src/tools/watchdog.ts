import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { sql } from "drizzle-orm";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { Client } from "pg";
import { z } from "zod";
import { errorCode, rows, type Db } from "@/db/query";
import { KNOWN_NETWORK_CODES } from "@/lib/alert-webhook";
import { getDatabaseUrl, InvalidSetting } from "@/lib/env";
import { shopSlug } from "@/lib/shop-file";
import {
  resolveStockHistory,
  STOCK_ALERT_DIRECTORY,
  stockAlertProgress,
  StockHistoryError,
  type StockAlert,
  type StockAlertProgress,
  type StockHistory,
} from "@/lib/stock-alert-file";
import {
  drainWatchdogAlerts,
  reconcileWatchdogState,
  restoreWatchdogTimer,
  retireWatchdogTimer,
  snapshotWatchdogState,
  STATE_CORRUPT_ALERT_UID,
  WATCHDOG_STATE_DIRECTORY,
  type ActiveAlertInput,
  type AlertScope,
  type DrainResult,
  type StateLockOptions,
  type WatchdogAlertEntry,
} from "@/lib/watchdog-state";

// Operational watchdog: catches silent failures across systemd services and timers,
// damaged stock-alert files and delivery backlogs, search publication and nightly catalog
// imports, and backups. Never writes inside /var/lib/lcb-stock and never logs LCB_ALERT_URL
// or raw file lines.

/** @internal Exported for tests. */
export const CATALOG_IMPORT_SOURCES = [
  "scryfall",
  "mtgjson",
  "scryfall-function-tags",
  "scryfall-art-tags",
  "scryfall-rulings",
  "scryfall-set-symbols",
] as const;

/** @internal Exported for tests. */
export const BACKUP_STAMP_PATH = "/var/lib/lcb-backup/last-success.json";

/** @internal Exported for tests. */
export const CORE_EXPECTED_SERVICES = [
  "lcb-player-api.service",
  "lcb-searchd.service",
  "lcb-photon.service",
] as const;

const CORE_EXPECTED_TIMERS = [
  "lcb-stock-alerts.timer",
  "lcb-search-publish.timer",
  "lcb-nightly-imports.timer",
] as const;

/** @internal Exported for tests. */
export function resolveBackupStampPath(
  backupDir: string | undefined = process.env.LCB_BACKUP_DIR,
): string {
  const trimmed = backupDir?.trim();
  return trimmed ? join(trimmed, "last-success.json") : BACKUP_STAMP_PATH;
}

const SELF_SERVICE_UNIT = "lcb-watchdog.service";
const VALID_TIMER_UNIT = /^lcb-[a-z0-9@._-]+\.timer$/;
const PG_SQLSTATE = /^[0-9A-Z]{5}$/;
const STRICT_ISO_DATETIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const SYSTEMCTL_TIMEOUT_MS = 5_000;
const DEFAULT_POSTGRES_TIMEOUT_MS = 8_000;
const DEFAULT_WATCHDOG_DRAIN_BUDGET_MS = 20_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

const SHORT_TIMER_MAX_AGE_MS = 5 * MINUTE_MS;
const STOCK_CHECK_TIMER_MAX_AGE_MS = 15 * MINUTE_MS;
const DAILY_TIMER_MAX_AGE_MS = 26 * HOUR_MS;
const STOCK_BACKLOG_THRESHOLD_MS = 15 * MINUTE_MS;
const PUBLICATION_DAYTIME_GRACE_MS = 10 * MINUTE_MS;
const PUBLICATION_QUIET_LIMIT_MS = 2 * HOUR_MS;
const IMPORT_STALE_MS = 36 * HOUR_MS;
const BACKUP_STALE_MS = 26 * HOUR_MS;
const BACKUP_FIRST_RUN_GRACE_MS = 20 * MINUTE_MS;
const MAX_BACKUP_FUTURE_SKEW_MS = 5 * MINUTE_MS;

const BROKEN_LOAD_STATES = new Set(["masked", "error", "bad-setting"]);

/** @internal Exported for tests. */
export interface SystemdUnitInfo {
  id: string;
  loadState: string;
  activeState: string;
  subState: string;
  result: string;
  execMainCode: string;
  execMainStatus: string;
  execMainExitTimestamp: Date | null;
  invocationId: string;
  lastTriggerAt: Date | null;
  nextElapseAt: Date | null;
  activeEnterAt: Date | null;
  unitFileState: string;
}

/** @internal Exported for tests. */
export interface WatchdogOptions {
  watchdogDirectory: string;
  stockDirectory: string;
  backupStampPath: string;
  url: string | undefined;
  /** Live clock sampled for check evaluation, claims, and completion timestamps. */
  clock?: () => Date;
  /** Fixed timestamp shorthand for deterministic tests when `clock` is omitted. */
  now?: Date;
  send?: typeof fetch;
  db?: Db;
  databaseUrl?: string;
  queryPostgres?: () => Promise<PostgresFreshness>;
  listUnits?: (
    requestedUnits: readonly string[],
  ) => Promise<readonly SystemdUnitInfo[]> | readonly SystemdUnitInfo[];
  expectedTimers?: readonly string[];
  expectedServices?: readonly string[];
  retireTimers?: readonly string[];
  restoreTimers?: readonly string[];
  postgresTimeoutMs?: number;
  drainBudgetMs?: number;
  lock?: StateLockOptions;
}

/** @internal Exported for tests. */
export interface WatchdogResult {
  validUrl: boolean;
  activeAlerts: readonly ActiveAlertInput[];
  drained: DrainResult;
}

/** @internal Exported for tests. */
export interface CatalogImportRow {
  source: string;
  latestStatus: string;
  latestFinishedAt: Date;
  lastOkAt: Date | null;
}

/** @internal Exported for tests. */
export interface PostgresFreshness {
  revision: bigint | null;
  fullRevision: bigint | null;
  publishedRevision: bigint | null;
  oldestPendingAt: Date | null;
  imports: readonly CatalogImportRow[];
  stockShopSlugs?: readonly string[];
}

function parseSystemdTimestamp(raw: string | undefined): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "@0" || trimmed === "0" || trimmed === "n/a") return null;
  if (/^@\d+$/.test(trimmed)) {
    const ms = Number(trimmed.slice(1)) * 1000;
    return Number.isFinite(ms) && ms > 0 ? new Date(ms) : null;
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) || parsed <= 0 ? null : new Date(parsed);
}

/** @internal Exported for tests. */
export function parseSystemctlUnits(stdout: string): SystemdUnitInfo[] {
  const byId = new Map<string, SystemdUnitInfo>();
  const blocks = stdout.trim().split(/\r?\n\r?\n+/);
  for (const block of blocks) {
    if (!block.trim()) continue;
    const props = new Map<string, string>();
    for (const line of block.split(/\r?\n/)) {
      const eq = line.indexOf("=");
      if (eq > 0) props.set(line.slice(0, eq), line.slice(eq + 1).trim());
    }
    const id = props.get("Id");
    if (!id || byId.has(id)) continue;
    byId.set(id, {
      id,
      loadState: props.get("LoadState") ?? "",
      activeState: props.get("ActiveState") ?? "",
      subState: props.get("SubState") ?? "",
      result: props.get("Result") ?? "",
      execMainCode: props.get("ExecMainCode") ?? "",
      execMainStatus: props.get("ExecMainStatus") ?? "",
      execMainExitTimestamp: parseSystemdTimestamp(props.get("ExecMainExitTimestamp")),
      invocationId: props.get("InvocationID") ?? "",
      lastTriggerAt: parseSystemdTimestamp(props.get("LastTriggerUSec")),
      nextElapseAt: parseSystemdTimestamp(props.get("NextElapseUSecRealtime")),
      activeEnterAt: parseSystemdTimestamp(props.get("ActiveEnterTimestamp")),
      unitFileState: props.get("UnitFileState") ?? "",
    });
  }
  return [...byId.values()];
}

function defaultListSystemdUnits(requestedUnits: readonly string[]): SystemdUnitInfo[] {
  const queryUnits = ["lcb-*.service", "lcb-*.timer", ...new Set(requestedUnits)];
  const shown = spawnSync(
    "/usr/bin/systemctl",
    [
      "show",
      "--all",
      "--timestamp=unix",
      "--property=Id,LoadState,ActiveState,SubState,Result,ExecMainCode,ExecMainStatus,ExecMainExitTimestamp,InvocationID,LastTriggerUSec,NextElapseUSecRealtime,ActiveEnterTimestamp,UnitFileState",
      ...queryUnits,
    ],
    { encoding: "utf8", timeout: SYSTEMCTL_TIMEOUT_MS },
  );
  if (shown.error || shown.status !== 0) {
    throw new Error("systemctl show failed");
  }
  return parseSystemctlUnits(shown.stdout);
}

function timerMaxAgeMs(timer: string): number {
  if (timer === "lcb-stock-alerts.timer" || timer === "lcb-watchdog.timer") {
    return SHORT_TIMER_MAX_AGE_MS;
  }
  if (timer.startsWith("lcb-stock-check@")) {
    return STOCK_CHECK_TIMER_MAX_AGE_MS;
  }
  return DAILY_TIMER_MAX_AGE_MS;
}

function formatAge(ms: number): string {
  if (ms >= 2 * HOUR_MS) return `${Math.floor(ms / HOUR_MS)}h`;
  return `${Math.floor(ms / MINUTE_MS)}m`;
}

function isDynamicMonitoredTimer(unit: SystemdUnitInfo): boolean {
  if (!unit.id.startsWith("lcb-") || !unit.id.endsWith(".timer")) return false;
  if (unit.loadState !== "loaded") return false;
  return (
    unit.activeState === "active" ||
    unit.activeState === "failed" ||
    unit.unitFileState === "enabled" ||
    unit.unitFileState === "enabled-runtime"
  );
}

// Clean normal main-process exit: status 0 with CLD_EXITED ("1" from systemctl show,
// symbolic "exited", or omitted ""), rejecting killed/dumped/never-exited codes and nonzero status.
function isCleanExecMainExit(execMainCode: string, execMainStatus: string): boolean {
  if (execMainStatus !== "0") return false;
  const code = execMainCode.trim().toLowerCase();
  return code === "" || code === "1" || code === "exited";
}

// Strict allowlist of systemd service states confirmed healthy enough to resolve an existing
// ops:unit-failed:<unit> incident. Long-running expectedServices resolve ONLY when loaded+active.
// Inactive oneshots require affirmative clean post-failure exit evidence: LoadState=loaded,
// Result=success, clean ExecMainCode + ExecMainStatus=0 (defeating systemctl reset-failed), and
// ExecMainExitTimestamp after the failed execution's baseline (or >= baseline with a new InvocationID).
function isConfirmedHealthyService(
  unit: SystemdUnitInfo,
  openEntry: WatchdogAlertEntry | undefined,
  isExpectedService: boolean,
): boolean {
  if (unit.loadState !== "loaded") return false;
  if (unit.activeState === "active") return true;
  if (isExpectedService) return false;
  if (unit.activeState === "inactive") {
    if (
      unit.result !== "success" ||
      !isCleanExecMainExit(unit.execMainCode, unit.execMainStatus) ||
      !unit.execMainExitTimestamp
    ) {
      return false;
    }
    if (!openEntry) return true;
    const baselineMs = Date.parse(openEntry.failedAt ?? openEntry.openedAt);
    if (Number.isNaN(baselineMs)) return false;
    const exitMs = unit.execMainExitTimestamp.getTime();
    if (exitMs > baselineMs) return true;
    return Boolean(
      openEntry.failedInvocationId &&
      unit.invocationId &&
      unit.invocationId !== openEntry.failedInvocationId &&
      exitMs >= baselineMs,
    );
  }
  // lcb-watchdog.service is a Type=oneshot that is always activating/start while this process runs.
  // Reaching reconciliation on a healthy run confirms the watchdog service itself recovered.
  if (
    unit.id === SELF_SERVICE_UNIT &&
    unit.activeState === "activating" &&
    (unit.subState === "start" || unit.subState === "")
  ) {
    return true;
  }
  return false;
}

function describeFailedService(unit: SystemdUnitInfo, isExpectedService = false): string {
  if (
    BROKEN_LOAD_STATES.has(unit.loadState) ||
    unit.loadState === "not-found" ||
    (isExpectedService && unit.loadState !== "loaded")
  ) {
    return `Unit ${unit.id} has load state ${unit.loadState || "unknown"}.`;
  }
  const parts: string[] = [];
  if (unit.activeState) {
    parts.push(`state ${unit.activeState}${unit.subState ? `/${unit.subState}` : ""}`);
  }
  if (unit.result) parts.push(`result ${unit.result}`);
  if (unit.execMainStatus) parts.push(`exit status ${unit.execMainStatus}`);
  if (unit.execMainExitTimestamp) {
    parts.push(`exited ${unit.execMainExitTimestamp.toISOString()}`);
  }
  if (isExpectedService && unit.activeState !== "failed") {
    return parts.length > 0
      ? `Expected service ${unit.id} is not active (${parts.join(", ")}).`
      : `Expected service ${unit.id} is not active.`;
  }
  return parts.length > 0 ? `Unit failed (${parts.join(", ")}).` : "Systemd unit failed.";
}

function failureMetadataForUnit(
  unit: SystemdUnitInfo,
  openEntry: WatchdogAlertEntry | undefined,
  observedAt: Date,
): { failedAt: string; failedInvocationId: string | null } {
  const invocationId = unit.invocationId.trim() || null;
  if (unit.execMainExitTimestamp) {
    return {
      failedAt: unit.execMainExitTimestamp.toISOString(),
      failedInvocationId: invocationId,
    };
  }
  const sameInvocation =
    openEntry !== undefined &&
    (invocationId === null || invocationId === openEntry.failedInvocationId);
  return {
    failedAt: sameInvocation && openEntry.failedAt ? openEntry.failedAt : observedAt.toISOString(),
    failedInvocationId: invocationId ?? openEntry?.failedInvocationId ?? null,
  };
}

function evaluateTimer(
  name: string,
  unit: SystemdUnitInfo | undefined,
  now: Date,
): ActiveAlertInput | undefined {
  if (!unit || unit.loadState === "not-found") {
    return {
      alert_uid: `ops:timer-stale:${name}`,
      title: `Systemd timer inactive: ${name}`,
      message: `Expected timer ${name} is not loaded.`,
    };
  }
  if (BROKEN_LOAD_STATES.has(unit.loadState)) {
    return {
      alert_uid: `ops:timer-stale:${name}`,
      title: `Systemd timer inactive: ${name}`,
      message: `Timer ${name} has load state ${unit.loadState}, expected loaded/active.`,
    };
  }
  if (unit.activeState !== "active") {
    const detail = unit.subState ? `${unit.activeState}/${unit.subState}` : unit.activeState;
    return {
      alert_uid: `ops:timer-stale:${name}`,
      title: `Systemd timer inactive: ${name}`,
      message: `Timer ${name} is ${detail || "inactive"}, expected active.`,
    };
  }
  const maxAgeMs = timerMaxAgeMs(name);
  const lastMs = unit.lastTriggerAt?.getTime() ?? -Infinity;
  const activeMs = unit.activeEnterAt?.getTime() ?? -Infinity;
  const baselineMs = Math.max(lastMs, activeMs);
  if (!Number.isFinite(baselineMs)) return undefined;
  const silentMs = now.getTime() - baselineMs;
  if (silentMs <= maxAgeMs) return undefined;

  const detail = unit.lastTriggerAt
    ? `last triggered ${unit.lastTriggerAt.toISOString()} (${formatAge(silentMs)} ago)`
    : `active since ${unit.activeEnterAt!.toISOString()} with no trigger (${formatAge(silentMs)} ago)`;
  return {
    alert_uid: `ops:timer-stale:${name}`,
    title: `Systemd timer stale: ${name}`,
    message: `Timer ${name} ${detail}, exceeding ${formatAge(maxAgeMs)} limit.`,
  };
}

interface SystemdReadOutcome {
  ok: boolean;
  units: readonly SystemdUnitInfo[];
}

async function readSystemdUnits(
  listUnits: WatchdogOptions["listUnits"],
  requestedUnits: readonly string[],
): Promise<SystemdReadOutcome> {
  try {
    const units = listUnits
      ? await listUnits(requestedUnits)
      : defaultListSystemdUnits(requestedUnits);
    return { ok: true, units };
  } catch {
    return { ok: false, units: [] };
  }
}

interface SystemdEvaluation {
  scope: AlertScope;
  discoveredTimers: string[];
  backupTimer: SystemdUnitInfo | undefined;
  backupService: SystemdUnitInfo | undefined;
}

function evaluateSystemd(
  read: SystemdReadOutcome,
  options: {
    expectedTimers: readonly string[];
    expectedServices: readonly string[];
    knownTimers: readonly string[];
    authoritativeShopTimers: readonly string[];
    retiredTimers: ReadonlySet<string>;
    activeFailedEntries: ReadonlyMap<string, WatchdogAlertEntry>;
    now: Date;
    observedBeforeRev: number;
  },
): SystemdEvaluation {
  const {
    expectedTimers,
    expectedServices,
    knownTimers,
    authoritativeShopTimers,
    retiredTimers,
    activeFailedEntries,
    now,
    observedBeforeRev,
  } = options;

  if (!read.ok) {
    return {
      scope: {
        managedPrefixes: ["ops:watchdog-check:systemd"],
        active: [
          {
            alert_uid: "ops:watchdog-check:systemd",
            title: "Watchdog could not query systemd",
            message: "Failed to inspect Local Cardboard systemd units.",
          },
        ],
        observedBeforeRev,
        observedAt: now,
      },
      discoveredTimers: [],
      backupTimer: undefined,
      backupService: undefined,
    };
  }

  const active: ActiveAlertInput[] = [];
  const activeUidSet = new Set<string>();
  const preserveUids = new Set<string>();
  const byId = new Map(read.units.map((unit) => [unit.id, unit]));
  const expectedTimerSet = new Set(expectedTimers);
  const expectedServiceSet = new Set(expectedServices);
  const seenServices = new Set<string>();

  const pushActive = (alert: ActiveAlertInput) => {
    if (activeUidSet.has(alert.alert_uid)) return;
    activeUidSet.add(alert.alert_uid);
    active.push(alert);
  };

  // Combine all required timers first so companion service checks know every monitored unit.
  // Retired timers are excluded from all discovery and monitoring until explicitly restored.
  const monitoredTimers = new Set<string>();
  const discoveredTimers = new Set<string>();

  for (const timer of expectedTimers) {
    if (!retiredTimers.has(timer)) monitoredTimers.add(timer);
  }
  for (const timer of knownTimers) {
    if (!retiredTimers.has(timer)) monitoredTimers.add(timer);
  }
  for (const timer of authoritativeShopTimers) {
    if (!retiredTimers.has(timer)) {
      monitoredTimers.add(timer);
      if (!expectedTimerSet.has(timer)) discoveredTimers.add(timer);
    }
  }
  for (const unit of read.units) {
    if (!retiredTimers.has(unit.id) && isDynamicMonitoredTimer(unit)) {
      monitoredTimers.add(unit.id);
      if (!expectedTimerSet.has(unit.id)) discoveredTimers.add(unit.id);
    }
  }

  for (const unit of read.units) {
    if (!unit.id.startsWith("lcb-") || !unit.id.endsWith(".service")) continue;
    seenServices.add(unit.id);
    const uid = `ops:unit-failed:${unit.id}`;
    const companionTimer = unit.id.replace(/\.service$/, ".timer");
    const isExpectedService = expectedServiceSet.has(unit.id);
    const isRequiredService = isExpectedService || monitoredTimers.has(companionTimer);
    const openEntry = activeFailedEntries.get(unit.id);

    const expectedServiceDown =
      isExpectedService && (unit.loadState !== "loaded" || unit.activeState !== "active");
    if (
      expectedServiceDown ||
      unit.activeState === "failed" ||
      BROKEN_LOAD_STATES.has(unit.loadState) ||
      (unit.loadState === "not-found" && isRequiredService)
    ) {
      const { failedAt, failedInvocationId } = failureMetadataForUnit(unit, openEntry, now);
      pushActive({
        alert_uid: uid,
        title: `Systemd unit failed: ${unit.id}`,
        message: describeFailedService(unit, isExpectedService),
        failedAt,
        failedInvocationId,
      });
    }
  }

  for (const service of expectedServices) {
    if (seenServices.has(service)) continue;
    const openEntry = activeFailedEntries.get(service);
    pushActive({
      alert_uid: `ops:unit-failed:${service}`,
      title: `Systemd unit failed: ${service}`,
      message: `Expected service ${service} is not loaded.`,
      failedAt: openEntry?.failedAt ?? now.toISOString(),
      failedInvocationId: null,
    });
  }

  // Strict allowlist for resolving existing ops:unit-failed:<unit> incidents: preserve EVERY
  // open incident unless the unit is explicitly present in systemctl output AND confirmed healthy
  // (loaded+active for expectedServices; clean post-failure exit for inactive oneshots).
  for (const [unitName, openEntry] of activeFailedEntries) {
    const uid = `ops:unit-failed:${unitName}`;
    if (activeUidSet.has(uid)) continue;
    const unit = byId.get(unitName);
    if (!unit || !isConfirmedHealthyService(unit, openEntry, expectedServiceSet.has(unitName))) {
      preserveUids.add(uid);
    }
  }

  for (const timer of monitoredTimers) {
    const alert = evaluateTimer(timer, byId.get(timer), now);
    if (alert) pushActive(alert);
  }

  return {
    scope: {
      managedPrefixes: ["ops:unit-failed:", "ops:timer-stale:", "ops:watchdog-check:systemd"],
      active,
      preserveUids,
      observedBeforeRev,
      observedAt: now,
    },
    discoveredTimers: [...discoveredTimers].toSorted(),
    backupTimer: byId.get("lcb-backup.timer"),
    backupService: byId.get("lcb-backup.service"),
  };
}

// Read-only mirror of send-stock-alerts.ts's sentRecords() + nextNotice() so the watchdog can
// detect genuine sender backlogs without writing inside /var/lib/lcb-stock.
function sentStockIds(
  { sequence }: StockHistory,
  { sent, sentThrough }: StockAlertProgress,
): string[] | undefined {
  if (sent || !sentThrough) return sent ?? [];
  const passed: string[] = [];
  let through = 0;
  let later = false;
  for (const known of sequence) {
    if (known instanceof StockHistoryError) return undefined;
    const { id, older, time } = known;
    passed.push(id);
    if (time === sentThrough.getTime()) return passed;
    later ||= older && time > sentThrough.getTime();
    if (older && !later) through = passed.length;
  }
  return passed.slice(0, through);
}

function nextSendableStockRecord(
  { steps }: StockHistory,
  sent: readonly string[],
): StockAlert | undefined {
  const accepted = new Set(sent);
  const over = new Set<string>();
  for (const step of steps) {
    if (!(step instanceof StockHistoryError) && step.opened && accepted.has(step.record.id)) {
      if (step.record.event === "recovery") over.add(step.opened.id);
    }
  }
  let stop: StockHistoryError | undefined;
  for (const step of steps) {
    if (step instanceof StockHistoryError) {
      stop ??= step;
      continue;
    }
    const { record, opened, sure } = step;
    if (!opened || accepted.has(record.id) || (stop && !sure)) continue;
    if (stop && record.event === "alert") continue;
    if (record.event === "alert" ? !over.has(record.id) : accepted.has(opened.id)) {
      return record;
    }
  }
  return undefined;
}

interface StockDirectoryScan {
  ok: boolean;
  slugs: string[];
  shopSlugs: string[];
}

function scanStockDirectorySlugs(stockDirectory: string): StockDirectoryScan {
  if (!existsSync(stockDirectory)) return { ok: true, slugs: [], shopSlugs: [] };
  try {
    const names = readdirSync(stockDirectory);
    const slugSet = new Set<string>();
    for (const name of names) {
      if (name.endsWith(".jsonl")) {
        slugSet.add(name.slice(0, -".jsonl".length));
      } else if (name.endsWith(".sent.json")) {
        slugSet.add(name.slice(0, -".sent.json".length));
      }
    }
    const slugs = [...slugSet].toSorted();
    const shopSlugs = slugs.filter((slug) => shopSlug.test(slug));
    return { ok: true, slugs, shopSlugs };
  } catch {
    return { ok: false, slugs: [], shopSlugs: [] };
  }
}

function checkStockFiles(
  stockDirectory: string,
  scan: StockDirectoryScan,
  urlConfigured: boolean,
  now: Date,
  observedBeforeRev: number,
): AlertScope {
  const managedPrefixes = [
    "ops:stock-file:",
    "ops:stock-sender-backlog:",
    "ops:watchdog-check:stock-files",
  ];
  if (!scan.ok) {
    return {
      managedPrefixes: ["ops:watchdog-check:stock-files"],
      active: [
        {
          alert_uid: "ops:watchdog-check:stock-files",
          title: "Watchdog could not scan stock alert directory",
          message: "Failed to read the stock alert history directory.",
        },
      ],
      observedBeforeRev,
      observedAt: now,
    };
  }

  const active: ActiveAlertInput[] = [];
  const preserveUids = new Set<string>();

  for (const slug of scan.slugs) {
    const historyPath = join(stockDirectory, `${slug}.jsonl`);
    const progressPath = join(stockDirectory, `${slug}.sent.json`);
    const backlogUid = `ops:stock-sender-backlog:${slug}`;

    let progress: StockAlertProgress | "unreadable" | undefined;
    if (existsSync(progressPath)) {
      try {
        progress = stockAlertProgress.parse(JSON.parse(readFileSync(progressPath, "utf8")));
      } catch {
        progress = "unreadable";
      }
    }

    if (!existsSync(historyPath)) {
      if (progress === "unreadable") {
        active.push({
          alert_uid: `ops:stock-file:${slug}`,
          title: `Damaged stock alert file: ${slug}`,
          message: `Stock alerts for ${slug} need repair: progress file is unreadable.`,
        });
        if (urlConfigured) preserveUids.add(backlogUid);
      }
      continue;
    }

    let text: string;
    try {
      text = readFileSync(historyPath, "utf8");
    } catch {
      active.push({
        alert_uid: `ops:stock-file:${slug}`,
        title: `Damaged stock alert file: ${slug}`,
        message: "Stock alert history file could not be read.",
      });
      if (urlConfigured) preserveUids.add(backlogUid);
      continue;
    }

    const history = resolveStockHistory(text, () => progress);
    const stepError = history.steps.find(
      (step): step is StockHistoryError => step instanceof StockHistoryError,
    );
    const historyError = history.failure ?? stepError;

    if (historyError || progress === "unreadable") {
      const reasons: string[] = [];
      if (historyError) reasons.push(historyError.message);
      if (progress === "unreadable") reasons.push("progress file is unreadable");
      active.push({
        alert_uid: `ops:stock-file:${slug}`,
        title: `Damaged stock alert file: ${slug}`,
        message: `Stock alerts for ${slug} need repair: ${reasons.join("; ")}.`,
      });
    }

    if (urlConfigured) {
      if (progress === "unreadable") {
        preserveUids.add(backlogUid);
        continue;
      }
      const effectiveProgress: StockAlertProgress = progress ?? {
        sentThrough: null,
        triedAt: null,
        failures: 0,
      };
      const sent = sentStockIds(history, effectiveProgress);
      if (!sent) {
        preserveUids.add(backlogUid);
        continue;
      }
      const pending = nextSendableStockRecord(history, sent);
      if (pending) {
        const ageMs = now.getTime() - pending.checkedAt.getTime();
        if (ageMs > STOCK_BACKLOG_THRESHOLD_MS) {
          active.push({
            alert_uid: backlogUid,
            title: `Stock alert delivery backlog: ${slug}`,
            message: `Unsent stock ${pending.event} recorded ${pending.checkedAt.toISOString()} (${formatAge(ageMs)} old, failed tries: ${effectiveProgress.failures}).`,
          });
        }
      } else if (historyError) {
        preserveUids.add(backlogUid);
      }
    }
  }

  return { managedPrefixes, active, preserveUids, observedBeforeRev, observedAt: now };
}

const postgresFreshnessRowSchema = z.object({
  revision: z.string().nullable(),
  fullRevision: z.string().nullable(),
  publishedRevision: z.string().nullable(),
  oldestPendingAt: z.coerce.date().nullable(),
  imports: z.array(
    z.object({
      source: z.string(),
      latest_status: z.string(),
      latest_finished_at: z.coerce.date(),
      last_ok_at: z.coerce.date().nullable(),
    }),
  ),
  stockShopSlugs: z.array(z.string()).default([]),
});

/** @internal Exported for tests. */
export async function queryPostgresFreshness(db: Db): Promise<PostgresFreshness> {
  const sourceList = sql.join(
    CATALOG_IMPORT_SOURCES.map((source) => sql`${source}`),
    sql`, `,
  );
  // Single lightweight read-only query staying strictly within relations/columns granted to
  // monitor_role (shop, stock_arrival, search_publication, and import_run(id, source, status,
  // finished_at, search_revision, published_at)).
  const query = sql`
    WITH pub AS (
      SELECT
        revision::text AS revision,
        full_revision::text AS full_revision,
        published_revision::text AS published_revision
      FROM search_publication
      WHERE id = 1
    ), pending_since AS (
      SELECT min(finished_at) AS oldest_pending_at
      FROM import_run
      WHERE search_revision IS NOT NULL AND published_at IS NULL
    ), latest_run AS (
      SELECT DISTINCT ON (source)
        source,
        status::text AS status,
        finished_at
      FROM import_run
      WHERE source IN (${sourceList})
      ORDER BY source, finished_at DESC, id DESC
    ), latest_ok AS (
      SELECT source, max(finished_at) AS last_ok_at
      FROM import_run
      WHERE source IN (${sourceList})
        AND status IN ('succeeded', 'unchanged')
      GROUP BY source
    ), imports AS (
      SELECT
        l.source,
        l.status AS latest_status,
        to_json(l.finished_at) AS latest_finished_at,
        to_json(o.last_ok_at) AS last_ok_at
      FROM latest_run l
      LEFT JOIN latest_ok o ON o.source = l.source
    ), stock_shops AS (
      SELECT s.slug
      FROM shop s
      WHERE s.listed = true
        AND (
          s.inventory_route <> 'none'
          OR EXISTS (SELECT 1 FROM stock_arrival a WHERE a.shop_id = s.id)
        )
      ORDER BY s.slug
    )
    SELECT
      (SELECT revision FROM pub) AS revision,
      (SELECT full_revision FROM pub) AS "fullRevision",
      (SELECT published_revision FROM pub) AS "publishedRevision",
      to_json((SELECT oldest_pending_at FROM pending_since)) AS "oldestPendingAt",
      coalesce((SELECT json_agg(imports ORDER BY source) FROM imports), '[]'::json) AS imports,
      coalesce((SELECT json_agg(slug ORDER BY slug) FROM stock_shops), '[]'::json) AS "stockShopSlugs"`;
  const [raw] = await rows(db, query);
  const parsed = postgresFreshnessRowSchema.parse(raw);
  return {
    revision: parsed.revision === null ? null : BigInt(parsed.revision),
    fullRevision: parsed.fullRevision === null ? null : BigInt(parsed.fullRevision),
    publishedRevision: parsed.publishedRevision === null ? null : BigInt(parsed.publishedRevision),
    oldestPendingAt: parsed.oldestPendingAt,
    imports: parsed.imports.map((item) => ({
      source: item.source,
      latestStatus: item.latest_status,
      latestFinishedAt: item.latest_finished_at,
      lastOkAt: item.last_ok_at,
    })),
    stockShopSlugs: parsed.stockShopSlugs,
  };
}

function destroyPgClientSocket(client: Client): void {
  const connection = (client as unknown as { connection?: { stream?: { destroy?: () => void } } })
    .connection;
  try {
    connection?.stream?.destroy?.();
  } catch {
    // Ignore socket teardown errors.
  }
}

async function queryBoundedPostgres(
  timeoutMs: number,
  connectionString = getDatabaseUrl(),
): Promise<PostgresFreshness> {
  const client = new Client({
    connectionString,
    connectionTimeoutMillis: timeoutMs,
    query_timeout: timeoutMs,
    statement_timeout: timeoutMs,
  });
  let disconnect: Error | undefined;
  client.on("error", (error) => {
    disconnect ??= error;
  });

  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      destroyPgClientSocket(client);
      reject(Object.assign(new Error("Postgres check timed out"), { code: "ETIMEDOUT" }));
    }, timeoutMs);
  });

  const work = (async () => {
    await client.connect();
    await client.query("SET jit = off");
    return await queryPostgresFreshness(drizzlePg({ client }));
  })();
  // Avoid unhandled rejections if timeoutPromise wins before the destroyed socket rejects work.
  work.catch(() => {});

  try {
    return await Promise.race([work, timeoutPromise]);
  } catch (error) {
    if (timedOut) {
      throw Object.assign(new Error("Postgres check timed out"), { code: "ETIMEDOUT" });
    }
    if (disconnect) throw disconnect;
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (timedOut) {
      destroyPgClientSocket(client);
      void client.end().catch(() => {});
    } else {
      let endTimer: ReturnType<typeof setTimeout> | undefined;
      const endTimeout = new Promise<void>((resolve) => {
        endTimer = setTimeout(
          () => {
            destroyPgClientSocket(client);
            resolve();
          },
          Math.min(1_000, timeoutMs),
        );
      });
      try {
        await Promise.race([client.end().catch(() => {}), endTimeout]);
      } finally {
        if (endTimer !== undefined) clearTimeout(endTimer);
      }
    }
  }
}

async function withTimeout<T>(work: () => Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error("Postgres check timed out"), { code: "ETIMEDOUT" }));
    }, timeoutMs);
  });
  try {
    return await Promise.race([work(), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const chicagoHourFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  hour: "numeric",
  hourCycle: "h23",
});

function isQuietWindow(now: Date): boolean {
  const hour = Number(chicagoHourFormat.format(now));
  return hour >= 2 && hour < 6;
}

function isSafeDbErrorCode(code: string | undefined): code is string {
  return code !== undefined && (PG_SQLSTATE.test(code) || KNOWN_NETWORK_CODES.has(code));
}

function safeDbErrorSummary(error: unknown): string {
  if (error instanceof InvalidSetting) return error.message;
  const code = errorCode(error);
  return isSafeDbErrorCode(code) ? `Database query failed (${code}).` : "Database query failed.";
}

interface PostgresCheckOutcome {
  scope: AlertScope;
  stockShopSlugs: readonly string[];
}

async function checkPostgres(
  db: Db | undefined,
  databaseUrl: string | undefined,
  queryPostgres: WatchdogOptions["queryPostgres"],
  timeoutMs: number,
  now: Date,
  observedBeforeRev: number,
): Promise<PostgresCheckOutcome> {
  let freshness: PostgresFreshness;
  try {
    if (queryPostgres) {
      freshness = await withTimeout(queryPostgres, timeoutMs);
    } else if (db) {
      freshness = await withTimeout(() => queryPostgresFreshness(db), timeoutMs);
    } else {
      freshness = await queryBoundedPostgres(timeoutMs, databaseUrl);
    }
  } catch (error) {
    return {
      scope: {
        managedPrefixes: ["ops:watchdog-check:postgres"],
        active: [
          {
            alert_uid: "ops:watchdog-check:postgres",
            title: "Watchdog could not query Postgres",
            message: safeDbErrorSummary(error),
          },
        ],
        observedBeforeRev,
        observedAt: now,
      },
      stockShopSlugs: [],
    };
  }

  const active: ActiveAlertInput[] = [];
  const { revision, publishedRevision, oldestPendingAt } = freshness;

  if (revision !== null && publishedRevision !== null && revision > publishedRevision) {
    const pendingAgeMs = oldestPendingAt ? now.getTime() - oldestPendingAt.getTime() : null;
    const quiet = isQuietWindow(now);
    const stale = quiet
      ? pendingAgeMs !== null && pendingAgeMs > PUBLICATION_QUIET_LIMIT_MS
      : pendingAgeMs === null || pendingAgeMs > PUBLICATION_DAYTIME_GRACE_MS;
    if (stale) {
      const sinceText = oldestPendingAt
        ? ` pending since ${oldestPendingAt.toISOString()} (${formatAge(pendingAgeMs!)})`
        : "";
      active.push({
        alert_uid: "ops:search-publish-stale",
        title: "Search publication is behind",
        message: `Search revision ${revision} exceeds published revision ${publishedRevision}${sinceText}.`,
      });
    }
  }

  // Keep empty-DB grace before the first catalog import runs; once any import lane has
  // recorded history, alert on every missing, failed, or > 36h stale lane in CATALOG_IMPORT_SOURCES.
  if (freshness.imports.length > 0) {
    const importsBySource = new Map(freshness.imports.map((item) => [item.source, item]));
    for (const source of CATALOG_IMPORT_SOURCES) {
      const item = importsBySource.get(source);
      if (!item) {
        active.push({
          alert_uid: `ops:import-stale:${source}`,
          title: `Catalog import missing: ${source}`,
          message: `No ${source} import run is recorded.`,
        });
        continue;
      }

      if (item.latestStatus === "failed") {
        const lastOk = item.lastOkAt
          ? ` (last good run ${item.lastOkAt.toISOString()})`
          : " (no successful run recorded)";
        active.push({
          alert_uid: `ops:import-stale:${item.source}`,
          title: `Catalog import failed: ${item.source}`,
          message: `Latest ${item.source} import failed at ${item.latestFinishedAt.toISOString()}${lastOk}.`,
        });
        continue;
      }

      if (!item.lastOkAt) {
        active.push({
          alert_uid: `ops:import-stale:${item.source}`,
          title: `Catalog import stale: ${item.source}`,
          message: `No successful ${item.source} import is recorded.`,
        });
        continue;
      }

      const ageMs = now.getTime() - item.lastOkAt.getTime();
      if (ageMs > IMPORT_STALE_MS) {
        active.push({
          alert_uid: `ops:import-stale:${item.source}`,
          title: `Catalog import stale: ${item.source}`,
          message: `Last good ${item.source} import finished ${item.lastOkAt.toISOString()} (${formatAge(ageMs)} ago, limit 36h).`,
        });
      }
    }
  }

  return {
    scope: {
      managedPrefixes: [
        "ops:search-publish-stale",
        "ops:import-stale:",
        "ops:watchdog-check:postgres",
      ],
      active,
      observedBeforeRev,
      observedAt: now,
    },
    stockShopSlugs: (freshness.stockShopSlugs ?? []).filter((slug) => shopSlug.test(slug)),
  };
}

function parseStrictIsoTimestamp(text: string): Date | undefined {
  const match = STRICT_ISO_DATETIME.exec(text);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return undefined;
  }
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return undefined;
  }
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? undefined : new Date(ms);
}

// Matches deploy/live/backup.sh's last-success.json contract: strict ISO-8601 timestamp,
// non-empty backup name, and positive integer byte count.
const backupStampSchema = z.object({
  completedAt: z
    .string()
    .refine(
      (text) => parseStrictIsoTimestamp(text) !== undefined,
      "not a strict ISO-8601 timestamp",
    )
    .transform((text) => parseStrictIsoTimestamp(text)!),
  backup: z.string().trim().min(1),
  bytes: z.number().int().positive(),
});

type BackupStampRead =
  | { state: "missing" }
  | { state: "unreadable" }
  | { state: "ok"; completedAt: Date };

function readBackupStamp(path: string): BackupStampRead {
  if (!existsSync(path)) return { state: "missing" };
  try {
    const parsed = backupStampSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    return { state: "ok", completedAt: parsed.completedAt };
  } catch {
    return { state: "unreadable" };
  }
}

function evaluateBackupFreshness(
  stamp: BackupStampRead,
  systemdOk: boolean,
  backupTimer: SystemdUnitInfo | undefined,
  backupService: SystemdUnitInfo | undefined,
  now: Date,
  observedBeforeRev: number,
): AlertScope {
  const managedPrefixes = ["ops:backup-stale"];
  const timerActive = backupTimer?.activeState === "active";

  if (stamp.state === "missing") {
    if (!systemdOk) {
      return {
        managedPrefixes,
        active: [],
        preserveUids: new Set(["ops:backup-stale"]),
        observedBeforeRev,
        observedAt: now,
      };
    }
    if (!timerActive) {
      return { managedPrefixes, active: [], observedBeforeRev, observedAt: now };
    }

    const activeAgeMs = backupTimer?.activeEnterAt
      ? now.getTime() - backupTimer.activeEnterAt.getTime()
      : Infinity;
    const triggerAgeMs = backupTimer?.lastTriggerAt
      ? now.getTime() - backupTimer.lastTriggerAt.getTime()
      : null;

    const withinFirstDailyWindow = activeAgeMs <= BACKUP_STALE_MS;
    const firstBackupRunning =
      backupService?.activeState === "activating" &&
      activeAgeMs <= BACKUP_STALE_MS + BACKUP_FIRST_RUN_GRACE_MS;
    const firstTriggerInGrace =
      withinFirstDailyWindow &&
      (triggerAgeMs === null || triggerAgeMs <= BACKUP_FIRST_RUN_GRACE_MS);

    if (firstBackupRunning || firstTriggerInGrace) {
      return { managedPrefixes, active: [], observedBeforeRev, observedAt: now };
    }

    return {
      managedPrefixes,
      active: [
        {
          alert_uid: "ops:backup-stale",
          title: "Database backup stamp missing",
          message: "lcb-backup.timer is active, but no successful backup stamp was found.",
        },
      ],
      observedBeforeRev,
      observedAt: now,
    };
  }

  if (stamp.state === "unreadable") {
    return {
      managedPrefixes,
      active: [
        {
          alert_uid: "ops:backup-stale",
          title: "Database backup stamp unreadable",
          message: "The backup success stamp file could not be parsed or is incomplete.",
        },
      ],
      observedBeforeRev,
      observedAt: now,
    };
  }

  const ageMs = now.getTime() - stamp.completedAt.getTime();
  if (ageMs < -MAX_BACKUP_FUTURE_SKEW_MS) {
    return {
      managedPrefixes,
      active: [
        {
          alert_uid: "ops:backup-stale",
          title: "Database backup stamp timestamp invalid",
          message: `Backup stamp completedAt (${stamp.completedAt.toISOString()}) is too far in the future.`,
        },
      ],
      observedBeforeRev,
      observedAt: now,
    };
  }

  if (ageMs > BACKUP_STALE_MS) {
    return {
      managedPrefixes,
      active: [
        {
          alert_uid: "ops:backup-stale",
          title: "Database backup is stale",
          message: `Last successful backup completed ${stamp.completedAt.toISOString()} (${formatAge(ageMs)} ago, limit 26h).`,
        },
      ],
      observedBeforeRev,
      observedAt: now,
    };
  }

  return { managedPrefixes, active: [], observedBeforeRev, observedAt: now };
}

export async function runWatchdog(options: WatchdogOptions): Promise<WatchdogResult> {
  const clock = options.clock ?? (options.now ? () => options.now! : () => new Date());
  const checkNow = clock();
  const expectedTimers = options.expectedTimers ?? CORE_EXPECTED_TIMERS;
  const expectedServices = options.expectedServices ?? CORE_EXPECTED_SERVICES;
  const postgresTimeoutMs = options.postgresTimeoutMs ?? DEFAULT_POSTGRES_TIMEOUT_MS;
  const drainBudgetMs = options.drainBudgetMs ?? DEFAULT_WATCHDOG_DRAIN_BUDGET_MS;
  const urlConfigured = Boolean(options.url);

  // Capture state snapshot BEFORE checks start so concurrent OnFailure alerts opened while
  // checks are running (updatedRev > snapshot.rev) can never be resolved by a stale snapshot.
  const snapshot = await snapshotWatchdogState(options.watchdogDirectory, checkNow, options.lock);
  const restoredSet = new Set(options.restoreTimers ?? []);
  const retiredTimers = new Set([
    ...snapshot.retiredTimers.filter((timer) => !restoredSet.has(timer)),
    ...(options.retireTimers ?? []).filter((timer) => !restoredSet.has(timer)),
  ]);
  const stockScan = scanStockDirectorySlugs(options.stockDirectory);

  const preKnownTimers = [
    ...expectedTimers,
    ...snapshot.knownTimers,
    ...stockScan.shopSlugs.map((slug) => `lcb-stock-check@${slug}.timer`),
    "lcb-backup.timer",
  ].filter((timer) => !retiredTimers.has(timer));

  const activeFailedEntries = new Map<string, WatchdogAlertEntry>(
    Object.entries(snapshot.alerts)
      .filter(([uid, entry]) => entry.active && uid.startsWith("ops:unit-failed:"))
      .map(([uid, entry]) => [uid.slice("ops:unit-failed:".length), entry]),
  );

  const requestedSystemdUnits = [
    ...preKnownTimers,
    ...preKnownTimers.map((timer) => timer.replace(/\.timer$/, ".service")),
    ...expectedServices,
    ...activeFailedEntries.keys(),
    SELF_SERVICE_UNIT,
    "lcb-backup.service",
  ];

  const systemdObservedAt = clock();
  const [systemdRead, stockScope, postgresOutcome, backupStamp] = await Promise.all([
    readSystemdUnits(options.listUnits, requestedSystemdUnits),
    Promise.resolve().then(() =>
      checkStockFiles(options.stockDirectory, stockScan, urlConfigured, checkNow, snapshot.rev),
    ),
    checkPostgres(
      options.db,
      options.databaseUrl,
      options.queryPostgres,
      postgresTimeoutMs,
      checkNow,
      snapshot.rev,
    ),
    Promise.resolve().then(() => readBackupStamp(options.backupStampPath)),
  ]);

  const authoritativeShopSlugs = new Set([
    ...stockScan.shopSlugs,
    ...postgresOutcome.stockShopSlugs,
  ]);
  const authoritativeShopTimers = [...authoritativeShopSlugs].map(
    (slug) => `lcb-stock-check@${slug}.timer`,
  );

  const systemdEval = evaluateSystemd(systemdRead, {
    expectedTimers,
    expectedServices,
    knownTimers: snapshot.knownTimers,
    authoritativeShopTimers,
    retiredTimers,
    activeFailedEntries,
    now: systemdObservedAt,
    observedBeforeRev: snapshot.rev,
  });

  const backupScope = evaluateBackupFreshness(
    backupStamp,
    systemdRead.ok,
    systemdEval.backupTimer,
    systemdEval.backupService,
    checkNow,
    snapshot.rev,
  );

  // Auto-resolve ops:watchdog-state-corrupt only on a clean pass AFTER alerting was delivered.
  const stateIntegrityScope: AlertScope | undefined =
    !snapshot.repairedCorrupt &&
    snapshot.alerts[STATE_CORRUPT_ALERT_UID]?.active &&
    snapshot.alerts[STATE_CORRUPT_ALERT_UID].deliveredState === "alerting"
      ? {
          managedPrefixes: [STATE_CORRUPT_ALERT_UID],
          active: [],
          observedBeforeRev: snapshot.rev,
          observedAt: checkNow,
        }
      : undefined;

  const scopes: AlertScope[] = [
    systemdEval.scope,
    stockScope,
    postgresOutcome.scope,
    backupScope,
    ...(stateIntegrityScope ? [stateIntegrityScope] : []),
  ];

  await reconcileWatchdogState(options.watchdogDirectory, scopes, clock(), {
    lock: options.lock,
    addKnownTimers: systemdEval.discoveredTimers,
    retireTimers: options.retireTimers,
    restoreTimers: options.restoreTimers,
  });

  const drained = await drainWatchdogAlerts({
    directory: options.watchdogDirectory,
    url: options.url,
    clock,
    send: options.send,
    budgetMs: drainBudgetMs,
    lock: options.lock,
  });

  return {
    validUrl: drained.validUrl,
    activeAlerts: scopes.flatMap((scope) => scope.active),
    drained,
  };
}

/** @internal Exported for tests. */
export async function runWatchdogCli(
  argv: readonly string[],
  overrides: {
    watchdogDirectory?: string;
    stockDirectory?: string;
    backupStampPath?: string;
    url?: string;
    clock?: () => Date;
  } = {},
): Promise<boolean> {
  const {
    values: { "retire-timer": retireTimer, "restore-timer": restoreTimer },
  } = parseArgs({
    args: [...argv],
    options: {
      "retire-timer": { type: "string", multiple: true },
      "restore-timer": { type: "string", multiple: true },
    },
  });

  const watchdogDirectory = overrides.watchdogDirectory ?? WATCHDOG_STATE_DIRECTORY;
  const clock = overrides.clock ?? (() => new Date());

  if ((retireTimer && retireTimer.length > 0) || (restoreTimer && restoreTimer.length > 0)) {
    for (const unit of retireTimer ?? []) {
      if (!VALID_TIMER_UNIT.test(unit)) {
        console.error("Invalid timer unit name for --retire-timer.");
        return false;
      }
      await retireWatchdogTimer(watchdogDirectory, unit, clock());
      console.log(`Retired timer ${unit} from watchdog state.`);
    }
    for (const unit of restoreTimer ?? []) {
      if (!VALID_TIMER_UNIT.test(unit)) {
        console.error("Invalid timer unit name for --restore-timer.");
        return false;
      }
      await restoreWatchdogTimer(watchdogDirectory, unit, clock());
      console.log(`Restored timer ${unit} to watchdog monitoring.`);
    }
    return true;
  }

  const result = await runWatchdog({
    watchdogDirectory,
    stockDirectory: overrides.stockDirectory ?? STOCK_ALERT_DIRECTORY,
    backupStampPath: overrides.backupStampPath ?? resolveBackupStampPath(),
    url: overrides.url ?? process.env.LCB_ALERT_URL,
    clock: overrides.clock,
  });
  return result.validUrl;
}

if (import.meta.main) {
  try {
    const ok = await runWatchdogCli(process.argv.slice(2));
    if (!ok) process.exitCode = 1;
  } catch {
    console.error(`Watchdog failed. Check ${WATCHDOG_STATE_DIRECTORY}.`);
    process.exitCode = 1;
  }
}
