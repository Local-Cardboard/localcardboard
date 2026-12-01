// The budget guard (decision 21): every 6 hours, on GitHub's own runner, it keeps
// Blacksmith's month under $15 by turning optional checks off until the 1st.
// .github/workflows/budget-guard.yml runs it in steps, saving its snapshot to the Actions
// cache after each decision and again at the end:
//   npx tsx src/tools/budget-guard.ts keys     names this run's cache keys
//   npx tsx src/tools/budget-guard.ts prepare  decides, before any reading, what follows
//                                              from the snapshot and the date alone: a
//                                              change an earlier run saved, every check off
//                                              when the snapshot is lost, the guard's own
//                                              stops back on when a month begins
//   npx tsx src/tools/budget-guard.ts plan     reads GitHub's job records and decides which
//                                              checks go off
//   npx tsx src/tools/budget-guard.ts apply    makes the changes the step before decided
// A decision is saved with its changes before apply makes them, so a run stopped in between
// leaves them for the next run, whose prepare makes them first.
// - The rule, for each check still on, highest priority first: it stays on only while the
//   month so far, plus the 7-day daily rate of the required work and of each
//   higher-priority check still on times the days left, plus its own rate for 6 hours,
//   plus the jobs in flight, is below 17,150 pool minutes ($15 buys 17,500; 2% is the
//   reserve). At or above it, the check goes off until the 1st. Each check is judged on its
//   own forecast, as the plan's model.mjs judges it.
// - Spend: every Blacksmith job priced as `npm run ci:usage` prices it, in the UTC month it
//   started. A job queued or running counts as its timeout-minutes times vCPUs / 2, once.
// - "Still on" is the workflow's state in GitHub, read each run before the read. A workflow
//   off that the snapshot doesn't list is a manual stop, left alone. Right before turning one
//   off the guard reads its state again: found off by then, someone stopped it by hand while
//   the guard read, and it stays a manual stop, with no issue. One the guard turned off that
//   someone turned back on is theirs until the 1st: it stays on, its spend counts as any
//   check's on does, and found off again it is a manual stop.
// - Each call to GitHub is one of two kinds (`GitHub`, below). The workflows' states and the
//   switches must succeed: a failure fails the job, and the next run makes the change saved
//   before it. Every other read is best effort: a failure of any kind never stops the run
//   from deciding, saving and applying.
// - The read stops 3 minutes into the job, when one of its calls fails, or with RESERVE of
//   GITHUB_TOKEN's calls left for the rest of the run, and the next run carries on from
//   there. A run whose jobs fail in two reads in a row is read past without them, with a
//   warning. What it read is a lower bound on the month, so a stop decided on it stands; a
//   check comes back on only on the 1st, or once a lost month is read in full.
// - With no snapshot it can't tell its own stops from anyone's. It turns every check off,
//   reads the month again over as many runs as that takes, then applies the rule to every
//   check, so a manual stop needs redoing.
// - It sends each event it raised (a check turned off, a lost snapshot) to the failure alert
//   on every run until a run's Tell Linear job for it is known to have succeeded. The alert
//   files a title once, in any state, so a stopped run, a Linear error or a failed lookup of
//   those jobs delays the issue, and never loses or doubles it.
// For planted runs: GUARD_NOW (an ISO time) moves the clock, GUARD_LINE the line,
// GUARD_READ_SECONDS how long into the job the read may go on, and GUARD_RESERVE the calls
// the read leaves.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import {
  billed,
  callsLeft,
  DAY,
  DOLLARS_PER_POOL_MINUTE,
  FREE_POOL_MINUTES,
  firstLine,
  type GitHubJob,
  type GitHubRun,
  gh,
  inTurns,
  listRuns,
  monthStart,
  readJobs,
  RERUN_DAYS,
  runner,
  utcDays,
} from "./ci-usage";

const ROOT = resolve(import.meta.dirname, "../..");
const SNAPSHOT = join(ROOT, ".budget-guard/snapshot.json");
const LIMIT_DOLLARS = 15;
const CAP = FREE_POOL_MINUTES + LIMIT_DOLLARS / DOLLARS_PER_POOL_MINUTE;
const LINE = CAP * 0.98;
// The guard's schedule: a check it leaves on runs at least this long before the next look.
const STEP_DAYS = 0.25;
// How long into the job the read may go on, inside its 5-minute timeout: setup took 12 s and
// the steps after the read 4 s on Dec 1, 2026, and listing 38 days and 700 runs' jobs 45 s.
const READ_SECONDS = 180;
// GITHUB_TOKEN's calls, shared by every workflow in the repo (15,000 an hour on Dec 1, 2026),
// that the read leaves. After it, the run reads each check's state again and turns it off, two
// calls per check, and the failure alert reads a few of the run's records. Before the read
// stops it can spend up to 140 more: its listing, up to 2 pages a day for 70 days, and 16
// calls in flight.
const RESERVE = 200;
// GitHub's updated_at can trail the change it records by a moment.
const SLACK = 5 * 60_000;

// A commit to run a check on, and the branch that names it.
export type Head = { ref: string; sha: string };

