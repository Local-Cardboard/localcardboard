import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { parse } from "yaml";
import { z } from "zod";

const ROOT = resolve(import.meta.dirname, "../..");
const CI = ".github/workflows/ci.yml";
const OPTIONAL_CHECKS = {
  deep: ".github/workflows/deep.yml",
  "every-word": ".github/workflows/every-word.yml",
} as const;
type Check = keyof typeof OPTIONAL_CHECKS;
const CHECKS = Object.keys(OPTIONAL_CHECKS) as Check[];

export const DAY = 86_400_000;
export const RERUN_DAYS = 30;
const BAR_SECONDS = 240;
const STOP_SECONDS = 300;
export const FREE_POOL_MINUTES = 10_000;
export const DOLLARS_PER_POOL_MINUTE = 0.002;
const CHECK_TOLERANCE = 0.01;
const CALLS_AT_ONCE = 16;
const USAGE = "Usage: npm run ci:usage [-- [--from <YYYY-MM-DD>] [--to <YYYY-MM-DD>] [--check]]";

const Time = z.string().refine((text) => Number.isFinite(Date.parse(text)), "not a time");
const GitHubJob = z.object({
  id: z.number(),
  name: z.string(),
  run_attempt: z.number(),
  labels: z.array(z.string()),
  runner_name: z.string().nullable(),
  started_at: Time.nullable(),
  completed_at: Time.nullable(),
  conclusion: z.string().nullable(),
});
const GitHubRun = z.object({
  id: z.number(),
  path: z.string(),
  event: z.string(),
  head_sha: z.string(),
  head_branch: z.string().nullable(),
  status: z.string(),
  conclusion: z.string().nullable(),
  created_at: Time,
  updated_at: Time,
  html_url: z.string(),
});
const GitHubPull = z.object({
  number: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
  head: z.object({ ref: z.string() }),
});
export type GitHubRun = z.infer<typeof GitHubRun>;
export type GitHubJob = z.infer<typeof GitHubJob>;
export type RunWithJobs = GitHubRun & { jobs: GitHubJob[] };
export type Pull = z.infer<typeof GitHubPull>;

export type Run = {
  id: number;
  workflow: string;
  pr: string | null;
  push: number | null;
  created: number;
  // GitHub lists no jobs for a run cancelled before its jobs were made, or still queued.
  jobless: "cancelled" | "queued" | null;
  url: string;
};

export type Job = {
  run: Run;
  name: string;
  attempt: number;
  vcpus: number;
  started: number | null;
  completed: number | null;
  conclusion: string | null;
  pool: number;
};

export type Window = { from: number; to: number };
type Usage = { jobs: number; pool: number };
type Storage = { gbHours: number; dollars: number };
export type Bill = { month: Usage; storage: Storage | null; window: Usage | null };

// Blacksmith's labels name the vCPUs; GitHub's own runners bill no pool minutes.
export function runner(labels: string[]): { vcpus: number; rate: number } {
  for (const label of labels) {
    const vcpus = label.match(/^blacksmith-(\d+)vcpu-/)?.[1];
    if (vcpus) return { vcpus: Number(vcpus), rate: label.endsWith("-arm") ? 0.625 : 1 };
  }
  return { vcpus: 0, rate: 0 };
}

export function billed(job: GitHubJob): number {
  const { vcpus, rate } = runner(job.labels);
  if (!job.runner_name || job.conclusion === "skipped") return 0;
  if (job.started_at === null || job.completed_at === null) return 0;
  const runtime = Math.max(0, Date.parse(job.completed_at) - Date.parse(job.started_at));
  return Math.ceil(runtime / 60_000) * (vcpus / 2) * rate;
}

function toJob(run: Run, job: GitHubJob): Job {
  return {
    run,
    name: job.name,
    attempt: job.run_attempt,
    vcpus: runner(job.labels).vcpus,
    started: job.started_at === null ? null : Date.parse(job.started_at),
    completed: job.completed_at === null ? null : Date.parse(job.completed_at),
    conclusion: job.conclusion,
    pool: billed(job),
  };
}

