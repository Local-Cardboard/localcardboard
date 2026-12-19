import { setTimeout as delay } from "node:timers/promises";
import { getSearchDaemon } from "@/lib/env";

// One line of the health answer. A later check may add a subject and fields of its own.
// No entry holds a path, a pid or an error text.
export interface HealthEntry {
  name: string;
  subject?: string;
  status: "ok" | "failed" | "stale" | "unused";
  [field: string]: unknown;
}

export interface HealthCheck {
  name: string;
  unusedWhenPostgresDown: boolean;
  run(setPendingStatus: (status: HealthEntry["status"]) => void): Promise<HealthEntry[]>;
}

export interface HealthReport {
  ok: boolean;
  searches: "daemon" | "postgres" | "unavailable";
  checks: HealthEntry[];
}

export interface HealthAnswer {
  report: HealthReport;
  // Whether a check was still waiting at the time limit.
  late: boolean;
}

// Waits `ms`, or less if the signal aborts first. Tests hand in their own.
export type Wait = (ms: number, signal: AbortSignal) => Promise<void>;

interface HealthOptions {
  checks: HealthCheck[];
  now?: () => number;
  wait?: Wait;
}

// Every check runs under this one limit.
export const HEALTH_LIMIT_MS = 2_000;
// One answer is kept this long and shared between callers.
const KEEP_MS = 5_000;

const realWait: Wait = (ms, signal) =>
  delay(ms, undefined, { signal, ref: false }).catch(() => undefined);

// Returns the health answer, worked out at most once every 5 s however many ask.
export function createHealth(options: HealthOptions): () => Promise<HealthAnswer> {
  const now = options.now ?? (() => performance.now());
  const wait = options.wait ?? realWait;
  let kept: { at: number; answer: Promise<HealthAnswer> } | undefined;
  return () => {
    const at = now();
    if (kept && at - kept.at < KEEP_MS) return kept.answer;
    const answer = runChecks(options.checks, wait);
    kept = { at, answer };
    return answer;
  };
}

async function runChecks(checks: HealthCheck[], wait: Wait): Promise<HealthAnswer> {
  const stop = new AbortController();
  let late = false;
  const limit = wait(HEALTH_LIMIT_MS, stop.signal).then(() => {
    if (!stop.signal.aborted) late = true;
  });
  const results = await Promise.all(
    checks.map(async (check) => {
      let pending: HealthEntry["status"] = "failed";
      const unfinished = (): HealthEntry[] => [{ name: check.name, status: pending }];
      const run = async () => check.run((status) => (pending = status));
      return Promise.race([run().catch(unfinished), limit.then(unfinished)]);
    }),
  );
  stop.abort();
  const postgresDown = results.some((entries) => entries.some(postgresFailed));
  const entries = checks.flatMap((check, k): HealthEntry[] =>
    postgresDown && check.unusedWhenPostgresDown
      ? [{ name: check.name, status: "unused" }]
      : results[k]!,
  );
  return {
    report: {
      ok: entries.every((entry) => entry.status === "ok" || entry.status === "unused"),
      searches: searchPath(postgresDown, entries),
      checks: entries,
    },
    late,
  };
}

function postgresFailed(entry: HealthEntry): boolean {
  return entry.name === "postgres" && entry.status === "failed";
}

function searchPath(postgresDown: boolean, entries: HealthEntry[]): HealthReport["searches"] {
  if (postgresDown) return "unavailable";
  const readers = entries.filter(({ name }) => name === "daemon" || name === "standby");
  if (readers.some(({ status }) => status === "ok")) return "daemon";
  if (readers.every(({ status }) => status === "unused")) return "postgres";
  try {
    return getSearchDaemon()?.fallback === "off" ? "unavailable" : "postgres";
  } catch {
    return "unavailable";
  }
}

export function healthStatus(report: HealthReport): 200 | 503 {
  return report.checks.some(postgresFailed) ? 503 : 200;
}