// An optional check the guard may turn off: a workflow that holds nothing but that check,
// since turning it off stops all of it.
type Guarded = {
  name: string;
  workflow: string;
  // What a merge goes without while it is off, for the Linear issue.
  off: string;
  // The heads to run the check on when the guard turns it back on at the month's start, from
  // when it went off. Deep on PRs (PR 10) names each open ready PR whose head changed the
  // prover's inputs since then. Best effort: when it fails, the guard dispatches none, and
  // each PR's next push runs the check.
  catchUp?: (offSince: number) => Promise<Head[]>;
};

// Highest priority first: the guard judges each check after those above it. Deep on PRs
// (PR 10), then every-word on PRs (PR 11), join as their workflows land. every-word.yml isn't
// listed: it also runs nightly and on main, which turning it off would stop, and it runs on
// GitHub's own runner, so it spends no pool minutes.
const GUARDED: readonly Guarded[] = [];

const Change = z.object({
  check: z.string(),
  workflow: z.string(),
  to: z.enum(["on", "off"]),
  // When a check turned back on at the month's start went off.
  offSince: z.number().optional(),
  // When the change was first saved, by the runner's clock: a dispatch for it made since
  // then is one an earlier try made.
  saved: z.number(),
  // The title of the event a stop raised: it goes with the stop if someone made it by hand.
  event: z.string().optional(),
});
const Event = z.object({
  title: z.string(),
  text: z.string(),
  // The workflow a stop turned off: its event goes with the stop if that never took effect.
  workflow: z.string().optional(),
});
const Stop = z.object({ check: z.string(), workflow: z.string(), at: z.number() });
const Snapshot = z.object({
  version: z.literal(2),
  // The UTC month `off` and `overridden` belong to, as YYYY-MM.
  month: z.string(),
  // When a lost snapshot's month began to be read again, while that is under way.
  rebuilding: z.number().nullable(),
  // Every run GitHub updated before this has been read, but one whose jobs failed in two reads
  // in a row.
  since: z.number(),
  // The run whose jobs failed when the last read stopped there, until a read asks again: a
  // second failure skips it.
  stuck: z.number().nullable(),
  // Every Blacksmith job that ended, started since the earlier of the month's start and 7
  // days ago, priced in pool minutes.
  jobs: z.array(
    z.object({ id: z.number(), workflow: z.string(), started: z.number(), pool: z.number() }),
  ),
  // Blacksmith jobs queued or running when last seen, at their reservation.
  running: z.array(z.object({ id: z.number(), reserve: z.number(), seen: z.number() })),
  // The checks this guard turned off this month, and when.
  off: z.array(Stop),
  // Workflows it turned off this month that someone turned back on: theirs until the 1st.
  overridden: z.array(z.string()),
  // What it raised that no Tell Linear job is known to have filed: sent on every run.
  events: z.array(Event),
  // The run that last sent `events`, whose jobs the next run reads to see which got through.
  sent: z.number().nullable(),
  // Changes decided and saved but maybe not made: the next step or run makes them.
  changes: z.array(Change),
});
export type Snapshot = z.infer<typeof Snapshot>;
type Change = z.infer<typeof Change>;
type Event = z.infer<typeof Event>;
type Reading = Pick<Snapshot, "since" | "stuck" | "jobs" | "running">;
type Named = { check: string; workflow: string };

// A best-effort read: what GitHub answered, or why it didn't.
export type Tried<T> = { value: T } | { failed: string };

export async function tried<T>(call: () => Promise<T>): Promise<Tried<T>> {
  try {
    return { value: await call() };
  } catch (error) {
    return { failed: firstLine(error) };
  }
}

// What the guard asks of GitHub, each call one of GITHUB_TOKEN's hourly 15,000, in two kinds
// by what a failure costs.
export type GitHub = {
  // Must succeed: each workflow's state, and the switches. Any failure throws and fails the
  // job. Each switch is saved as pending before it is made, so the next run makes it.
  states: (workflows: Iterable<string>) => Promise<Map<string, boolean>>;
  turn: (workflow: string, to: "on" | "off") => Promise<void>;
  dispatch: (workflow: string, ref: string) => Promise<void>;
  // Best effort: every other read. Any failure, a rate limit of either kind, a 5xx or the
  // network, comes back as `failed`, never thrown, and the run decides, saves and applies on
  // what it has: the month read so far is a lower bound, an event whose job can't be read
  // counts as not told and is sent again, and a head that can't be checked counts as not run
  // and is dispatched.
  runs: (days: string[]) => Promise<Tried<GitHubRun[]>>;
  jobs: (run: number) => Promise<Tried<GitHubJob[]>>;
  // Whether `workflow` has a run for `sha` that GitHub created at `since` or later.
  ranSince: (workflow: string, sha: string, since: number) => Promise<Tried<boolean>>;
  // The calls left this hour by GitHub's answers so far, null before any; it asks nothing.
  left: () => number | null;
};

const monthKey = (time: number) => new Date(time).toISOString().slice(0, 7);
const lookFrom = (now: number) => Math.min(monthStart(now), now - 7 * DAY);
const nextMonth = (now: number) => monthStart(monthStart(now) + 32 * DAY);
const count = (value: number) => Math.round(value).toLocaleString("en-US");
const dayName = (time: number) =>
  new Date(time).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
const monthName = (time: number) =>
  new Date(time).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const names = (checks: { name: string }[]) =>
  checks.map((check) => check.name).join(checks.length === 2 ? " and " : ", ");
