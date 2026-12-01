// How fast CI answers a push to a ready PR and what Blacksmith bills, against decision 21's
// bar, from GitHub's records of runs and jobs and from Blacksmith's own bill.
//   npm run ci:usage                                        the last 7 full UTC days
//   npm run ci:usage -- --from 2026-11-01 --to 2026-11-30   whole UTC days, both included
//   npm run ci:usage -- --check   also compares the window's pool minutes with `blacksmith
//                                 usage` and exits 1 when they are more than 1% apart
// It asks GitHub through `gh` and Blacksmith through ~/.local/bin/blacksmith, so it runs on
// the server: CI can't run Blacksmith's CLI.
// - An answer's time runs from GitHub creating a push's CI run to the end of the last job
//   that push started, in CI or in a check its changed files chose. First attempts only,
//   passes and failures both. A push that a newer push cancelled is left out and counted.
// - A pool minute is one minute of 2 vCPU: each job's runtime rounded up to a whole minute,
//   times vCPUs / 2, times 0.625 on ARM, as Blacksmith bills. A job that never got a runner
//   isn't billed. 10,000 a month are free, then each costs $0.002.
// - The month-end forecast is the budget guard's: the month so far plus the last 7 days'
//   daily rate times the days left, from GitHub's job records. Above it, the month so far
//   as Blacksmith bills it, and its sticky disks.
import { execFile, execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs, promisify } from "node:util";
import { z } from "zod";

const CI = ".github/workflows/ci.yml";
// The checks a push's changed files add beside CI, the one the budget guard keeps on longest
// first. Deep's workflow is not built yet.
const OPTIONAL_CHECKS = {
  deep: ".github/workflows/deep.yml",
  "every-word": ".github/workflows/every-word.yml",
} as const;
type Check = keyof typeof OPTIONAL_CHECKS;
const CHECKS = Object.keys(OPTIONAL_CHECKS) as Check[];

const DAY = 86_400_000;
const BAR_SECONDS = 240;
const STOP_SECONDS = 300;
const FREE_POOL_MINUTES = 10_000;
const DOLLARS_PER_POOL_MINUTE = 0.002;
const CHECK_TOLERANCE = 0.01;
// gh calls in flight at once: a month is about 2,000 of them.
const CALLS_AT_ONCE = 16;
const USAGE = "Usage: npm run ci:usage [-- [--from <YYYY-MM-DD>] [--to <YYYY-MM-DD>] [--check]]";

const GitHubJob = z.object({
  name: z.string(),
  run_attempt: z.number(),
  labels: z.array(z.string()),
  runner_name: z.string().nullable(),
  started_at: z.string().nullable(),
  completed_at: z.string().nullable(),
  conclusion: z.string().nullable(),
});
const GitHubRun = z.object({
  id: z.number(),
  path: z.string(),
  event: z.string(),
  head_sha: z.string(),
  head_branch: z.string().nullable(),
  created_at: z.string(),
  html_url: z.string(),
});
export type RunWithJobs = z.infer<typeof GitHubRun> & { jobs: z.infer<typeof GitHubJob>[] };

// One job as GitHub records it, from any attempt of its run.
export type Job = {
  workflow: string;
  name: string;
  run: number;
  attempt: number;
  // The CI run of the push to a PR this job answers; null on main and on a schedule.
  push: number | null;
  vcpus: number;
  started: number | null;
  completed: number | null;
  conclusion: string | null;
  pool: number;
};

// A push to a PR, as the CI run GitHub created for it.
export type Push = { run: number; branch: string | null; created: number; url: string };

export type Window = { from: number; to: number };
type Usage = { jobs: number; pool: number };
type Storage = { gbHours: number; dollars: number };
export type Bill = { month: Usage; storage: Storage | null; window: Usage | null };

// Blacksmith's labels name the vCPUs; GitHub's own runners bill no pool minutes.
function runner(labels: string[]): { vcpus: number; rate: number } {
  for (const label of labels) {
    const vcpus = label.match(/^blacksmith-(\d+)vcpu-/)?.[1];
    if (vcpus) return { vcpus: Number(vcpus), rate: label.endsWith("-arm") ? 0.625 : 1 };
  }
  return { vcpus: 0, rate: 0 };
}

