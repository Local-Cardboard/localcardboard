// The budget guard (decision 21): every 6 hours, on GitHub's own runner, it keeps
// Blacksmith's month under $15 by turning optional checks off until the 1st, the last in
// GUARDED first. .github/workflows/budget-guard.yml runs it in steps, saving its snapshot to
// the Actions cache after each decision and again at the end:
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
//   reserve). At or above it, the check goes off until the 1st, and every lower one with it.
// - Spend: every Blacksmith job priced as `npm run ci:usage` prices it, in the UTC month it
//   started. A job queued or running counts as its timeout-minutes times vCPUs / 2, once.
// - "Still on" is the workflow's state in GitHub, read each run. A workflow off that the
//   snapshot doesn't list is a manual stop, left alone. One the guard turned off that someone
//   turned back on is theirs until the 1st: it stays on, its spend counts as any check's on
//   does, and found off again it is a manual stop.
// - The read stops 3 minutes into the job or at GitHub's rate limit, and the next run carries
//   on from there. What it read is a lower bound on the month, so a stop decided on it stands;
//   a check comes back on only on the 1st, or once a lost month is read in full.
// - With no snapshot it can't tell its own stops from anyone's. It turns every check off,
//   reads the month again over as many runs as that takes, then applies the rule to every
//   check, so a manual stop needs redoing.
// - It sends each event it raised (a check turned off, a lost snapshot) to the failure alert
//   on every run for 7 days. The alert files a title once, in any state, so a stopped run or
//   a Linear error delays the issue by a run, and never loses or doubles it.
// For planted runs: GUARD_NOW (an ISO time) moves the clock, GUARD_LINE the line, and
// GUARD_READ_SECONDS how long into the job the read may go on.
import { execFile } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { parse } from "yaml";
import { z } from "zod";
import {
  billed,
  DAY,
  DOLLARS_PER_POOL_MINUTE,
  FREE_POOL_MINUTES,
  type GitHubJob,
  type GitHubRun,
  gh,
  inTurns,
  listRuns,
  monthStart,
  RateLimited,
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
// GitHub's updated_at can trail the change it records by a moment.
const SLACK = 5 * 60_000;
const RESEND = 7 * DAY;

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
  // prover's inputs since then.
  catchUp?: (offSince: number) => Promise<Head[]>;
};

// Highest priority first: the guard turns the last off first. Deep on PRs (PR 10), then
// every-word on PRs (PR 11), join as their workflows land. every-word.yml isn't listed: it
// also runs nightly and on main, which turning it off would stop, and it runs on GitHub's
// own runner, so it spends no pool minutes.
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
});
const Event = z.object({ title: z.string(), text: z.string(), at: z.number() });
const Stop = z.object({ check: z.string(), workflow: z.string(), at: z.number() });
const Snapshot = z.object({
  version: z.literal(2),
  // The UTC month `off` and `overridden` belong to, as YYYY-MM.
  month: z.string(),
  // When a lost snapshot's month began to be read again, while that is under way.
  rebuilding: z.number().nullable(),
  // Every run GitHub updated before this has been read.
  since: z.number(),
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
  // What it raised in the last 7 days, sent to the failure alert on every run.
  events: z.array(Event),
  // Changes decided and saved but maybe not made: the next step or run makes them.
  changes: z.array(Change),
});
export type Snapshot = z.infer<typeof Snapshot>;
type Change = z.infer<typeof Change>;
type Event = z.infer<typeof Event>;
type Reading = Pick<Snapshot, "since" | "jobs" | "running">;
type Named = { check: string; workflow: string };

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
const change = (check: Named, to: "on" | "off", saved: number, offSince?: number): Change => ({
  check: check.check,
  workflow: check.workflow,
  to,
  saved,
  ...(offSince === undefined ? {} : { offSince }),
});

// Each workflow's jobs, by the name GitHub gives them, with their timeout-minutes, from this
// checkout. A job none matches takes its workflow's longest; a workflow not here, the
// longest of all.
export function timeouts(dir: string): (workflow: string, job: string) => number {
  const files = new Map<string, Map<string, number>>();
  for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
    const { jobs } = parse(readFileSync(join(dir, file), "utf8")) as {
      jobs: Record<string, { name?: string; "timeout-minutes"?: unknown }>;
    };
    const found = new Map<string, number>();
    for (const [id, job] of Object.entries(jobs)) {
      const minutes = job["timeout-minutes"];
      if (typeof minutes === "number") found.set(job.name ?? id, minutes);
    }
    files.set(`.github/workflows/${file}`, found);
  }
  const longest = (found: Iterable<number>) => Math.max(0, ...found);
  const all = longest([...files.values()].flatMap((found) => [...found.values()]));
  return (workflow, job) => {
    const found = files.get(workflow);
    return found ? (found.get(job) ?? longest(found.values())) : all;
  };
}