export function toRecords(listed: RunWithJobs[], pulls: Pull[]): { runs: Run[]; jobs: Job[] } {
  const unique = [...new Map(listed.map((run) => [run.id, run])).values()];
  const created = (run: { created_at: string }) => Date.parse(run.created_at);
  // GitHub empties a run's own pull_requests once its PR's branch is gone, so a run is for
  // the newest PR opened from its branch before it, or for its branch when none is listed.
  const prOf = (run: RunWithJobs): string | null => {
    if (run.event !== "pull_request") return null;
    const pull = pulls
      .filter((found) => found.head.ref === run.head_branch && created(found) <= created(run))
      .reduce<Pull | undefined>((a, b) => (a && created(a) > created(b) ? a : b), undefined);
    return pull ? `#${pull.number}` : `branch ${run.head_branch}`;
  };
  const prs = new Map(unique.map((run) => [run.id, prOf(run)]));
  const pairOf = (run: RunWithJobs) => {
    const pr = prs.get(run.id);
    return pr ? `${pr} ${run.head_sha}` : null;
  };
  const byPr = new Map<string, RunWithJobs[]>();
  for (const run of unique) {
    const pr = prs.get(run.id);
    if (pr && run.path === CI) byPr.set(pr, [...(byPr.get(pr) ?? []), run]);
  }
  const pushes = new Set<number>();
  const ciRuns = new Map<string, RunWithJobs[]>();
  for (const found of byPr.values()) {
    found.sort((a, b) => created(a) - created(b) || a.id - b.id);
    found.forEach((run, index) => {
      if (found[index - 1]?.head_sha !== run.head_sha) pushes.add(run.id);
      const pair = pairOf(run)!;
      ciRuns.set(pair, [...(ciRuns.get(pair) ?? []), run]);
    });
  }
  // GitHub creates every workflow's run for one push within seconds, so a run answers the
  // CI run for its PR's commit that GitHub created nearest to it, when that run is a push.
  const pushOf = (run: RunWithJobs): number | null => {
    const pair = pairOf(run);
    const found = pair ? ciRuns.get(pair) : undefined;
    if (!found) return null;
    const apart = (ci: RunWithJobs) => Math.abs(created(ci) - created(run));
    const nearest = run.path === CI ? run : found.reduce((a, b) => (apart(b) < apart(a) ? b : a));
    return pushes.has(nearest.id) ? nearest.id : null;
  };
  const seen = new Set<number>();
  const jobs: Job[] = [];
  const runs = unique.map((listedRun): Run => {
    const run: Run = {
      id: listedRun.id,
      workflow: listedRun.path,
      pr: prs.get(listedRun.id) ?? null,
      push: pushOf(listedRun),
      created: created(listedRun),
      jobless:
        listedRun.jobs.length > 0
          ? null
          : listedRun.conclusion === "cancelled"
            ? "cancelled"
            : listedRun.status === "completed"
              ? null
              : "queued",
      url: listedRun.html_url,
    };
    // A job GitHub lists on two pages is billed once.
    for (const job of listedRun.jobs) {
      if (!seen.has(job.id)) jobs.push(toJob(run, job));
      seen.add(job.id);
    }
    return run;
  });
  return { runs, jobs };
}

const within = (time: number | null, window: Window) =>
  time !== null && time >= window.from && time < window.to;

const checkOf = (job: Job): Check | undefined =>
  CHECKS.find((check) => OPTIONAL_CHECKS[check] === job.run.workflow);

type Answer = { push: Run; seconds: number; last: Job; checks: Check[] };