function toJob(run: RunWithJobs, job: RunWithJobs["jobs"][number], push: number | null): Job {
  const { vcpus, rate } = runner(job.labels);
  const started = job.started_at === null ? null : Date.parse(job.started_at);
  const completed = job.completed_at === null ? null : Date.parse(job.completed_at);
  let pool = 0;
  if (job.runner_name && job.conclusion !== "skipped" && started !== null && completed !== null) {
    pool = Math.ceil(Math.max(0, completed - started) / 60_000) * (vcpus / 2) * rate;
  }
  return {
    workflow: run.path,
    name: job.name,
    run: run.id,
    attempt: job.run_attempt,
    push,
    vcpus,
    started,
    completed,
    conclusion: job.conclusion,
    pool,
  };
}

export function toRecords(runs: RunWithJobs[]): { jobs: Job[]; pushes: Push[] } {
  const ciRuns = new Map<string, RunWithJobs[]>();
  for (const run of runs) {
    if (run.path === CI && run.event === "pull_request") {
      ciRuns.set(run.head_sha, [...(ciRuns.get(run.head_sha) ?? []), run]);
    }
  }
  // GitHub creates every workflow's run for one push within seconds, so a run belongs to
  // the CI run on its commit that GitHub created nearest to it.
  const pushOf = (run: RunWithJobs): number | null => {
    if (run.event !== "pull_request") return null;
    const apart = (ci: RunWithJobs) =>
      Math.abs(Date.parse(ci.created_at) - Date.parse(run.created_at));
    const nearest = ciRuns.get(run.head_sha)?.reduce((a, b) => (apart(b) < apart(a) ? b : a));
    return nearest?.id ?? null;
  };
  return {
    jobs: runs.flatMap((run) => run.jobs.map((job) => toJob(run, job, pushOf(run)))),
    pushes: [...ciRuns.values()].flat().map((run) => ({
      run: run.id,
      branch: run.head_branch,
      created: Date.parse(run.created_at),
      url: run.html_url,
    })),
  };
}

const within = (time: number | null, window: Window) =>
  time !== null && time >= window.from && time < window.to;

const checkOf = (job: Job): Check | undefined =>
  CHECKS.find((check) => OPTIONAL_CHECKS[check] === job.workflow);

type Answer = { push: Push; seconds: number; last: Job; checks: Check[] };

// Each push to a ready PR in the window: answered, cancelled by a newer push, or still running.
function answers(pushes: Push[], jobs: Job[], window: Window) {
  const ranFor = new Map<number, Job[]>();
  for (const job of jobs) {
    if (job.push !== null && job.attempt === 1 && job.conclusion !== "skipped") {
      ranFor.set(job.push, [...(ranFor.get(job.push) ?? []), job]);
    }
  }
  const newerOnBranch = (push: Push, by: number) =>
    pushes.some(
      (newer) =>
        newer.branch === push.branch && newer.created > push.created && newer.created <= by,
    );
  const answered: Answer[] = [];
  let superseded = 0;
  let running = 0;
  for (const push of pushes) {
    const ran = ranFor.get(push.run) ?? [];
    // CI skips a draft PR's push.
    if (!within(push.created, window) || !ran.some((job) => job.run === push.run)) continue;
    if (
      ran.some((job) => job.conclusion === "cancelled" && newerOnBranch(push, job.completed ?? 0))
    ) {
      superseded++;
      continue;
    }
    const last = ran.reduce((a, b) =>
      (b.completed ?? Infinity) > (a.completed ?? Infinity) ? b : a,
    );
    if (last.completed === null) {
      running++;
      continue;
    }
    const checks = CHECKS.filter((check) => ran.some((job) => checkOf(job) === check));
    answered.push({
      push,
      seconds: Math.round((last.completed - push.created) / 1000),
      last,
      checks,
    });
  }
  return { answered, superseded, running };
}