type Source = {
  runs: (days: string[]) => Promise<GitHubRun[]>;
  jobs: (run: number) => Promise<GitHubJob[]>;
};

export type Read = Reading & {
  // Every run due was read: what it found is the month, not a lower bound on it.
  complete: boolean;
  done: number;
  due: number;
  // Why it stopped short.
  stopped: string | null;
};

// Reads the jobs of every run GitHub updated since the last read, the least recently updated
// first, until `outOfTime` says stop or GitHub's rate limit refuses a call. The next read
// carries on from the first run this one didn't read. A job is priced once, by its id.
export async function read(
  prev: Reading,
  now: number,
  source: Source,
  timeoutOf: (workflow: string, job: string) => number,
  outOfTime: () => boolean,
): Promise<Read> {
  const from = lookFrom(now);
  const jobs = new Map(prev.jobs.filter((job) => job.started >= from).map((job) => [job.id, job]));
  // A job not seen for two days is gone: GitHub fails a job that waits a day for a runner.
  const running = new Map(
    prev.running.filter((job) => job.seen > now - 2 * DAY).map((job) => [job.id, job]),
  );
  let stopped: string | null = null;
  const stop = () => {
    if (stopped === null && outOfTime()) stopped = `its ${READ_SECONDS / 60} minutes ran out`;
    return stopped !== null;
  };
  const limited = (error: unknown): null => {
    if (!(error instanceof RateLimited)) throw error;
    stopped ??= error.message;
    return null;
  };
  const listed = stop()
    ? null
    : await source.runs(utcDays(from - RERUN_DAYS * DAY, now)).catch(limited);
  const updated = (run: GitHubRun) => Date.parse(run.updated_at);
  const due = [...new Map((listed ?? []).map((run) => [run.id, run])).values()]
    .filter((run) => updated(run) >= Math.max(prev.since, from))
    .sort((a, b) => updated(a) - updated(b) || a.id - b.id);
  const found = await inTurns(due, (run) =>
    stop() ? Promise.resolve(null) : source.jobs(run.id).catch(limited),
  );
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
  return {
    since: listed === null ? prev.since : unread ? updated(unread) : now - SLACK,
    jobs: [...jobs.values()],
    running: [...running.values()],
    complete: listed !== null && unread === undefined,
    done: found.filter((page) => page !== null).length,
    due: due.length,
    stopped,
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

export type Verdict = {
  name: string;
  forecast: number;
  on: boolean;
  // The higher check it went off with, when its own forecast was under the line.
  with: string | null;
};

// The rule, over the checks still on, highest priority first. A check someone turned back on
// after the guard turned it off (`kept`) stays on, and its rate counts below it as any check's
// on does. Once one goes off, each after it goes off too. model.mjs judges a lower check
// without the rate of a higher one it has just turned off, so it can keep every-word on when
// deep crosses. That can only happen in a month's last 6 hours: every-word's forecast carries
// deep's rate for every day left, deep's carries every-word's for none.
export function rule(
  money: Spend,
  checks: readonly { name: string; kept?: boolean }[],
  line: number,
): Verdict[] {
  let committed = money.required;
  let first: string | null = null;
  return checks.map(({ name, kept = false }) => {
    const own = money.rates.get(name) ?? 0;
    const forecast = money.soFar + committed * money.daysLeft + own * STEP_DAYS + money.inFlight;
    const on = kept || (first === null && forecast < line);
    if (on) committed += own;
    const verdict = { name, forecast, on, with: !on && forecast < line ? first : null };
    if (!on) first ??= name;
    return verdict;
  });
}

type Decision = { snapshot: Snapshot; lines: string[] };

// What follows from the restored snapshot (null when lost) and the date alone, decided before
// any reading so a read that fails or runs short never holds it up: a change an earlier run
// saved, every check off when the snapshot is lost, and the guard's own stops back on when a
// month begins. `states` is GitHub's state of each workflow, true when active; `saved` is now
// by the runner's clock.
export function prepare(input: {
  restored: Snapshot | null;
  states: ReadonlyMap<string, boolean>;
  now: number;
  saved: number;
  checks: readonly Guarded[];
  runUrl: string;
}): Decision {
  const { restored, now, saved, checks, runUrl } = input;
  const lines: string[] = [];
  const active = new Map(input.states);
  const changes = new Map<string, Change>();
  for (const found of restored?.changes ?? []) {
    active.set(found.workflow, found.to === "on");
    changes.set(found.workflow, found);
    lines.push(`Finishing a change an earlier run saved: ${found.check} ${found.to}.`);
  }
  const turn = (check: Named, to: "on" | "off", offSince?: number) => {
    if ((active.get(check.workflow) ?? false) === (to === "on")) return false;
    active.set(check.workflow, to === "on");
    changes.set(check.workflow, change(check, to, saved, offSince));
    return true;
  };

  if (restored === null) {
    // The lowest priority first, so a run stopped halfway never leaves it on below one off.
    const stopped = checks.toReversed().filter((check) => turn(named(check), "off"));
    lines.push(
      `No snapshot: reading the month again, every check off meanwhile.${stopped.length ? ` Turning off ${names(stopped.toReversed())}.` : ""}`,
    );
    const events = stopped.length ? [lostEvent(stopped.toReversed(), now, runUrl)] : [];
    return {
      snapshot: {
        version: 2,
        month: monthKey(now),
        rebuilding: now,
        since: 0,
        jobs: [],
        running: [],
        off: [],
        overridden: [],
        events,
        changes: [...changes.values()],
      },
      lines,
    };
  }

  let { off, overridden } = restored;
  if (restored.month !== monthKey(now) && restored.rebuilding === null) {
    const rank = (stop: Named) => {
      const at = checks.findIndex((check) => check.workflow === stop.workflow);
      return at < 0 ? checks.length : at;
    };
    for (const stop of off.toSorted((a, b) => rank(a) - rank(b))) {
      if (turn(stop, "on", stop.at)) lines.push(`${stop.check}: back on for ${monthName(now)}.`);
    }
    off = [];
    overridden = [];
  }
  return {
    snapshot: {
      ...restored,
      month: monthKey(now),
      off,
      overridden,
      changes: [...changes.values()],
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
  lines.push(
    `Read the jobs of ${reading.done} of ${reading.due} runs GitHub updated since the last read.`,
    ...(reading.stopped
      ? [
          `Stopped short: ${reading.stopped}. The next run carries on from there. What's read so far is a lower bound on the month, so a stop decided on it stands.`,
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
  const changes: Change[] = [];
  const events = restored.events.filter((event) => event.at > now - RESEND);
  let rebuilding = restored.rebuilding;

  if (rebuilding !== null && !reading.complete) {
    lines.push("Still reading the month again: the checks it turned off stay off.");
  } else if (rebuilding !== null) {
    const judged = rule(money, checks, line).map((verdict, index) => ({
      check: checks[index]!,
      verdict,
    }));
    const kept = judged.filter(({ verdict }) => !verdict.on).map(({ check }) => check);
    const back = judged
      .filter(({ check, verdict }) => verdict.on && !isOn(check.workflow))
      .map(({ check }) => check);
    for (const { verdict } of judged) {
      lines.push(
        `${verdict.name}: forecast ${count(verdict.forecast)}, ${verdict.on ? "on" : "off"}.`,
      );
    }
    changes.push(
      ...kept
        .filter((check) => isOn(check.workflow))
        .toReversed()
        .map((check) => change(named(check), "off", saved)),
      ...back.map((check) => change(named(check), "on", saved)),
    );
    off = kept.map((check) => ({ ...named(check), at: now }));
    overridden = [];
    if (back.length || kept.length) events.push(rebuiltEvent(back, kept, rebuilding, now, facts));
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
    const stopped: { check: Guarded; verdict: Verdict }[] = [];
    for (const [index, verdict] of verdicts.entries()) {
      const check = candidates[index]!;
      const kept = overridden.includes(check.workflow);
      lines.push(
        `${check.name}: forecast ${count(verdict.forecast)}, ${kept ? "kept on by hand" : verdict.on ? "stays on" : verdict.with ? `turned off with ${verdict.with}` : "turned off"}.`,
      );
      if (!verdict.on) stopped.push({ check, verdict });
    }
    // The lowest priority first, so a run stopped halfway never leaves it on below one off.
    for (const { check, verdict } of stopped.toReversed()) {
      changes.push(change(named(check), "off", saved));
      off = [...off, { ...named(check), at: now }];
      events.push(stopEvent(check, verdict, now, facts));
    }
  }

  return {
    snapshot: {
      ...restored,
      rebuilding,
      since: reading.since,
      jobs: reading.jobs,
      running: reading.running,
      off,
      overridden,
      events,
      changes,
    },
    lines,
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
function stopEvent(check: Guarded, verdict: Verdict, at: number, facts: Facts): Event {
  const forecast = `${facts.month}'s forecast with ${check.name} on`;
  const why = verdict.with
    ? `it turned ${verdict.with} off in the same run, and never leaves a lower-priority check on when it turns a higher one off. ${forecast} was ${count(verdict.forecast)} pool minutes, under its line of ${count(facts.line)}.`
    : `${forecast} reached ${count(verdict.forecast)} pool minutes, at or past its line of ${count(facts.line)} ($${LIMIT_DOLLARS} buys ${count(CAP)}).`;
  return {
    title: `Budget guard: ${check.name} off until ${facts.until}`,
    text: `**What's wrong:** The budget guard turned ${check.name} off until ${facts.until}, 00:00 UTC: ${why}

**Why it matters:** Until then a merge goes without:
${without([check])}

**Done when:** ${facts.until} begins and the guard turns it back on. To keep it on anyway, turn its workflow back on in GitHub's Actions tab: the guard leaves it on until then and counts what it spends, so the month may pass $${LIMIT_DOLLARS}.

${notes(facts.runUrl, facts.numbers)}`,
    at,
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
    at,
  };
}

function rebuiltEvent(
  back: Guarded[],
  kept: Guarded[],
  lost: number,
  at: number,
  facts: Facts,
): Event {
  const list = (checks: Guarded[]) => names(checks) || "none";
  return {
    title: `Budget guard: read ${monthName(lost)} again after the snapshot lost on ${dayName(lost)}`,
    text: `**What's wrong:** The budget guard lost its snapshot of ${monthName(lost)}'s spend and read the month again. With no snapshot it can't tell its own stops from anyone's, so it applied its rule to every check. Turned back on: ${list(back)}. Off until ${facts.until}: ${list(kept)}.${kept.length ? `\n\nA merge goes without:\n${without(kept)}` : ""}

**Why it matters:** A check someone had turned off by hand may be back on.

**Done when:** Each check stopped by hand before is off again, in GitHub's Actions tab.

${notes(facts.runUrl, facts.numbers)}`,
    at,
  };
}

const workflowPath = (workflow: string) => `actions/workflows/${basename(workflow)}`;

export type Dispatcher = {
  // Whether `workflow` has a run for `sha` that GitHub created at `since` or later.
  ranSince: (workflow: string, sha: string, since: number) => Promise<boolean>;
  dispatch: (workflow: string, ref: string) => Promise<void>;
};

// Dispatches `workflow` on each head with no run of it since `since`, the time its change was
// first saved. A run stopped after some dispatches leaves that change saved, so the next run
// dispatches only the rest.
export async function dispatchMissing(
  workflow: string,
  heads: readonly Head[],
  since: number,
  github: Dispatcher,
): Promise<string[]> {
  const lines: string[] = [];
  for (const head of heads) {
    const at = `${head.ref} (${head.sha.slice(0, 8)})`;
    if (await github.ranSince(workflow, head.sha, since)) {
      lines.push(
        `${basename(workflow)} already ran on ${at} since ${new Date(since).toISOString()}.`,
      );
      continue;
    }
    await github.dispatch(workflow, head.ref);
    lines.push(`Dispatched ${basename(workflow)} on ${at}.`);
  }
  return lines;
}

const github: Dispatcher = {
  async ranSince(workflow, sha, since) {
    const created = encodeURIComponent(`>=${new Date(since).toISOString()}`);
    const { total_count } = z
      .object({ total_count: z.number() })
      .parse(
        await gh(`${workflowPath(workflow)}/runs?head_sha=${sha}&created=${created}&per_page=1`),
      );
    return total_count > 0;
  },
  async dispatch(workflow, ref) {
    await gh(`${workflowPath(workflow)}/dispatches`, "POST", { ref });
  },
};

async function workflowStates(workflows: Iterable<string>): Promise<Map<string, boolean>> {
  const states = new Map<string, boolean>();
  for (const workflow of new Set(workflows)) {
    const { state } = z.object({ state: z.string() }).parse(await gh(workflowPath(workflow)));
    states.set(workflow, state === "active");
  }
  return states;
}

// The workflows whose state a decision needs.
const watched = (snapshot: Snapshot | null) => [
  ...GUARDED.map((check) => check.workflow),
  ...(snapshot?.off ?? []).map((stop) => stop.workflow),
  ...(snapshot?.changes ?? []).map((found) => found.workflow),
];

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

function report(env: NodeJS.ProcessEnv, lines: string[]): void {
  if (!lines.length) return;
  console.log(lines.join("\n"));
  const summary = lines.map((line) => `- ${line}\n`).join("");
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
}

const clock = (env: NodeJS.ProcessEnv) => (env.GUARD_NOW ? Date.parse(env.GUARD_NOW) : Date.now());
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
  const snapshot = restore();
  const decided = prepare({
    restored: snapshot,
    states: await workflowStates(watched(snapshot)),
    now: clock(env),
    saved: Date.now(),
    checks: GUARDED,
    runUrl: runUrl(env),
  });
  save(decided.snapshot);
  report(env, decided.lines);
  output(env, { changes: String(decided.snapshot.changes.length > 0) });
}

async function planStep(env: NodeJS.ProcessEnv): Promise<void> {
  const now = clock(env);
  const snapshot = restored();
  // GUARD_STARTED is when the job began, in seconds, from its first step.
  const started = env.GUARD_STARTED ? Number(env.GUARD_STARTED) * 1000 : Date.now();
  const until = started + Number(env.GUARD_READ_SECONDS ?? READ_SECONDS) * 1000;
  const reading = await read(
    snapshot,
    now,
    { runs: listRuns, jobs: readJobs },
    timeouts(join(ROOT, ".github/workflows")),
    () => Date.now() >= until,
  );
  const decided = plan({
    restored: snapshot,
    reading,
    states: await workflowStates(watched(snapshot)),
    now,
    saved: Date.now(),
    line: Number(env.GUARD_LINE ?? LINE),
    checks: GUARDED,
    runUrl: runUrl(env),
  });
  save(decided.snapshot);
  // Asking costs no call.
  const { stdout } = await promisify(execFile)("gh", ["api", "rate_limit"]);
  const { remaining, reset } = z
    .object({
      resources: z.object({ core: z.object({ remaining: z.number(), reset: z.number() }) }),
    })
    .parse(JSON.parse(stdout)).resources.core;
  decided.lines.push(
    `GITHUB_TOKEN calls left this hour: ${remaining}, until ${new Date(reset * 1000).toISOString()}.`,
  );
  report(env, decided.lines);
  const events = decided.snapshot.events.map(({ title, text }) => ({ title, text }));
  output(env, {
    changes: String(decided.snapshot.changes.length > 0),
    events: JSON.stringify(events),
  });
}

async function apply(env: NodeJS.ProcessEnv): Promise<void> {
  const snapshot = restored();
  const lines: string[] = [];
  for (const found of snapshot.changes) {
    await gh(`${workflowPath(found.workflow)}/${found.to === "on" ? "enable" : "disable"}`, "PUT");
    lines.push(`Turned ${found.check} ${found.to}.`);
    const catchUp = GUARDED.find((check) => check.workflow === found.workflow)?.catchUp;
    if (found.to === "on" && found.offSince !== undefined && catchUp) {
      const heads = await catchUp(found.offSince);
      lines.push(...(await dispatchMissing(found.workflow, heads, found.saved, github)));
    }
  }
  save({ ...snapshot, changes: [] });
  report(env, lines);
}

if (import.meta.main) {
  const command = process.argv[2];
  if (command === "keys") keys(process.env);
  else if (command === "prepare") await prepareStep(process.env);
  else if (command === "plan") await planStep(process.env);
  else if (command === "apply") await apply(process.env);
  else {
    console.log("Usage: npx tsx src/tools/budget-guard.ts keys | prepare | plan | apply");
    process.exitCode = 2;
  }
}