const named = (check: Guarded): Named => ({ check: check.name, workflow: check.workflow });
const change = (
  check: Named,
  to: "on" | "off",
  saved: number,
  extra: Pick<Change, "offSince" | "event"> = {},
): Change => ({ check: check.check, workflow: check.workflow, to, saved, ...extra });

// Turn-offs the lowest priority first, then turn-ons the highest first, so a run stopped
// partway leaves the higher checks on longest.
function ordered(changes: readonly Change[], checks: readonly Guarded[]): Change[] {
  const rank = (found: Change) => {
    const at = checks.findIndex((check) => check.workflow === found.workflow);
    return at < 0 ? checks.length : at;
  };
  return [
    ...changes.filter((found) => found.to === "off").toSorted((a, b) => rank(b) - rank(a)),
    ...changes.filter((found) => found.to === "on").toSorted((a, b) => rank(a) - rank(b)),
  ];
}

type WorkflowJob = { name?: string; uses?: string; "timeout-minutes"?: unknown };

// Each workflow's jobs, by the name GitHub gives them, with their timeout-minutes, from this
// checkout. A job that calls a workflow here (`uses: ./.github/workflows/<file>`) runs that
// workflow's jobs as `<its name> / <the called job's name>`. A job none matches takes the
// longest in its workflow and every workflow it calls; a workflow not here, the longest of all.
export function timeouts(dir: string): (workflow: string, job: string) => number {
  const files = new Map<string, Record<string, WorkflowJob>>();
  for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
    files.set(
      file,
      (parse(readFileSync(join(dir, file), "utf8")) as { jobs: Record<string, WorkflowJob> }).jobs,
    );
  }
  const jobsOf = (file: string, calling: string[]): Map<string, number> => {
    const found = new Map<string, number>();
    for (const [id, job] of Object.entries(files.get(file) ?? {})) {
      const name = job.name ?? id;
      const called = job.uses?.match(/^\.\/\.github\/workflows\/([^/]+)$/)?.[1];
      if (called && !calling.includes(called)) {
        for (const [inner, minutes] of jobsOf(called, [...calling, called])) {
          found.set(`${name} / ${inner}`, minutes);
        }
      }
      const minutes = job["timeout-minutes"];
      if (typeof minutes === "number") found.set(name, minutes);
    }
    return found;
  };
  const byPath = new Map(
    [...files.keys()].map((file) => [`.github/workflows/${file}`, jobsOf(file, [file])]),
  );
  const longest = (found: Map<string, number>) => Math.max(0, ...found.values());
  const all = Math.max(0, ...[...byPath.values()].map(longest));
  return (workflow, job) => {
    const found = byPath.get(workflow);
    return found ? (found.get(job) ?? longest(found)) : all;
  };
}

export type Read = Reading & {
  // Every run due was read: what it found is the month, not a lower bound on it.
  complete: boolean;
  done: number;
  due: number;
  // Why it stopped short.
  stopped: string | null;
  // A run whose jobs failed in this read and the last, read past without them.
  skipped: { run: GitHubRun; failed: string } | null;
};

// Reads the jobs of every run GitHub updated since the last read, the least recently updated
// first, until `shouldStop` names a reason or a call fails. The next read carries on from the
// first run this one didn't read, unless its jobs failed in the last read too: then it reads
// past it, so one run that never answers can't hold the month still. A job is priced once, by
// its id.
export async function read(
  prev: Reading,
  now: number,
  source: Pick<GitHub, "runs" | "jobs">,
  timeoutOf: (workflow: string, job: string) => number,
  shouldStop: () => string | null,
): Promise<Read> {
  const from = lookFrom(now);
  const jobs = new Map(prev.jobs.filter((job) => job.started >= from).map((job) => [job.id, job]));
  // A job not seen for two days is gone: GitHub fails a job that waits a day for a runner.
  const running = new Map(
    prev.running.filter((job) => job.seen > now - 2 * DAY).map((job) => [job.id, job]),
  );
  let stopped: string | null = null;
  const stop = () => {
    stopped ??= shouldStop();
    return stopped !== null;
  };
  // A call that fails stops the read where it is, as any other stop does.
  const answer = <T>(found: Tried<T>): T | null => {
    if ("value" in found) return found.value;
    stopped ??= `a read failed: ${found.failed}`;
    return null;
  };
  const listed = stop() ? null : answer(await source.runs(utcDays(from - RERUN_DAYS * DAY, now)));
  const updated = (run: GitHubRun) => Date.parse(run.updated_at);
  const due = [...new Map((listed ?? []).map((run) => [run.id, run])).values()]
    .filter((run) => updated(run) >= Math.max(prev.since, from))
    .sort((a, b) => updated(a) - updated(b) || a.id - b.id);
  const asked = new Set<number>();
  const failed = new Set<number>();
  let skipped: Read["skipped"] = null;
  const found = await inTurns(due, async (run): Promise<GitHubJob[] | null> => {
    if (stop()) return null;
    asked.add(run.id);
    const page = await source.jobs(run.id);
    if ("value" in page) return page.value;
    if (run.id === prev.stuck) {
      skipped = { run, failed: page.failed };
      return [];
    }
    failed.add(run.id);
    return answer(page);
  });
  for (const [index, run] of due.entries()) {
    for (const job of found[index] ?? []) {
      const { vcpus } = runner(job.labels);
      if (vcpus === 0) continue;
      if (job.completed_at === null) {
        const reserve = timeoutOf(run.path, job.name) * (vcpus / 2);
        running.set(job.id, { id: job.id, reserve, seen: now });
        continue;
      }
      running.delete(job.id);
      const started = job.started_at === null ? null : Date.parse(job.started_at);
      const pool = billed(job);
      if (started === null || started < from || pool === 0 || jobs.has(job.id)) continue;
      jobs.set(job.id, { id: job.id, workflow: run.path, started, pool });
    }
  }
  const next = found.findIndex((page) => page === null);
  const unread = next < 0 ? undefined : due[next];
  const complete = listed !== null && unread === undefined;
  // A failure this read stopped at, or the last read's while no read has asked that run again.
  const carried = prev.stuck !== null && !asked.has(prev.stuck) ? prev.stuck : null;
  return {
    since: listed === null ? prev.since : unread ? updated(unread) : now - SLACK,
    stuck: unread && failed.has(unread.id) ? unread.id : complete ? null : carried,
    jobs: [...jobs.values()],
    running: [...running.values()],
    complete,
    done: found.filter((page) => page !== null).length,
    due: due.length,
    stopped,
    skipped,
  };
}