function answers(runs: Run[], jobs: Job[], window: Window, cancelling: ReadonlySet<string>) {
  const ranCi = new Set<number>();
  const ranFor = new Map<number, Job[]>();
  for (const job of jobs) {
    if (job.attempt !== 1 || job.conclusion === "skipped") continue;
    if (job.run.workflow === CI) ranCi.add(job.run.id);
    const { push } = job.run;
    if (push !== null) ranFor.set(push, [...(ranFor.get(push) ?? []), job]);
  }
  // GitHub stamps a run to the second, so of two runs made in one second the higher id is newer.
  const isNewer = (newer: Run, run: Run) =>
    newer.created > run.created || (newer.created === run.created && newer.id > run.id);
  const superseded = (job: Job) =>
    job.conclusion === "cancelled" &&
    cancelling.has(job.run.workflow) &&
    runs.some(
      (newer) =>
        newer.workflow === job.run.workflow &&
        newer.pr === job.run.pr &&
        isNewer(newer, job.run) &&
        newer.created <= (job.completed ?? Infinity),
    );
  const answered: Answer[] = [];
  let cancelled = 0;
  let kept = 0;
  let running = 0;
  let later = 0;
  const pushesOf = (jobless: Run["jobless"]) =>
    new Set(runs.filter((run) => run.jobless === jobless).map((run) => run.push));
  const queued = pushesOf("queued");
  const cancelledEarly = pushesOf("cancelled");
  for (const run of runs) {
    if (run.workflow !== CI || !run.pr || !within(run.created, window)) continue;
    if (!ranCi.has(run.id) && !run.jobless) continue;
    if (run.push !== run.id) {
      later++;
      continue;
    }
    const ran = ranFor.get(run.id) ?? [];
    if (cancelledEarly.has(run.id) || ran.some(superseded)) {
      cancelled++;
      continue;
    }
    if (queued.has(run.id)) {
      running++;
      continue;
    }
    const last = ran.reduce((a, b) =>
      (b.completed ?? Infinity) > (a.completed ?? Infinity) ? b : a,
    );
    if (last.completed === null) {
      running++;
      continue;
    }
    if (ran.some((job) => job.conclusion === "cancelled")) kept++;
    const checks = CHECKS.filter((check) => ran.some((job) => checkOf(job) === check));
    answered.push({
      push: run,
      seconds: Math.round((last.completed - run.created) / 1000),
      last,
      checks,
    });
  }
  return { answered, cancelled, kept, running, later };
}

function percentile(values: number[], q: number): number | undefined {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
}

const poolMinutes = (jobs: Job[], window: Window) =>
  jobs.reduce((sum, job) => sum + (within(job.started, window) ? job.pool : 0), 0);

export const monthStart = (now: number) => {
  const day = new Date(now);
  return Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1);
};

const dollars = (pool: number) => Math.max(0, pool - FREE_POOL_MINUTES) * DOLLARS_PER_POOL_MINUTE;

function forecast(jobs: Job[], now: number) {
  const month = { from: monthStart(now), to: now };
  const daysLeft = (monthStart(month.from + 32 * DAY) - now) / DAY;
  const parts = (["required", ...CHECKS] as const).map((part) => {
    const mine = jobs.filter((job) => (checkOf(job) ?? "required") === part);
    const soFar = poolMinutes(mine, month);
    const rate = poolMinutes(mine, { from: now - 7 * DAY, to: now }) / 7;
    return { part, soFar, rate, total: soFar + rate * daysLeft };
  });
  return { month: month.from, daysLeft, parts };
}

const count = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 1 });
const money = (value: number) => `$${value.toFixed(2)}`;
const dayName = (time: number) =>
  new Date(time).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function timesLine(label: string, found: Answer[]): string {
  const seconds = found.map((answer) => answer.seconds);
  if (found.length === 0) return `${label}: 0 runs`;
  const over = seconds.filter((value) => value > STOP_SECONDS).length;
  return `${label}: ${found.length}, p90 ${percentile(seconds, 0.9)} s, ${over} over ${STOP_SECONDS} s`;
}

