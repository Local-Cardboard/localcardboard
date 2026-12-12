import { setTimeout as delay } from "node:timers/promises";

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
  // When Postgres can't be read, a check that reads it gives one unused entry instead.
  readsPostgres: boolean;
  run(): Promise<HealthEntry[]>;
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

// Every check runs under this one limit. A check still waiting then counts as failed.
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
      const failed: HealthEntry[] = [{ name: check.name, status: "failed" }];
      // A check that throws before it returns a promise fails alone, not the whole answer.
      const ran = new Promise<HealthEntry[]>((resolve) => resolve(check.run())).catch(() => failed);
      return Promise.race([ran, limit.then(() => failed)]);
    }),
  );
  stop.abort();
  const postgresDown = results.some((entries) =>
    entries.some((entry) => entry.name === "postgres" && entry.status === "failed"),
  );
  const entries = checks.flatMap((check, k): HealthEntry[] =>
    postgresDown && check.readsPostgres ? [{ name: check.name, status: "unused" }] : results[k]!,
  );
  const daemon = entries.find((entry) => entry.name === "daemon");
  const unavailable =
    daemon && daemon.status !== "unused" && process.env.LCB_SEARCH_FALLBACK === "off";
  return {
    report: {
      ok: entries.every((entry) => entry.status === "ok" || entry.status === "unused"),
      searches: daemon?.status === "ok" ? "daemon" : unavailable ? "unavailable" : "postgres",
      checks: entries,
    },
    late,
  };
}

// Only a failed postgres entry turns the answer into 503.
export function healthStatus(report: HealthReport): 200 | 503 {
  const postgresDown = report.checks.some(
    (entry) => entry.name === "postgres" && entry.status === "failed",
  );
  return postgresDown ? 503 : 200;
}