export type Spend = {
  soFar: number;
  inFlight: number;
  daysLeft: number;
  // Daily rates over the last 7 days: the required work, and each guarded check by name.
  required: number;
  rates: Map<string, number>;
};

export function spend(reading: Reading, now: number, checks: readonly Guarded[]): Spend {
  const month = monthStart(now);
  const week = now - 7 * DAY;
  const rates = new Map(checks.map((check) => [check.name, 0]));
  let soFar = 0;
  let required = 0;
  for (const job of reading.jobs) {
    if (job.started >= now) continue;
    if (job.started >= month) soFar += job.pool;
    if (job.started < week) continue;
    const check = checks.find((found) => found.workflow === job.workflow);
    if (check) rates.set(check.name, rates.get(check.name)! + job.pool / 7);
    else required += job.pool / 7;
  }
  const inFlight = reading.running.reduce((sum, job) => sum + job.reserve, 0);
  return { soFar, inFlight, daysLeft: (nextMonth(now) - now) / DAY, required, rates };
}

export type Verdict = { name: string; forecast: number; on: boolean };

// The rule, over the checks still on, highest priority first, each on its own forecast. A
// check someone turned back on after the guard turned it off (`kept`) stays on. A check's
// rate counts in the forecasts below it only while it stays on, so when deep crosses,
// every-word is judged without deep and may fit.
export function rule(
  money: Spend,
  checks: readonly { name: string; kept?: boolean }[],
  line: number,
): Verdict[] {
  let committed = money.required;
  return checks.map(({ name, kept = false }) => {
    const own = money.rates.get(name) ?? 0;
    const forecast = money.soFar + committed * money.daysLeft + own * STEP_DAYS + money.inFlight;
    const on = kept || forecast < line;
    if (on) committed += own;
    return { name, forecast, on };
  });
}

// `warnings` also show as annotations on the run.
type Decision = { snapshot: Snapshot; lines: string[]; warnings?: string[] };

// GitHub's name for the job that files an event: budget-guard.yml's tell job, named by the
// event's title, then ci-failure-alert.yml's file job.
const fileJob = (title: string) => `Tell Linear (${title}) / File it in Linear`;

