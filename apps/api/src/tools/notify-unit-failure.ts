import { spawnSync } from "node:child_process";
import {
  drainWatchdogAlerts,
  openWatchdogAlert,
  WATCHDOG_STATE_DIRECTORY,
  type StateLockOptions,
} from "@/lib/watchdog-state";

// Triggered by systemd OnFailure=lcb-notify-failure@%n.service. Records ops:unit-failed:<unit>
// in /var/lib/lcb-watchdog/alerts.json and immediately attempts delivery to LCB_ALERT_URL.
// If the receiver is down or unset, lcb-watchdog.timer retries until delivered.

const VALID_UNIT_NAME = /^lcb-[a-z0-9@._-]+\.(service|timer)$/;
const SYSTEMCTL_TIMEOUT_MS = 2_000;
const NOTIFY_DRAIN_BUDGET_MS = 15_000;

/** @internal Exported for tests. */
export interface FailedUnitStatus {
  loadState?: string;
  activeState: string;
  subState: string;
  result: string;
  execMainCode?: string;
  execMainStatus: string;
  execMainExitTimestamp: string;
  invocationId?: string;
}

/** @internal Exported for tests. */
export interface NotifyUnitFailureOptions {
  unit: string | undefined;
  directory: string;
  url: string | undefined;
  clock?: () => Date;
  now?: Date;
  send?: typeof fetch;
  inspectUnit?: (unit: string) => FailedUnitStatus | undefined;
  lock?: StateLockOptions;
}

function formatEpochOrRaw(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "@0" || trimmed === "0" || trimmed === "n/a") return "";
  if (/^@\d+$/.test(trimmed)) {
    const ms = Number(trimmed.slice(1)) * 1000;
    if (Number.isFinite(ms) && ms > 0) return new Date(ms).toISOString();
  }
  return trimmed;
}

function parseTimestampIso(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isNaN(ms) || ms <= 0 ? null : new Date(ms).toISOString();
}

function isCleanExecMainExit(execMainCode: string | undefined, execMainStatus: string): boolean {
  if (execMainStatus !== "0") return false;
  const code = (execMainCode ?? "").trim().toLowerCase();
  return code === "" || code === "1" || code === "exited";
}

function isSupersededHealthy(status: FailedUnitStatus | undefined): boolean {
  if (!status || status.loadState !== "loaded") return false;
  if (status.activeState === "active") return true;
  return (
    status.activeState === "inactive" &&
    status.result === "success" &&
    isCleanExecMainExit(status.execMainCode, status.execMainStatus) &&
    parseTimestampIso(status.execMainExitTimestamp) !== null
  );
}

/** @internal Exported for tests. */
export function parseFailedUnitShow(stdout: string): FailedUnitStatus | undefined {
  const lines = stdout.split(/\r?\n/);
  const map = new Map<string, string>();
  for (const line of lines) {
    const eq = line.indexOf("=");
    if (eq > 0) {
      map.set(line.slice(0, eq), line.slice(eq + 1).trim());
    }
  }
  if (map.size > 0) {
    return {
      loadState: map.get("LoadState") ?? "",
      activeState: map.get("ActiveState") ?? "",
      subState: map.get("SubState") ?? "",
      result: map.get("Result") ?? "",
      execMainCode: map.get("ExecMainCode") ?? "",
      execMainStatus: map.get("ExecMainStatus") ?? "",
      execMainExitTimestamp: formatEpochOrRaw(map.get("ExecMainExitTimestamp") ?? ""),
      invocationId: map.get("InvocationID") ?? "",
    };
  }

  // Fallback for positional --value output (systemd emits ActiveState, SubState, Result,
  // ExecMainExitTimestamp, ExecMainStatus in D-Bus property order).
  const nonTrailing = lines.length > 0 && lines.at(-1) === "" ? lines.slice(0, -1) : lines;
  if (nonTrailing.length === 0 || nonTrailing.every((line) => line.trim() === "")) {
    return undefined;
  }
  const [activeState = "", subState = "", result = "", fourth = "", fifth = ""] = nonTrailing.map(
    (line) => line.trim(),
  );
  const fourthIsExitCode = /^\d+$/.test(fourth) && !/^\d+$/.test(fifth);
  return {
    loadState: "",
    activeState,
    subState,
    result,
    execMainCode: "",
    execMainStatus: fourthIsExitCode ? fourth : fifth,
    execMainExitTimestamp: formatEpochOrRaw(fourthIsExitCode ? fifth : fourth),
    invocationId: "",
  };
}

