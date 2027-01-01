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
  activeState: string;
  subState: string;
  result: string;
  execMainStatus: string;
  execMainExitTimestamp: string;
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
  if (!trimmed || trimmed === "@0" || trimmed === "0") return "";
  if (/^@\d+$/.test(trimmed)) {
    const ms = Number(trimmed.slice(1)) * 1000;
    if (Number.isFinite(ms) && ms > 0) return new Date(ms).toISOString();
  }
  return trimmed;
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
      activeState: map.get("ActiveState") ?? "",
      subState: map.get("SubState") ?? "",
      result: map.get("Result") ?? "",
      execMainStatus: map.get("ExecMainStatus") ?? "",
      execMainExitTimestamp: formatEpochOrRaw(map.get("ExecMainExitTimestamp") ?? ""),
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
    activeState,
    subState,
    result,
    execMainStatus: fourthIsExitCode ? fourth : fifth,
    execMainExitTimestamp: formatEpochOrRaw(fourthIsExitCode ? fifth : fourth),
  };
}

function defaultInspectUnit(unit: string): FailedUnitStatus | undefined {
  const shown = spawnSync(
    "/usr/bin/systemctl",
    [
      "show",
      "--timestamp=unix",
      "--property=ActiveState,SubState,Result,ExecMainStatus,ExecMainExitTimestamp",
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
  const inspect = options.inspectUnit ?? defaultInspectUnit;
  let status: FailedUnitStatus | undefined;
  try {
    status = inspect(unit);
  } catch {
    status = undefined;
  }

  const alertUid = `ops:unit-failed:${unit}`;
  await openWatchdogAlert(
    directory,
    {
      alert_uid: alertUid,
      title: `Systemd unit failed: ${unit}`,
      message: describeFailure(status),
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