export function report(input: {
  runs: Run[];
  jobs: Job[];
  cancelling: ReadonlySet<string>;
  window: Window;
  now: number;
  check: boolean;
  bill: Bill | { error: string };
}): { lines: string[]; failed: boolean } {
  const { runs, jobs, cancelling, window, now, check, bill } = input;
  const year = new Date(window.to - 1).getUTCFullYear();
  const lines = [`${dayName(window.from)} to ${dayName(window.to - 1)}, ${year}, UTC`];

  const { answered, cancelled, kept, running, later } = answers(runs, jobs, window, cancelling);
  const seconds = answered.map((answer) => answer.seconds);
  lines.push(
    `Pushes to ready PRs: ${answered.length} answered, ${cancelled} cancelled before they answered, ${running} still running`,
    `  answered with a cancelled job: ${kept} (a timeout, or no newer run for the PR cancelled it)`,
    `  later CI runs on a commit already pushed, not timed: ${later} (the PR reopened or marked ready)`,
  );
  lines.push(
    answered.length === 0
      ? "Time to every answer: no answers"
      : `Time to every answer: p90 ${percentile(seconds, 0.9)} s, p50 ${percentile(seconds, 0.5)} s (bar: p90 under ${BAR_SECONDS} s, none over ${STOP_SECONDS} s)`,
  );
  const slow = answered
    .filter((answer) => answer.seconds > STOP_SECONDS)
    .sort((a, b) => b.seconds - a.seconds);
  lines.push(`Over ${STOP_SECONDS} s: ${slow.length}`);
  for (const answer of slow) {
    lines.push(`  ${answer.seconds} s  ${answer.last.name}  ${answer.push.url}`);
  }
  for (const name of CHECKS) {
    lines.push(
      timesLine(
        `Pushes that ran ${name}`,
        answered.filter((answer) => answer.checks.includes(name)),
      ),
    );
  }

  const billed = jobs.filter((job) => job.pool > 0 && within(job.started, window));
  const ciJobs = billed.filter((job) => job.run.workflow === CI && job.name === "CI");
  const ciPool = poolMinutes(ciJobs, window);
  lines.push(
    ciJobs.length === 0
      ? "CI job: no billed jobs"
      : `CI job: mean ${(ciPool / ciJobs.length).toFixed(2)} pool minutes (billed jobs: ${count(ciJobs.length)})`,
  );
  const pool = poolMinutes(billed, window);
  lines.push(`Pool minutes: ${count(pool)} (billed jobs: ${count(billed.length)})`);

  const ahead = forecast(jobs, now);
  const monthName = new Date(ahead.month).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  if ("error" in bill) {
    lines.push(`${monthName} so far: Blacksmith's CLI didn't answer: ${bill.error}`);
  } else {
    const disks = bill.storage
      ? `; sticky disks ${count(bill.storage.gbHours)} GB-hours, ${money(bill.storage.dollars)} at list price`
      : "";
    lines.push(
      `${monthName} so far: Blacksmith bills ${count(bill.month.pool)} pool minutes, ${money(dollars(bill.month.pool))} past the ${count(FREE_POOL_MINUTES)} free${disks}`,
    );
  }
  const total = ahead.parts.reduce((sum, part) => sum + part.total, 0);
  const split = ahead.parts
    .map(
      (part) =>
        `${part.part === "required" ? "required work" : part.part} ${count(Math.round(part.total))}`,
    )
    .join(", ");
  lines.push(
    `Month-end forecast: ${count(Math.round(total))} pool minutes, ${money(dollars(total))}: ${split}`,
  );
  const soFar = ahead.parts.reduce((sum, part) => sum + part.soFar, 0);
  const rate = ahead.parts.reduce((sum, part) => sum + part.rate, 0);
  lines.push(
    `  month so far ${count(soFar)} + 7-day rate ${count(rate)} a day x ${ahead.daysLeft.toFixed(2)} days left, from GitHub's job records`,
  );

  if (!check) return { lines, failed: false };
  if ("error" in bill || bill.window === null) {
    lines.push("Check: no answer from blacksmith usage");
    return { lines, failed: true };
  }
  const there = bill.window;
  const apart = there.pool === 0 ? (pool === 0 ? 0 : Infinity) : (pool - there.pool) / there.pool;
  lines.push(
    `Check: ${count(pool)} pool minutes here, ${count(there.pool)} in blacksmith usage (billing minutes / 2), ${(apart * 100).toFixed(2)}% apart; jobs: ${count(billed.length)} here, ${count(there.jobs)} there`,
  );
  return { lines, failed: Math.abs(apart) > CHECK_TOLERANCE };
}

const call = promisify(execFile);