// What follows from the restored snapshot (null when lost) and the date alone, decided before
// any reading so a read that fails or runs short never holds it up: the events the run that
// last sent them filed, a change an earlier run saved, every check off when the snapshot is
// lost, and the guard's own stops back on when a month begins. `states` is GitHub's state of
// each workflow, true when active; `sentJobs` the jobs of the run that last sent events, or
// why they couldn't be read; `saved` is now by the runner's clock.
export function prepare(input: {
  restored: Snapshot | null;
  states: ReadonlyMap<string, boolean>;
  sentJobs: Tried<readonly GitHubJob[]>;
  now: number;
  saved: number;
  checks: readonly Guarded[];
  runUrl: string;
}): Decision {
  const { restored, now, saved, checks, runUrl } = input;
  const isOn = (workflow: string) => input.states.get(workflow) ?? false;

  if (restored === null) {
    const stopped = checks.filter((check) => isOn(check.workflow));
    return {
      snapshot: {
        version: 2,
        month: monthKey(now),
        rebuilding: now,
        since: 0,
        stuck: null,
        jobs: [],
        running: [],
        off: [],
        overridden: [],
        events: stopped.length ? [lostEvent(stopped, now, runUrl)] : [],
        sent: null,
        changes: ordered(
          stopped.map((check) => change(named(check), "off", saved)),
          checks,
        ),
      },
      lines: [
        `No snapshot: reading the month again, every check off meanwhile.${stopped.length ? ` Turning off ${names(stopped)}.` : ""}`,
      ],
    };
  }

  const lines: string[] = [];
  const rollover = restored.month !== monthKey(now) && restored.rebuilding === null;
  // At a month's start, a stop saved last month whose workflow is still on never took
  // effect: it never happened, so neither its turn-on nor its issue follows.
  const never = new Set(
    rollover
      ? restored.changes
          .filter((found) => found.to === "off" && isOn(found.workflow))
          .map((found) => found.workflow)
      : [],
  );
  for (const stop of restored.off.filter((found) => never.has(found.workflow))) {
    lines.push(
      `${stop.check}: its stop of ${dayName(stop.at)} never took effect; dropped, and its issue with it.`,
    );
  }
  // Jobs that can't be read show no event told.
  const { sentJobs } = input;
  const told = "value" in sentJobs ? sentJobs.value : [];
  const events = restored.events.filter((event) => {
    if (never.has(event.workflow ?? "")) return false;
    const job = told.find((found) => found.name === fileJob(event.title));
    if (job?.conclusion === "success") {
      lines.push(`Told Linear in run ${restored.sent}: ${event.title}.`);
      return false;
    }
    const why =
      restored.sent === null
        ? "not sent yet"
        : "failed" in sentJobs
          ? `run ${restored.sent}'s jobs couldn't be read (${sentJobs.failed})`
          : `run ${restored.sent}'s job for it ${job ? `ended ${job.conclusion ?? "unfinished"}` : "never ran"}`;
    lines.push(`Sending again, as ${why}: ${event.title}.`);
    return true;
  });
  // The guard's own stops that took effect come back on.
  const back = rollover
    ? restored.off
        .filter((stop) => !never.has(stop.workflow) && !isOn(stop.workflow))
        .map((stop) => change(stop, "on", saved, { offSince: stop.at }))
    : [];
  const changes = ordered(
    [
      ...restored.changes.filter(
        (found) => !never.has(found.workflow) && !back.some((on) => on.workflow === found.workflow),
      ),
      ...back,
    ],
    checks,
  );
  for (const found of changes) {
    lines.push(
      back.includes(found)
        ? `${found.check}: back on for ${monthName(now)}.`
        : `Finishing a change an earlier run saved: ${found.check} ${found.to}.`,
    );
  }
  return {
    snapshot: {
      ...restored,
      month: monthKey(now),
      off: rollover ? [] : restored.off,
      overridden: rollover ? [] : restored.overridden,
      events,
      changes,
    },
    lines,
  };
}

// Which checks go off, from this run's reading and GitHub's state of each workflow once
// prepare's changes are made. Once a lost month is read in full, the rule is applied to every
// check, and those it keeps on come back on.
export function plan(input: {
  restored: Snapshot;
  reading: Read;
  states: ReadonlyMap<string, boolean>;
  now: number;
  saved: number;
  line: number;
  checks: readonly Guarded[];
  runUrl: string;
  runId: number;
}): Decision {
  const { restored, reading, now, saved, line, checks, runUrl } = input;
  const isOn = (workflow: string) => input.states.get(workflow) ?? false;
  const lines: string[] = [];
  // A stop of the guard's found on is someone's override.
  const overrides = restored.off.filter((stop) => isOn(stop.workflow));
  let off = restored.off.filter((stop) => !isOn(stop.workflow));
  let overridden = [...restored.overridden, ...overrides.map((stop) => stop.workflow)];
  for (const stop of overrides) {
    lines.push(
      `${stop.check}: turned off on ${dayName(stop.at)}, then back on by hand; left on until the 1st, its spend counted.`,
    );
  }

  const money = spend(reading, now, checks);
  const rates = [...money.rates].map(([name, rate]) => `, ${name} ${rate.toFixed(1)}`).join("");
  const numbers = [
    `${monthName(now)} so far: ${count(money.soFar)} pool minutes from Blacksmith jobs that ended; in flight: ${count(money.inFlight)} reserved for ${reading.running.length} jobs.`,
    `7-day daily rates: required work ${money.required.toFixed(1)}${rates}; ${money.daysLeft.toFixed(2)} days left; line ${count(line)}.`,
  ];
  const { skipped } = reading;
  const warnings = skipped
    ? [
        `Skipped run ${skipped.run.id} (${skipped.run.html_url}): its jobs failed in this read and the last (${skipped.failed}). Its minutes are missing from the month, which stays a lower bound.`,
      ]
    : [];
  lines.push(
    ...warnings,
    `Read the jobs of ${reading.done} of ${reading.due} runs GitHub updated since the last read.`,
    ...(reading.stopped
      ? [
          `Stopped short: ${reading.stopped.replace(/\.$/, "")}. The next run carries on from there. What's read so far is a lower bound on the month, so a stop decided on it stands.`,
        ]
      : []),
    ...numbers,
  );
  const facts: Facts = {
    numbers,
    runUrl,
    until: dayName(nextMonth(now)),
    month: monthName(now),
    line,
  };
  const events = [...restored.events];
  let changes: Change[] = [];
  let rebuilding = restored.rebuilding;

  if (rebuilding !== null && !reading.complete) {
    lines.push("Still reading the month again: the checks it turned off stay off.");
  } else if (rebuilding !== null) {
    const verdicts = rule(money, checks, line);
    const kept = checks.filter((_, index) => !verdicts[index]!.on);
    const back = checks.filter((check, index) => verdicts[index]!.on && !isOn(check.workflow));
    for (const verdict of verdicts) {
      lines.push(
        `${verdict.name}: forecast ${count(verdict.forecast)}, ${verdict.on ? "on" : "off"}.`,
      );
    }
    changes = ordered(
      [
        ...kept
          .filter((check) => isOn(check.workflow))
          .map((check) => change(named(check), "off", saved)),
        ...back.map((check) => change(named(check), "on", saved)),
      ],
      checks,
    );
    off = kept.map((check) => ({ ...named(check), at: now }));
    overridden = [];
    if (back.length || kept.length) events.push(rebuiltEvent(back, kept, rebuilding, facts));
    rebuilding = null;
  } else {
    for (const check of checks) {
      if (isOn(check.workflow)) continue;
      const stop = off.some((found) => found.workflow === check.workflow);
      lines.push(
        stop
          ? `${check.name}: off until ${facts.until}.`
          : `${check.name}: off by hand; left alone.`,
      );
    }
    const candidates = checks.filter((check) => isOn(check.workflow));
    const verdicts = rule(
      money,
      candidates.map((check) => ({ name: check.name, kept: overridden.includes(check.workflow) })),
      line,
    );
    for (const [index, verdict] of verdicts.entries()) {
      const check = candidates[index]!;
      const kept = overridden.includes(check.workflow);
      lines.push(
        `${check.name}: forecast ${count(verdict.forecast)}, ${kept ? "kept on by hand" : verdict.on ? "stays on" : "turned off"}.`,
      );
      if (verdict.on) continue;
      const event = stopEvent(check, verdict, facts);
      changes.push(change(named(check), "off", saved, { event: event.title }));
      off = [...off, { ...named(check), at: now }];
      events.push(event);
    }
    changes = ordered(changes, checks);
  }

  return {
    snapshot: {
      ...restored,
      rebuilding,
      since: reading.since,
      stuck: reading.stuck,
      jobs: reading.jobs,
      running: reading.running,
      off,
      overridden,
      events,
      sent: events.length ? input.runId : null,
      changes,
    },
    lines,
    warnings,
  };
}