function defaultInspectUnit(unit: string): FailedUnitStatus | undefined {
  const shown = spawnSync(
    "/usr/bin/systemctl",
    [
      "show",
      "--timestamp=unix",
      "--property=LoadState,ActiveState,SubState,Result,ExecMainCode,ExecMainStatus,ExecMainExitTimestamp,InvocationID",
      unit,
    ],
    { encoding: "utf8", timeout: SYSTEMCTL_TIMEOUT_MS },
  );
  if (shown.error || shown.status !== 0) return undefined;
  return parseFailedUnitShow(shown.stdout);
}

function describeFailure(status: FailedUnitStatus | undefined): string {
  if (!status) return "Systemd unit failed (unit details unavailable).";
  const parts: string[] = [];
  if (status.activeState) {
    parts.push(`state ${status.activeState}${status.subState ? `/${status.subState}` : ""}`);
  }
  if (status.result) parts.push(`result ${status.result}`);
  if (status.execMainStatus) parts.push(`exit status ${status.execMainStatus}`);
  if (status.execMainExitTimestamp) parts.push(`exited ${status.execMainExitTimestamp}`);
  if (parts.length === 0) return "Systemd unit failed.";
  return `Unit failed (${parts.join(", ")}).`;
}

export async function notifyUnitFailure(options: NotifyUnitFailureOptions): Promise<boolean> {
  const { unit, directory, url, send, lock } = options;
  if (!unit || !VALID_UNIT_NAME.test(unit)) {
    console.error("Invalid systemd unit name for failure notification.");
    return false;
  }

  const clock = options.clock ?? (options.now ? () => options.now! : () => new Date());
  const observedAt = clock();
  const inspect = options.inspectUnit ?? defaultInspectUnit;
  let status: FailedUnitStatus | undefined;
  try {
    status = inspect(unit);
  } catch {
    status = undefined;
  }

  if (isSupersededHealthy(status)) {
    console.log(`Skipping stale failure alert for ${unit}: unit is already healthy.`);
    return true;
  }

  const alertUid = `ops:unit-failed:${unit}`;
  const failedAt = parseTimestampIso(status?.execMainExitTimestamp) ?? observedAt.toISOString();
  const failedInvocationId = status?.invocationId?.trim() || null;
  await openWatchdogAlert(
    directory,
    {
      alert_uid: alertUid,
      title: `Systemd unit failed: ${unit}`,
      message: describeFailure(status),
      failedAt,
      failedInvocationId,
    },
    clock(),
    lock,
  );

  const drained = await drainWatchdogAlerts({
    directory,
    url,
    clock,
    send,
    filterUids: new Set([alertUid]),
    budgetMs: NOTIFY_DRAIN_BUDGET_MS,
    lock,
  });
  return drained.validUrl;
}

if (import.meta.main) {
  try {
    const unit = process.argv[2];
    const url = process.env.LCB_ALERT_URL;
    const ok = await notifyUnitFailure({
      unit,
      directory: WATCHDOG_STATE_DIRECTORY,
      url,
    });
    if (!ok) process.exitCode = 1;
  } catch {
    console.error(`Can't record or send unit failure alert. Check ${WATCHDOG_STATE_DIRECTORY}.`);
    process.exitCode = 1;
  }
}