// The headers of GitHub's answer by lowercase name, from `gh api --include`: the status line,
// the headers, then a blank line and the body.
function headers(answer: string): Map<string, string> {
  const [top = ""] = answer.split(/\r?\n\r?\n/);
  return new Map(
    top
      .split(/\r?\n/)
      .slice(1)
      .map((line) => {
        const at = line.indexOf(":");
        return [line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()];
      }),
  );
}

export type Calls = { remaining: number; reset: number };

export function callsIn(answer: string): Calls | null {
  const found = headers(answer);
  const remaining = Number(found.get("x-ratelimit-remaining"));
  const reset = Number(found.get("x-ratelimit-reset"));
  return Number.isFinite(remaining) && Number.isFinite(reset) ? { remaining, reset } : null;
}

let calls: Calls | null = null;
export const callsLeft = (): Calls | null => calls;
function noteCalls(answer: string): void {
  const found = callsIn(answer);
  if (found && (!calls || found.reset > calls.reset || found.remaining < calls.remaining)) {
    calls = found;
  }
}

export const CALL_SECONDS = 10;

export type Ask = (
  path: string,
  method?: "PUT" | "POST",
  fields?: Record<string, string>,
  signal?: AbortSignal,
) => Promise<unknown>;

export const gh: Ask = async (path, method, fields = {}, signal) => {
  const limit = new AbortController();
  const timer = setTimeout(
    () => limit.abort(new Error(`GitHub didn't answer in ${CALL_SECONDS} s`)),
    CALL_SECONDS * 1000,
  );
  const stop = signal ? AbortSignal.any([signal, limit.signal]) : limit.signal;
  const flags = [
    ...(method ? ["-X", method] : []),
    ...Object.entries(fields).flatMap(([key, value]) => ["-f", `${key}=${value}`]),
  ];
  const args = ["api", "--include", `repos/{owner}/{repo}/${path}`, ...flags];
  let answer: string;
  try {
    // A page of 100 runs is a few megabytes, past Node's default of one.
    ({ stdout: answer } = await call("gh", args, {
      maxBuffer: 64 * 1024 * 1024,
      signal: stop,
      killSignal: "SIGKILL",
    }));
  } catch (error) {
    if (!stop.aborted) throw error;
    throw new Error(`gh api ${path}: ${firstLine(stop.reason)}`);
  } finally {
    clearTimeout(timer);
  }
  noteCalls(answer);
  const body = answer
    .split(/\r?\n\r?\n/)
    .slice(1)
    .join("\n\n");
  return body.trim() ? JSON.parse(body) : null;
};

export type Listing<T> = { found: T[]; failed: string[] };

function statusOf(error: unknown): number | null {
  const answer = String((Object(error) as { stdout?: unknown }).stdout ?? "");
  const status = answer.match(/^HTTP\/\S+ (\d{3})/)?.[1];
  return status ? Number(status) : null;
}

function fit<T>(schema: z.ZodType<T>, body: unknown, path: string): T {
  const read = schema.safeParse(body);
  if (read.success) return read.data;
  const [first] = read.error.issues;
  throw new Error(
    `GitHub's answer to ${path} doesn't fit: ${first?.path.join(".") || "the answer"}: ${first?.message}`,
  );
}

// GitHub's answer for `path`, read by `schema`, asked once more when the call fails or its
// answer doesn't fit, so one failure leaves nothing unread. A 403 or 429, as GitHub refuses a
// rate limit, isn't asked again. A second failure throws.
export async function twice<T>(ask: Ask, path: string, schema: z.ZodType<T>): Promise<T> {
  const once = async () => fit(schema, await ask(path), path);
  try {
    return await once();
  } catch (error) {
    const status = statusOf(error);
    if (status === 403 || status === 429) throw error;
    return once();
  }
}

async function allPages<T>(
  path: string,
  schema: z.ZodType<T[]>,
  more: (page: T[]) => boolean = () => true,
  ask: Ask = gh,
): Promise<Listing<T> & { status: number | null }> {
  const found: T[] = [];
  for (let page = 1; ; page++) {
    let items: T[];
    try {
      items = await twice(ask, `${path}&per_page=100&page=${page}`, schema);
    } catch (error) {
      return { found, failed: [firstLine(error)], status: statusOf(error) };
    }
    found.push(...items);
    if (items.length < 100 || !more(items)) return { found, failed: [], status: null };
  }
}