type Facts = { numbers: string[]; runUrl: string; until: string; month: string; line: number };

function notes(runUrl: string, numbers: string[]): string {
  const facts = [
    ...numbers,
    "The rule and its 6-hourly runs: `src/tools/budget-guard.ts`, decision 21.",
  ]
    .map((line) => `- ${line}`)
    .join("\n");
  return `**Found while:** Budget guard, run ${runUrl}. Filed by: GitHub Actions (\`.github/workflows/budget-guard.yml\`)

+++ Agent notes

${facts}

+++`;
}

const without = (checks: Guarded[]) =>
  checks.map((check) => `- ${check.name}: ${check.off}`).join("\n");

// One issue per check a month: the title names both.
function stopEvent(check: Guarded, verdict: Verdict, facts: Facts): Event {
  return {
    title: `Budget guard: ${check.name} off until ${facts.until}`,
    text: `**What's wrong:** The budget guard turned ${check.name} off until ${facts.until}, 00:00 UTC: ${facts.month}'s forecast with ${check.name} on reached ${count(verdict.forecast)} pool minutes, at or past its line of ${count(facts.line)} ($${LIMIT_DOLLARS} buys ${count(CAP)}).

**Why it matters:** Until then a merge goes without:
${without([check])}

**Done when:** ${facts.until} begins and the guard turns it back on. To keep it on anyway, turn its workflow back on in GitHub's Actions tab: the guard leaves it on until then and counts what it spends, so the month may pass $${LIMIT_DOLLARS}.

${notes(facts.runUrl, facts.numbers)}`,
    workflow: check.workflow,
  };
}

function lostEvent(stopped: Guarded[], at: number, runUrl: string): Event {
  const month = monthName(at);
  return {
    title: `Budget guard: snapshot lost on ${dayName(at)}, checks off while it reads ${month} again`,
    text: `**What's wrong:** The budget guard found no snapshot of ${month}'s spend in the Actions cache, so it reads the month from GitHub's job records again, as many runs as that takes. Until it has, it turned ${names(stopped)} off.

**Why it matters:** Meanwhile a merge goes without:
${without(stopped)}

**Done when:** The guard has read the month and applied its rule to every check. It files what it turned back on.

${notes(runUrl, [])}`,
  };
}

function rebuiltEvent(back: Guarded[], kept: Guarded[], lost: number, facts: Facts): Event {
  const list = (checks: Guarded[]) => names(checks) || "none";
  return {
    title: `Budget guard: read ${monthName(lost)} again after the snapshot lost on ${dayName(lost)}`,
    text: `**What's wrong:** The budget guard lost its snapshot of ${monthName(lost)}'s spend and read the month again. With no snapshot it can't tell its own stops from anyone's, so it applied its rule to every check. Turned back on: ${list(back)}. Off until ${facts.until}: ${list(kept)}.${kept.length ? `\n\nA merge goes without:\n${without(kept)}` : ""}

**Why it matters:** A check someone had turned off by hand may be back on.

**Done when:** Each check stopped by hand before is off again, in GitHub's Actions tab.

${notes(facts.runUrl, facts.numbers)}`,
  };
}

const workflowPath = (workflow: string) => `actions/workflows/${basename(workflow)}`;