// The nearest-rank percentile.
function percentile(values: number[], q: number): number | undefined {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
}

const poolMinutes = (jobs: Job[], window: Window) =>
  jobs.reduce((sum, job) => sum + (within(job.started, window) ? job.pool : 0), 0);

const monthStart = (now: number) => {
  const day = new Date(now);
  return Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1);
};

const dollars = (pool: number) => Math.max(0, pool - FREE_POOL_MINUTES) * DOLLARS_PER_POOL_MINUTE;

// The month so far plus the last 7 days' daily rate times the days left, for the required
// work and each optional check.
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
  jobs: Job[];
  pushes: Push[];
  window: Window;
  now: number;
  check: boolean;
  bill: Bill | { error: string };
}): { lines: string[]; failed: boolean } {
  const { jobs, pushes, window, now, check, bill } = input;
  const year = new Date(window.to - 1).getUTCFullYear();
  const lines = [`${dayName(window.from)} to ${dayName(window.to - 1)}, ${year}, UTC`];

  const { answered, superseded, running } = answers(pushes, jobs, window);
  const seconds = answered.map((answer) => answer.seconds);
  lines.push(
    `Pushes to ready PRs: ${answered.length} answered, ${superseded} cancelled by a newer push, ${running} still running`,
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
  const ciJobs = billed.filter((job) => job.workflow === CI && job.name === "CI");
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

async function gh(path: string): Promise<unknown> {
  const { stdout } = await call("gh", ["api", `repos/{owner}/{repo}/actions/${path}`], {
    // A page of 100 runs is a few megabytes, past Node's default of one.
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

async function inTurns<T, R>(items: T[], each: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const worker = async () => {
    for (let index = next++; index < items.length; index = next++) {
      results[index] = await each(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: CALLS_AT_ONCE }, worker));
  return results;
}

const RunsPage = z.object({ workflow_runs: z.array(GitHubRun) });
const JobsPage = z.object({ jobs: z.array(GitHubJob) });

// The UTC days, as YYYY-MM-DD, that overlap [from, to).
function utcDays(from: number, to: number): string[] {
  const days: string[] = [];
  for (let day = Math.floor(from / DAY) * DAY; day < to; day += DAY) {
    days.push(new Date(day).toISOString().slice(0, 10));
  }
  return days;
}

// Every run GitHub created on these UTC days, with every attempt's jobs.
async function readRuns(days: string[]): Promise<RunWithJobs[]> {
  // GitHub lists at most 1,000 runs for one query, so ask a day at a time.
  const runs = await inTurns(days, async (day) => {
    const found: z.infer<typeof GitHubRun>[] = [];
    for (let page = 1; ; page++) {
      const range = `${day}T00:00:00Z..${day}T23:59:59Z`;
      const { workflow_runs } = RunsPage.parse(
        await gh(`runs?created=${range}&per_page=100&page=${page}`),
      );
      found.push(...workflow_runs);
      if (workflow_runs.length < 100) return found;
    }
  });
  return inTurns(runs.flat(), async (run) => ({
    ...run,
    jobs: JobsPage.parse(await gh(`runs/${run.id}/jobs?filter=all&per_page=100`)).jobs,
  }));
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

const firstLine = (error: unknown) => {
  const stderr = String((error as { stderr?: unknown }).stderr ?? "").trim();
  return (stderr || (error as Error).message).split("\n")[0] ?? "";
};

// The window as whole UTC days, `to` included, or null when the arguments don't parse.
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
  // A day either side of the window catches a job that started past midnight and a newer
  // push that cancelled one; the forecast reads the month and the last 7 days.
  const days = new Set([
    ...utcDays(window.from - DAY, Math.min(window.to + DAY, now)),
    ...utcDays(Math.min(monthStart(now), now - 7 * DAY) - DAY, now),
  ]);
  let records;
  try {
    records = toRecords(await readRuns([...days]));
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
  const { lines, failed } = report({ ...records, window, now, check, bill });
  console.log(lines.join("\n"));
  return failed ? 1 : 0;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