function whole<T>({ found, failed }: Listing<T>): T[] {
  if (failed.length) throw new Error(failed[0]);
  return found;
}

export async function inTurns<T, R>(items: T[], each: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const worker = async () => {
    for (let index = next++; index < items.length; index = next++) {
      try {
        results[index] = await each(items[index] as T);
      } catch (error) {
        next = items.length;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: CALLS_AT_ONCE }, worker));
  return results;
}

const RunsPage = z.object({ total_count: z.number(), workflow_runs: z.array(GitHubRun) });
const JobsPage = z.object({ jobs: z.array(GitHubJob) }).transform((page) => page.jobs);
const PullsPage = z.array(GitHubPull);

export function utcDays(from: number, to: number): string[] {
  const days: string[] = [];
  for (let day = Math.floor(from / DAY) * DAY; day < to; day += DAY) {
    days.push(new Date(day).toISOString().slice(0, 10));
  }
  return days;
}

const second = (time: number) => new Date(time).toISOString().replace(/\.\d{3}Z$/, "Z");

async function listCreated(from: number, to: number, ask: Ask): Promise<Listing<GitHubRun>> {
  const range = `${second(from)}..${second(to)}`;
  let page: z.infer<typeof RunsPage>;
  try {
    page = await twice(ask, `actions/runs?created=${range}&per_page=100&page=1`, RunsPage);
  } catch (error) {
    return { found: [], failed: [firstLine(error)] };
  }
  const { total_count, workflow_runs } = page;
  if (total_count <= workflow_runs.length) return { found: workflow_runs, failed: [] };
  if (from === to) {
    return {
      found: workflow_runs,
      failed: [
        `GitHub counts ${total_count} runs created at ${second(from)}, more than the 100 a page lists`,
      ],
    };
  }
  const middle = from + Math.floor((to - from) / 2_000) * 1_000;
  const halves = [await listCreated(from, middle, ask), await listCreated(middle + 1_000, to, ask)];
  const found = halves.flatMap((half) => half.found);
  const failed = halves.flatMap((half) => half.failed);
  const listed = new Set(found.map((run) => run.id));
  const kept = failed.length ? workflow_runs.filter((run) => !listed.has(run.id)) : [];
  return { found: [...found, ...kept], failed };
}

export type DayListing = Listing<GitHubRun> & { day: string };

export function listRuns(days: string[], ask: Ask = gh): Promise<DayListing[]> {
  return inTurns(days, async (day) => {
    const start = Date.parse(`${day}T00:00:00Z`);
    return { day, ...(await listCreated(start, start + DAY - 1_000, ask)) };
  });
}

export type Jobs = Listing<GitHubJob> & { gone: boolean };

export async function readJobs(run: number, ask: Ask = gh): Promise<Jobs> {
  const path = `actions/runs/${run}/jobs?filter=all`;
  const { found, failed, status } = await allPages(path, JobsPage, undefined, ask);
  const gone = status === 404;
  return { found, failed: gone ? [] : failed, gone };
}

async function readRuns(days: string[], jobsFrom: number): Promise<RunWithJobs[]> {
  const listed = await listRuns(days);
  const runs = whole({
    found: listed.flatMap((day) => day.found),
    failed: listed.flatMap((day) => day.failed),
  });
  const read = await inTurns(runs, async (run) => {
    if (Date.parse(run.updated_at) < jobsFrom) return { ...run, jobs: [] };
    const jobs = await readJobs(run.id);
    return jobs.gone ? null : { ...run, jobs: whole(jobs) };
  });
  return read.filter((run) => run !== null);
}

async function readPulls(from: number): Promise<Pull[]> {
  return whole(
    await allPages(
      "pulls?state=all&sort=updated&direction=desc",
      PullsPage,
      (page) => Date.parse(page.at(-1)!.updated_at) >= from,
    ),
  );
}