// Dispatches `workflow` once on each commit in `heads` with no run of it since `since`, the
// time its change was first saved. A run stopped after some dispatches leaves that change
// saved, so the next run dispatches only the rest.
export async function dispatchMissing(
  workflow: string,
  heads: readonly Head[],
  since: number,
  github: Pick<GitHub, "ranSince" | "dispatch">,
): Promise<string[]> {
  const lines: string[] = [];
  const firsts = heads.filter(
    (head, index) => heads.findIndex((found) => found.sha === head.sha) === index,
  );
  const file = basename(workflow);
  for (const head of firsts) {
    const at = `${head.ref} (${head.sha.slice(0, 8)})`;
    const ran = await github.ranSince(workflow, head.sha, since);
    if ("value" in ran && ran.value) {
      lines.push(`${file} already ran on ${at} since ${new Date(since).toISOString()}.`);
      continue;
    }
    await github.dispatch(workflow, head.ref);
    lines.push(
      "failed" in ran
        ? `Dispatched ${file} on ${at}, as whether it had run couldn't be read (${ran.failed}).`
        : `Dispatched ${file} on ${at}.`,
    );
  }
  return lines;
}

// GitHub, through `ask` (`gh`, or a test's stand-in), sorted into the two kinds of call.
export function gitHub(ask: typeof gh): GitHub {
  return {
    async states(workflows) {
      const states = new Map<string, boolean>();
      for (const workflow of new Set(workflows)) {
        const { state } = z.object({ state: z.string() }).parse(await ask(workflowPath(workflow)));
        states.set(workflow, state === "active");
      }
      return states;
    },
    async turn(workflow, to) {
      await ask(`${workflowPath(workflow)}/${to === "on" ? "enable" : "disable"}`, "PUT");
    },
    async dispatch(workflow, ref) {
      await ask(`${workflowPath(workflow)}/dispatches`, "POST", { ref });
    },
    runs: (days) => tried(() => listRuns(days, ask)),
    jobs: (run) => tried(() => readJobs(run, ask)),
    ranSince: (workflow, sha, since) =>
      tried(async () => {
        // GitHub records a run's creation to the second and compares at that precision, so a
        // bound with milliseconds misses a run made in the same second.
        const second = new Date(Math.floor(since / 1000) * 1000)
          .toISOString()
          .replace(".000Z", "Z");
        const created = encodeURIComponent(`>=${second}`);
        const path = `${workflowPath(workflow)}/runs?head_sha=${sha}&created=${created}&per_page=1`;
        const { total_count } = z.object({ total_count: z.number() }).parse(await ask(path));
        return total_count > 0;
      }),
    left: () => callsLeft()?.remaining ?? null,
  };
}

// The workflows whose state a decision needs.
const watched = (snapshot: Snapshot | null, checks: readonly Guarded[]) => [
  ...checks.map((check) => check.workflow),
  ...(snapshot?.off ?? []).map((stop) => stop.workflow),
  ...(snapshot?.changes ?? []).map((found) => found.workflow),
];

// prepare's reads: each workflow's state, then the jobs of the run that last sent events.
export async function readAndPrepare(
  input: Omit<Parameters<typeof prepare>[0], "states" | "sentJobs"> & { github: GitHub },
): Promise<Decision> {
  const { restored, github } = input;
  const states = await github.states(watched(restored, input.checks));
  const sentJobs = restored?.sent == null ? { value: [] } : await github.jobs(restored.sent);
  return prepare({ ...input, states, sentJobs });
}

// The read and the decision on it. Every workflow's state is read first, as the rule's "still
// on", and the read is best effort and stops with `reserve` calls left, so however it ends,
// the run still decides, saves and makes its changes.
export async function readAndPlan(
  input: Omit<Parameters<typeof plan>[0], "reading" | "states"> & {
    github: GitHub;
    timeoutOf: (workflow: string, job: string) => number;
    outOfTime: () => boolean;
    reserve: number;
  },
): Promise<Decision> {
  const states = await input.github.states(watched(input.restored, input.checks));
  const reading = await read(input.restored, input.now, input.github, input.timeoutOf, () => {
    if (input.outOfTime()) return "its time ran out";
    const left = input.github.left();
    return left !== null && left <= input.reserve
      ? `GITHUB_TOKEN has ${left} calls left this hour, within the ${input.reserve} the run keeps for the rest of its work`
      : null;
  });
  return plan({ ...input, reading, states });
}

// Makes the saved changes in order. Right before turning a workflow off it reads that
// workflow's state again, and makes no call when it is already off. A change saved since this
// job `began` had no earlier try, so the workflow was turned off by hand while the guard read:
// that stop isn't the guard's, so the 1st leaves it off, and its issue goes. A change an
// earlier try saved may have been made by that try, so its stop stays the guard's. On a check
// turned back on at the month's start, it dispatches the heads the check missed while off.
export async function applyChanges(
  snapshot: Snapshot,
  github: GitHub,
  checks: readonly Guarded[],
  began: number,
): Promise<Decision> {
  const lines: string[] = [];
  let { off, events } = snapshot;
  for (const found of snapshot.changes) {
    if (found.to === "off" && !(await github.states([found.workflow])).get(found.workflow)) {
      if (found.saved < began) {
        lines.push(`${found.check}: already off.`);
        continue;
      }
      off = off.filter((stop) => stop.workflow !== found.workflow);
      events = events.filter((event) => event.title !== found.event);
      lines.push(`${found.check}: turned off by hand since its state was read; left alone.`);
      continue;
    }
    await github.turn(found.workflow, found.to);
    lines.push(`Turned ${found.check} ${found.to}.`);
    const catchUp = checks.find((check) => check.workflow === found.workflow)?.catchUp;
    const offSince = found.offSince;
    if (found.to === "on" && offSince !== undefined && catchUp) {
      const heads = await tried(() => catchUp(offSince));
      lines.push(
        ...("value" in heads
          ? await dispatchMissing(found.workflow, heads.value, found.saved, github)
          : [
              `Couldn't read the heads ${found.check} missed while off, so none is dispatched; each PR's next push runs it (${heads.failed}).`,
            ]),
      );
    }
  }
  return { snapshot: { ...snapshot, off, events, changes: [] }, lines };
}

function restore(): Snapshot | null {
  if (!existsSync(SNAPSHOT)) return null;
  const parsed = Snapshot.safeParse(JSON.parse(readFileSync(SNAPSHOT, "utf8")));
  if (!parsed.success)
    console.log(`The snapshot doesn't parse, so it counts as lost: ${parsed.error.message}`);
  return parsed.success ? parsed.data : null;
}

function restored(): Snapshot {
  const snapshot = restore();
  if (!snapshot) throw new Error("No snapshot: the prepare step writes one.");
  return snapshot;
}

function save(snapshot: Snapshot): void {
  mkdirSync(dirname(SNAPSHOT), { recursive: true });
  writeFileSync(SNAPSHOT, JSON.stringify(snapshot));
}

function output(env: NodeJS.ProcessEnv, values: Record<string, string>): void {
  const text = Object.entries(values)
    .map(([key, value]) => `${key}=${value}\n`)
    .join("");
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, text);
}

function report(env: NodeJS.ProcessEnv, lines: string[], warnings: string[] = []): void {
  for (const warning of warnings) console.log(`::warning::${warning}`);
  if (!lines.length) return;
  console.log(lines.join("\n"));
  const summary = lines.map((line) => `- ${line}\n`).join("");
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
}

const github = gitHub(gh);
const clock = (env: NodeJS.ProcessEnv) => (env.GUARD_NOW ? Date.parse(env.GUARD_NOW) : Date.now());
// When the job began, by the runner's clock: GUARD_STARTED, in seconds, from its first step.
const began = (env: NodeJS.ProcessEnv) =>
  env.GUARD_STARTED ? Number(env.GUARD_STARTED) * 1000 : Date.now();
const runUrl = (env: NodeJS.ProcessEnv) =>
  `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;

function keys(env: NodeJS.ProcessEnv): void {
  const now = clock(env);
  const month = monthKey(now);
  output(env, {
    key: `guard-${month}-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT ?? 1}`,
    month,
    previous: monthKey(monthStart(now) - 1),
  });
}

async function prepareStep(env: NodeJS.ProcessEnv): Promise<void> {
  const decided = await readAndPrepare({
    restored: restore(),
    now: clock(env),
    saved: Date.now(),
    checks: GUARDED,
    runUrl: runUrl(env),
    github,
  });
  save(decided.snapshot);
  report(env, decided.lines);
  output(env, { changes: String(decided.snapshot.changes.length > 0) });
}

async function planStep(env: NodeJS.ProcessEnv): Promise<void> {
  const until = began(env) + Number(env.GUARD_READ_SECONDS ?? READ_SECONDS) * 1000;
  const decided = await readAndPlan({
    restored: restored(),
    now: clock(env),
    saved: Date.now(),
    line: Number(env.GUARD_LINE ?? LINE),
    checks: GUARDED,
    runUrl: runUrl(env),
    runId: Number(env.GITHUB_RUN_ID),
    github,
    timeoutOf: timeouts(join(ROOT, ".github/workflows")),
    outOfTime: () => Date.now() >= until,
    reserve: Number(env.GUARD_RESERVE ?? RESERVE),
  });
  save(decided.snapshot);
  const left = callsLeft();
  if (left) {
    decided.lines.push(
      `GITHUB_TOKEN calls left this hour: ${left.remaining}, until ${new Date(left.reset * 1000).toISOString()}.`,
    );
  }
  report(env, decided.lines, decided.warnings);
  output(env, { changes: String(decided.snapshot.changes.length > 0) });
}

// The last apply names the events for the Tell Linear jobs, once a stop someone made by hand
// has taken its issue with it.
async function applyStep(env: NodeJS.ProcessEnv): Promise<void> {
  const applied = await applyChanges(restored(), github, GUARDED, began(env));
  save(applied.snapshot);
  report(env, applied.lines);
  const events = applied.snapshot.events.map(({ title, text }) => ({ title, text }));
  output(env, { events: JSON.stringify(events) });
}

if (import.meta.main) {
  const command = process.argv[2];
  if (command === "keys") keys(process.env);
  else if (command === "prepare") await prepareStep(process.env);
  else if (command === "plan") await planStep(process.env);
  else if (command === "apply") await applyStep(process.env);
  else {
    console.log("Usage: npx tsx src/tools/budget-guard.ts keys | prepare | plan | apply");
    process.exitCode = 2;
  }
}