const Cancelling = z.object({ concurrency: z.object({ "cancel-in-progress": z.literal(true) }) });

function cancellingWorkflows(paths: Iterable<string>): Set<string> {
  const cancels = (path: string) => {
    let text;
    try {
      text = readFileSync(join(ROOT, path), "utf8");
    } catch {
      return false;
    }
    return Cancelling.safeParse(parse(text)).success;
  };
  return new Set([...paths].filter(cancels));
}

const BlacksmithUsage = z.object({
  summary: z.object({ jobs: z.number(), billing_minutes: z.number() }),
});
const BlacksmithStorage = z.object({
  summary: z.object({
    gb_hours: z.number(),
    estimated_cost_usd: z.number(),
  }),
});

function blacksmith(args: string[], from: number, to: number): unknown {
  const time = (at: number) => new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z");
  const out = execFileSync(
    join(homedir(), ".local/bin/blacksmith"),
    [...args, "--start-time", time(from), "--end-time", time(to), "--format", "json"],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, BLACKSMITH_DISABLE_AUTO_UPDATE: "1" },
    },
  );
  return JSON.parse(out);
}

function readBill(window: Window | null, now: number): Bill {
  const usage = (from: number, to: number): Usage => {
    const { summary } = BlacksmithUsage.parse(blacksmith(["usage"], from, to));
    return { jobs: summary.jobs, pool: summary.billing_minutes / 2 };
  };
  let storage: Storage | null = null;
  try {
    const { summary } = BlacksmithStorage.parse(
      blacksmith(["usage", "storage"], monthStart(now), now),
    );
    storage = { gbHours: summary.gb_hours, dollars: summary.estimated_cost_usd };
  } catch {
    // Sticky disks show only when the CLI reports them.
  }
  return {
    month: usage(monthStart(now), now),
    storage,
    window: window && usage(window.from, window.to),
  };
}

export const firstLine = (error: unknown) => {
  const { stderr, message } = Object(error) as { stderr?: unknown; message?: unknown };
  return (String(stderr ?? "").trim() || String(message ?? error)).split("\n")[0] ?? "";
};

function readOptions(args: string[]): { window: Window; check: boolean } | null {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: { from: { type: "string" }, to: { type: "string" }, check: { type: "boolean" } },
    }));
  } catch {
    return null;
  }
  const day = (text: string) => {
    const time = Date.parse(`${text}T00:00:00Z`);
    return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === text ? time : NaN;
  };
  const to = values.to === undefined ? Math.floor(Date.now() / DAY) * DAY : day(values.to) + DAY;
  const from = values.from === undefined ? to - 7 * DAY : day(values.from);
  if (!(from < to)) return null;
  return { window: { from, to }, check: values.check ?? false };
}

async function main(args: string[]): Promise<number> {
  const options = readOptions(args);
  if (!options) {
    console.log(USAGE);
    return 2;
  }
  const { window, check } = options;
  const now = Date.now();
  const forecastFrom = Math.min(monthStart(now), now - 7 * DAY);
  const days = [
    ...new Set([
      ...utcDays(window.from - RERUN_DAYS * DAY, Math.min(window.to + DAY, now)),
      ...utcDays(forecastFrom - RERUN_DAYS * DAY, now),
    ]),
  ];
  let records;
  try {
    const [runs, pulls] = await Promise.all([
      readRuns(days, Math.min(window.from, forecastFrom)),
      readPulls(Date.parse(`${days.toSorted()[0]}T00:00:00Z`)),
    ]);
    records = toRecords(runs, pulls);
  } catch (error) {
    console.log(`Couldn't read CI's runs: ${firstLine(error)}`);
    return 1;
  }
  let bill: Bill | { error: string };
  try {
    bill = readBill(check ? window : null, now);
  } catch (error) {
    bill = { error: firstLine(error) };
  }
  const cancelling = cancellingWorkflows(new Set(records.runs.map((run) => run.workflow)));
  const { lines, failed } = report({ ...records, cancelling, window, now, check, bill });
  console.log(lines.join("\n"));
  return failed ? 1 : 0;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
