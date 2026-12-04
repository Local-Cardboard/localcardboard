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
  type Ask,
  billed,
  CALL_SECONDS,
  callsLeft,
  DAY,
  type DayListing,
  DOLLARS_PER_POOL_MINUTE,
  FREE_POOL_MINUTES,
  firstLine,
  type GitHubJob,
  gh,
  inTurns,
  type Jobs,
  type Listing,
  listRuns,
  monthStart,
  readJobs,
  RERUN_DAYS,
  runner,
  twice,
  utcDays,
} from "./ci-usage";

const ROOT = resolve(import.meta.dirname, "../..");
const SNAPSHOT = join(ROOT, ".budget-guard/snapshot.json");
const KEY_PREFIX = "guard-";
const LIMIT_DOLLARS = 15;
const CAP = FREE_POOL_MINUTES + LIMIT_DOLLARS / DOLLARS_PER_POOL_MINUTE;
const PEAK_12H_BUFFER_MULTIPLIER = 1.2;
const PEAK_12H_DEEP_RUNS = 40;
const DEEP_RUN_POOL_MINUTES = 12;
const PEAK_12H_EVERY_WORD_RUNS = 44;
const EVERY_WORD_POOL_MINUTES = 2.07;
const MISSED_RUN_BUFFER_MINUTES = Math.ceil(
  PEAK_12H_BUFFER_MULTIPLIER *
    (PEAK_12H_DEEP_RUNS * DEEP_RUN_POOL_MINUTES +
      PEAK_12H_EVERY_WORD_RUNS * EVERY_WORD_POOL_MINUTES),
);
// @internal
export const LINE = CAP - MISSED_RUN_BUFFER_MINUTES;
const STEP_DAYS = 0.25;
// How long after GitHub creates a run one of its jobs can start. A rerun is asked for up to
// RERUN_DAYS later. Nightly keeps one run in progress and one pending, and a newer run
// replaces the pending one, so a rerun waits behind one Nightly at most: up to a day for that
// run's flex job to start, then its minutes. Then the rerun's own flex job starts within a
// day. That's under RERUN_DAYS + 3 days, as long as no flex job waits on another flex job,
// which a test checks in every workflow. Every read, a rebuild's too, lists the runs created
// from this long before the earliest job it prices, the month's start or 7 days ago.
const LIST_DAYS = RERUN_DAYS + 3;
// @internal
export const READ_SECONDS = 900;
const STEPS_SECONDS = 15;

const catchUpSeconds = (checks: number) =>
  READ_SECONDS - STEPS_SECONDS - (checks + 1) * CALL_SECONDS;

// @internal
export function readStarts(checks: number, before: number): number {
  const states = checks * CALL_SECONDS;
  return STEPS_SECONDS + before + states + 2 * CALL_SECONDS + 2 * states + states;
}

// @internal
export function worstSeconds(checks: number, before: number, after: number): number {
  const states = checks * CALL_SECONDS;
  const caughtUp = catchUpSeconds(checks) + CALL_SECONDS + STEPS_SECONDS + states;
  return Math.max(readStarts(checks, before), caughtUp, READ_SECONDS) + after + 2 * states + 10;
}

// GITHUB_TOKEN's calls, shared by every workflow in the repo (15,000 an hour on Dec 1, 2026),
// that the read leaves. After it, the run reads each check's state again and turns it off, two
// calls per check, and the failure alert reads a few of the run's records. The read checks
// before its listing, which lists every day it starts, and before each run's jobs, so it can
// spend past the check its listing or 16 calls in flight, each asked twice when it fails: 368
// calls for the longest window, 64 days, at the plan's 1.2 times the runs of Nov 24-30, 2026,
// as GitHub recorded them.
// @internal Its test holds it to that listing.
export const RESERVE = 800;

export type Head = { ref: string; sha: string };

type Guarded = {
  name: string;
  workflow: string;
  off: string;
  catchUp?: (offSince: number, signal: AbortSignal) => Promise<Head[]>;
};

const GUARDED: readonly Guarded[] = [];

const Change = z.object({
  check: z.string(),
  workflow: z.string(),
  to: z.enum(["on", "off"]),
  offSince: z.number().optional(),
  saved: z.number(),
  event: z.string().optional(),
});
const Event = z.object({ title: z.string(), text: z.string() });
const Stop = z.object({ check: z.string(), workflow: z.string(), at: z.number() });
const Seen = z.object({ id: z.number(), updated: z.number(), ended: z.boolean() });
const Owed = z.object({ id: z.number(), updated: z.number(), url: z.string(), failed: z.string() });
const Snapshot = z.object({
  version: z.literal(5),
  month: z.string(),
  rebuilding: z.number().nullable(),
  seen: z.array(Seen),
  owed: z.array(Owed),
  listed: z.array(z.object({ day: z.string(), at: z.number() })),
  jobs: z.array(
    z.object({ id: z.number(), workflow: z.string(), started: z.number(), pool: z.number() }),
  ),
  running: z.array(z.object({ id: z.number(), reserve: z.number(), seen: z.number() })),
  off: z.array(Stop),
  overridden: z.array(z.string()),
  events: z.array(Event),
  sent: z.number().nullable(),
  changes: z.array(Change),
});
export type Snapshot = z.infer<typeof Snapshot>;
type Change = z.infer<typeof Change>;
type Event = z.infer<typeof Event>;
type Reading = Pick<Snapshot, "seen" | "owed" | "listed" | "jobs" | "running">;
type Named = { check: string; workflow: string };

export type Tried<T> = { value: T } | { failed: string };

export async function tried<T>(call: () => Promise<T>): Promise<Tried<T>> {
  try {
    return { value: await call() };
  } catch (error) {
    return { failed: firstLine(error) };
  }
}

export type GitHub = {
  states: (workflows: Iterable<string>) => Promise<Map<string, boolean>>;
  turn: (workflow: string, to: "on" | "off") => Promise<void>;
  dispatch: (workflow: string, ref: string) => Promise<void>;
  runs: (days: string[], until?: number) => Promise<DayListing[]>;
  jobs: (run: number, until?: number) => Promise<Jobs>;
  ranSince: (
    workflow: string,
    sha: string,
    since: number,
    until?: number,
  ) => Promise<Tried<boolean>>;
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
  unlisted: string[];
  unseen: number;
  complete: boolean;
  done: number;
  due: number;
  gone: { id: number; url: string }[];
  stopped: string | null;
};

export async function read(
  prev: Reading,
  now: number,
  source: Pick<GitHub, "runs" | "jobs">,
  timeoutOf: (workflow: string, job: string) => number,
  shouldStop: () => string | null,
  until = Infinity,
): Promise<Read> {
  const from = lookFrom(now);
  const days = utcDays(from - LIST_DAYS * DAY, now);
  const jobs = new Map(prev.jobs.filter((job) => job.started >= from).map((job) => [job.id, job]));
  // A job not seen for two days is gone: GitHub fails a job that waits a day for a runner.
  const running = new Map(
    prev.running.filter((job) => job.seen > now - 2 * DAY).map((job) => [job.id, job]),
  );
  // A run GitHub last updated before `from` started every job it has before then too.
  const seen = new Map(prev.seen.filter((run) => run.updated >= from).map((run) => [run.id, run]));
  const owed = new Map(prev.owed.filter((run) => run.updated >= from).map((run) => [run.id, run]));
  const listed = new Map(
    prev.listed.filter((found) => days.includes(found.day)).map((found) => [found.day, found.at]),
  );
  const owedBefore = new Set(owed.keys());
  let stopped: string | null = null;
  const stop = () => {
    stopped ??= shouldStop();
    return stopped !== null;
  };
  const failed = (why: string) => {
    stopped ??= shouldStop() ?? `a read failed: ${why}`;
  };
  const listing: DayListing[] = stop()
    ? days.map((day) => ({ day, found: [], failed: [stopped ?? ""] }))
    : await source.runs(days, until);
  const unlisted = listing.filter((found) => found.failed.length > 0);
  for (const found of listing) if (!found.failed.length) listed.set(found.day, now);
  if (unlisted.length) stop();
  const month = monthStart(now);
  const unseen = unlisted.reduce((sum, { day }) => {
    const start = Date.parse(`${day}T00:00:00Z`);
    const since = Math.max(listed.get(day) ?? start, month);
    return sum + Math.max(0, Math.min(now, start + DAY) - since) / DAY;
  }, 0);
  const shown = listing.flatMap((found) => found.found);
  const gone: Read["gone"] = [];
  if (!unlisted.length) {
    const ids = new Set(shown.map((run) => run.id));
    for (const run of owed.values()) {
      if (ids.has(run.id)) continue;
      owed.delete(run.id);
      gone.push({ id: run.id, url: run.url });
    }
  }
  const due = shown
    .map((run) => ({
      id: run.id,
      path: run.path,
      updated: Date.parse(run.updated_at),
      url: run.html_url,
      completed: run.status === "completed",
    }))
    .filter((run) => {
      const known = seen.get(run.id);
      const changed = !known || known.updated !== run.updated || !known.ended;
      return run.updated >= from && (changed || owed.has(run.id));
    })
    .sort((a, b) => a.updated - b.updated || a.id - b.id);
  let asked = 0;
  let done = 0;
  const found = await inTurns(due, async (run): Promise<GitHubJob[]> => {
    if (stop()) return [];
    asked++;
    const answer = await source.jobs(run.id, until);
    const [why] = answer.failed;
    if (answer.gone) {
      seen.delete(run.id);
      owed.delete(run.id);
      gone.push({ id: run.id, url: run.url });
    } else if (why === undefined) {
      done++;
      owed.delete(run.id);
      const ended = run.completed && answer.found.every((job) => job.completed_at !== null);
      seen.set(run.id, { id: run.id, updated: run.updated, ended });
    } else {
      seen.delete(run.id);
      owed.set(run.id, { id: run.id, updated: run.updated, url: run.url, failed: why });
      if (!owedBefore.has(run.id)) failed(why);
    }
    return answer.found;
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
  return {
    seen: [...seen.values()],
    owed: [...owed.values()],
    listed: [...listed].map(([day, at]) => ({ day, at })),
    jobs: [...jobs.values()],
    running: [...running.values()],
    unlisted: unlisted.map((found) => `${dayName(Date.parse(found.day))} (${found.failed[0]})`),
    unseen,
    complete: !unlisted.length && asked === due.length && owed.size === 0,
    done,
    due: due.length,
    gone,
    stopped,
  };
}

export type Spend = {
  soFar: number;
  inFlight: number;
  daysLeft: number;
  required: number;
  rates: Map<string, number>;
  unlisted: number;
};

export function spend(
  reading: Pick<Read, "jobs" | "running" | "unseen">,
  now: number,
  checks: readonly Guarded[],
): Spend {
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
  const all = [...rates.values()].reduce((sum, rate) => sum + rate, required);
  return {
    soFar,
    inFlight,
    daysLeft: (nextMonth(now) - now) / DAY,
    required,
    rates,
    unlisted: reading.unseen * all,
  };
}

export type Verdict = { name: string; forecast: number; on: boolean };

export function rule(
  money: Spend,
  checks: readonly { name: string; kept?: boolean }[],
  line: number,
): Verdict[] {
  let committed = money.required;
  return checks.map(({ name, kept = false }) => {
    const own = money.rates.get(name) ?? 0;
    const forecast =
      money.soFar + committed * money.daysLeft + own * STEP_DAYS + money.inFlight + money.unlisted;
    const on = kept || forecast < line;
    if (on) committed += own;
    return { name, forecast, on };
  });
}

type Decision = { snapshot: Snapshot; lines: string[]; warnings?: string[] };

function eventsLeft(events: readonly Event[], dropped: readonly Change[]): Event[] {
  return events.filter((event) => !dropped.some((found) => found.event === event.title));
}

const fileJob = (title: string) => `Tell Linear (${title}) / File it in Linear`;

export function prepare(input: {
  restored: Snapshot | null;
  states: ReadonlyMap<string, boolean>;
  sentJobs: Listing<GitHubJob>;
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
        version: 5,
        month: monthKey(now),
        rebuilding: now,
        seen: [],
        owed: [],
        listed: [],
        jobs: [],
        running: [],
        off: [],
        overridden: [],
        events: stopped.length ? [lostEvent(stopped, now, runUrl, null)] : [],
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
  const dropped = rollover
    ? restored.changes.filter((found) => found.to === "off" && isOn(found.workflow))
    : [];
  const never = new Set(dropped.map((found) => found.workflow));
  for (const stop of restored.off.filter((found) => never.has(found.workflow))) {
    lines.push(
      `${stop.check}: its stop of ${dayName(stop.at)} never took effect; dropped, and its issue with it.`,
    );
  }
  const { sentJobs } = input;
  const events = eventsLeft(restored.events, dropped).filter((event) => {
    const tries = sentJobs.found.filter((found) => found.name === fileJob(event.title));
    if (tries.some((found) => found.conclusion === "success")) {
      lines.push(`Told Linear in run ${restored.sent}: ${event.title}.`);
      return false;
    }
    const job = tries.at(-1);
    const why =
      restored.sent === null
        ? "not sent yet"
        : job
          ? `run ${restored.sent}'s job for it ended ${job.conclusion ?? "unfinished"}`
          : sentJobs.failed.length
            ? `run ${restored.sent}'s jobs couldn't be read (${sentJobs.failed[0]})`
            : `run ${restored.sent}'s job for it never ran`;
    lines.push(`Sending again, as ${why}: ${event.title}.`);
    return true;
  });
  const back = rollover
    ? restored.off
        .filter((stop) => !never.has(stop.workflow) && !isOn(stop.workflow))
        .map((stop) => change(stop, "on", saved, { offSince: stop.at }))
    : [];
  const changes = ordered(
    [
      ...restored.changes.filter(
        (found) => !dropped.includes(found) && !back.some((on) => on.workflow === found.workflow),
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
  runAttempt: number;
}): Decision {
  const { restored, reading, now, saved, line, checks, runUrl } = input;
  const isOn = (workflow: string) => input.states.get(workflow) ?? false;
  const lines: string[] = [];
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
    `${monthName(now)} so far: ${count(money.soFar)} pool minutes from Blacksmith jobs that ended; in flight: ${count(money.inFlight)} reserved for ${reading.running.length} jobs.${money.unlisted > 0 ? ` Not listed: ${count(money.unlisted)} estimated, in the forecast only.` : ""}`,
    `7-day daily rates: required work ${money.required.toFixed(1)}${rates}; ${money.daysLeft.toFixed(2)} days left; line ${count(line)}.`,
  ];
  const { unlisted } = reading;
  const warnings = [
    ...(unlisted.length
      ? [
          `${unlisted.length === 1 ? "One day's" : `${unlisted.length} days'`} runs couldn't all be listed: ${unlisted.join("; ")}. The next read lists them again. Until one lists them, the forecast adds ${count(money.unlisted)} pool minutes for the runs created on them this month since each last listed (${(reading.unseen * 24).toFixed(1)} hours), at the 7-day rate of all work.`,
        ]
      : []),
    ...reading.owed.map(
      (run) =>
        `Run ${run.id} (${run.url}) is owed: its jobs couldn't all be read (${run.failed}). Until a read gets them, its minutes are missing and the month is a lower bound.`,
    ),
  ];
  lines.push(
    ...warnings,
    `Read the jobs of ${reading.done} of ${reading.due} runs due: those new, updated or still running since they were read, and those owed.`,
    ...reading.gone.map(
      (run) =>
        `Run ${run.id} (${run.url}) is gone: GitHub no longer has it, so its minutes are lost to the guard.`,
    ),
    ...(reading.stopped
      ? [
          `Stopped short: ${reading.stopped.replace(/\.$/, "")}. The next run asks for the runs still due. What's read so far is a lower bound on the month, so a stop decided on it stands.`,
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
    const found = checks.filter((check) => isOn(check.workflow));
    for (const check of found) {
      const event = lostEvent(
        [check],
        rebuilding,
        runUrl,
        `${input.runId} attempt ${input.runAttempt}`,
      );
      changes.push(change(named(check), "off", saved, { event: event.title }));
      if (!events.some((queued) => queued.title === event.title)) events.push(event);
    }
    changes = ordered(changes, checks);
    lines.push(
      `Still reading the month again: every check stays off.${found.length ? ` Turning off ${names(found)}, found on.` : ""}`,
    );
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
      seen: reading.seen,
      owed: reading.owed,
      listed: reading.listed,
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
    "The rule and its 6-hourly runs: `src/tools/budget-guard.ts`, decision 152.",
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

function stopEvent(check: Guarded, verdict: Verdict, facts: Facts): Event {
  return {
    title: `Budget guard: ${check.name} off until ${facts.until}`,
    text: `**What's wrong:** The budget guard turned ${check.name} off until ${facts.until}, 00:00 UTC: ${facts.month}'s forecast with ${check.name} on reached ${count(verdict.forecast)} pool minutes, at or past its line of ${count(facts.line)} ($${LIMIT_DOLLARS} buys ${count(CAP)}).

**Why it matters:** Until then a merge goes without:
${without([check])}

**Done when:** ${facts.until} begins and the guard turns it back on. To keep it on anyway, turn its workflow back on in GitHub's Actions tab: the guard leaves it on until then and counts what it spends, so the month may pass $${LIMIT_DOLLARS}.

${notes(facts.runUrl, facts.numbers)}`,
  };
}

function lostEvent(stopped: Guarded[], at: number, runUrl: string, run: string | null): Event {
  const month = monthName(at);
  const by = run === null ? "" : ` in run ${run}`;
  return {
    title: `Budget guard: snapshot lost on ${dayName(at)}, ${names(stopped)} off${by} while it reads ${month} again`,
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

export async function dispatchMissing(
  workflow: string,
  heads: readonly Head[],
  since: number,
  github: Pick<GitHub, "ranSince" | "dispatch">,
  until = Infinity,
): Promise<string[]> {
  const lines: string[] = [];
  const firsts = heads.filter(
    (head, index) => heads.findIndex((found) => found.sha === head.sha) === index,
  );
  const file = basename(workflow);
  const name = (head: Head) => `${head.ref} (${head.sha.slice(0, 8)})`;
  for (const [index, head] of firsts.entries()) {
    const at = name(head);
    const ran = await github.ranSince(workflow, head.sha, since, until);
    if ("value" in ran && ran.value) {
      lines.push(`${file} already ran on ${at} since ${new Date(since).toISOString()}.`);
      continue;
    }
    if (Date.now() >= until) {
      const left = firsts.slice(index).map(name).join(", ");
      lines.push(
        `Out of time to catch up: ${file} not dispatched on ${left}; each PR's next push runs it.`,
      );
      break;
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

async function within<T>(ms: number, what: string, call: (signal: AbortSignal) => Promise<T>) {
  if (ms <= 0) throw new Error(`no time left to ask GitHub for ${what}`);
  const controller = new AbortController();
  const answer = call(controller.signal);
  answer.catch(() => {});
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`GitHub didn't answer ${what} in ${ms / 1000} s`);
      controller.abort(error);
      reject(error);
    }, ms);
  });
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

export function gitHub(unlimited: Ask, callMs = CALL_SECONDS * 1000): GitHub {
  const ask =
    (until = Infinity): Ask =>
    (path, method, fields) =>
      within(Math.min(callMs, until - Date.now()), path, (signal) =>
        unlimited(path, method, fields, signal),
      );
  return {
    async states(workflows) {
      const states = new Map<string, boolean>();
      for (const workflow of new Set(workflows)) {
        const { state } = z
          .object({ state: z.string() })
          .parse(await ask()(workflowPath(workflow)));
        states.set(workflow, state === "active");
      }
      return states;
    },
    async turn(workflow, to) {
      await ask()(`${workflowPath(workflow)}/${to === "on" ? "enable" : "disable"}`, "PUT");
    },
    async dispatch(workflow, ref) {
      await ask()(`${workflowPath(workflow)}/dispatches`, "POST", { ref });
    },
    runs: (days, until) => listRuns(days, ask(until)),
    jobs: (run, until) => readJobs(run, ask(until)),
    ranSince: (workflow, sha, since, until) =>
      tried(async () => {
        // GitHub records a run's creation to the second and compares at that precision, so a
        // bound with milliseconds misses a run made in the same second.
        const second = new Date(Math.floor(since / 1000) * 1000)
          .toISOString()
          .replace(".000Z", "Z");
        const created = encodeURIComponent(`>=${second}`);
        const path = `${workflowPath(workflow)}/runs?head_sha=${sha}&created=${created}&per_page=1`;
        const Count = z.object({ total_count: z.number() });
        const { total_count } = await twice(ask(until), path, Count);
        return total_count > 0;
      }),
    left: () => callsLeft()?.remaining ?? null,
  };
}

const watched = (snapshot: Snapshot | null, checks: readonly Guarded[]) => [
  ...checks.map((check) => check.workflow),
  ...(snapshot?.off ?? []).map((stop) => stop.workflow),
  ...(snapshot?.changes ?? []).map((found) => found.workflow),
];

export async function readAndPrepare(
  input: Omit<Parameters<typeof prepare>[0], "states" | "sentJobs"> & { github: GitHub },
): Promise<Decision> {
  const { restored, github } = input;
  const states = await github.states(watched(restored, input.checks));
  const sentJobs =
    restored?.sent == null ? { found: [], failed: [] } : await github.jobs(restored.sent);
  return prepare({ ...input, states, sentJobs });
}

export async function readAndPlan(
  input: Omit<Parameters<typeof plan>[0], "reading" | "states"> & {
    github: GitHub;
    timeoutOf: (workflow: string, job: string) => number;
    until: number;
    reserve: number;
  },
): Promise<Decision> {
  const states = await input.github.states(watched(input.restored, input.checks));
  const shouldStop = () => {
    if (Date.now() >= input.until) return "its time ran out";
    const left = input.github.left();
    return left !== null && left <= input.reserve
      ? `GITHUB_TOKEN has ${left} calls left this hour, within the ${input.reserve} the run keeps for the rest of its work`
      : null;
  };
  const { restored, now, github, timeoutOf, until } = input;
  const reading = await read(restored, now, github, timeoutOf, shouldStop, until);
  return plan({ ...input, reading, states });
}

export async function applyChanges(
  snapshot: Snapshot,
  github: GitHub,
  checks: readonly Guarded[],
  began: number,
): Promise<Decision> {
  const lines: string[] = [];
  let { off, events } = snapshot;
  const back: Change[] = [];
  for (const found of snapshot.changes) {
    if (found.to === "off" && !(await github.states([found.workflow])).get(found.workflow)) {
      if (found.saved < began) {
        lines.push(`${found.check}: already off.`);
        continue;
      }
      off = off.filter((stop) => stop.workflow !== found.workflow);
      events = eventsLeft(events, [found]);
      lines.push(`${found.check}: turned off by hand since its state was read; left alone.`);
      continue;
    }
    await github.turn(found.workflow, found.to);
    lines.push(`Turned ${found.check} ${found.to}.`);
    if (found.to === "on") back.push(found);
  }
  const until = began + catchUpSeconds(checks.length) * 1000;
  for (const found of back) {
    const catchUp = checks.find((check) => check.workflow === found.workflow)?.catchUp;
    const offSince = found.offSince;
    if (offSince === undefined || !catchUp) continue;
    const what = `the heads ${found.check} missed`;
    const heads = await tried(() =>
      within(until - Date.now(), what, (signal) => catchUp(offSince, signal)),
    );
    lines.push(
      ...("value" in heads
        ? await dispatchMissing(found.workflow, heads.value, found.saved, github, until)
        : [
            `Couldn't read the heads ${found.check} missed while off, so none is dispatched; each PR's next push runs it (${heads.failed}).`,
          ]),
    );
  }
  return { snapshot: { ...snapshot, off, events, changes: [] }, lines };
}

function restore(): Snapshot | null {
  if (!existsSync(SNAPSHOT)) return null;
  let why: string;
  try {
    const parsed = Snapshot.safeParse(JSON.parse(readFileSync(SNAPSHOT, "utf8")));
    if (parsed.success) return parsed.data;
    why = parsed.error.message;
  } catch (error) {
    why = firstLine(error);
  }
  console.log(`The snapshot restored can't be used, so it counts as lost: ${why}`);
  return null;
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
const began = (env: NodeJS.ProcessEnv) =>
  env.GUARD_STARTED ? Number(env.GUARD_STARTED) * 1000 : Date.now();
const runUrl = (env: NodeJS.ProcessEnv) =>
  `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;

function keys(env: NodeJS.ProcessEnv): void {
  const now = clock(env);
  const month = monthKey(now);
  output(env, {
    key: `${KEY_PREFIX}${month}-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT ?? 1}`,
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
  const decided = await readAndPlan({
    restored: restored(),
    now: clock(env),
    saved: Date.now(),
    line: Number(env.GUARD_LINE ?? LINE),
    checks: GUARDED,
    runUrl: runUrl(env),
    runId: Number(env.GITHUB_RUN_ID),
    runAttempt: Number(env.GITHUB_RUN_ATTEMPT ?? 1),
    github,
    timeoutOf: timeouts(join(ROOT, ".github/workflows")),
    until: began(env) + Number(env.GUARD_READ_SECONDS ?? READ_SECONDS) * 1000,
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

const STALE_HOURS = 12;
const CacheList = z.object({
  actions_caches: z.array(z.object({ key: z.string(), created_at: z.string() })),
});
type CacheEntry = z.infer<typeof CacheList>["actions_caches"][number];

export function snapshotAgeSeconds(newest: CacheEntry | undefined, now: number): number {
  const key = new RegExp(`^${KEY_PREFIX}${monthKey(now)}-\\d+-\\d+-final$`);
  if (!newest || !key.test(newest.key) || !z.iso.datetime().safeParse(newest.created_at).success)
    return -1;
  const age = Math.floor(now / 1000) - Math.floor(Date.parse(newest.created_at) / 1000);
  return Math.max(-1, age);
}

// Why the guard has stopped running, from the newest cache entry on main whose key starts with
// KEY_PREFIX, or null when one was saved at most STALE_HOURS before `now`. GitHub can stop a
// schedule with no job that fails, so the nightly checks this.
export function stale(newest: CacheEntry | undefined, now: number): string | null {
  if (!newest) return `No budget guard snapshot in main's cache: no key starts with ${KEY_PREFIX}.`;
  if (now - Date.parse(newest.created_at) <= (STALE_HOURS * DAY) / 24) return null;
  return `The budget guard's newest snapshot, ${newest.key}, was saved at ${newest.created_at}, over ${STALE_HOURS} hours ago: the guard has stopped running.`;
}

export async function newestSnapshot(ask: Ask): Promise<CacheEntry | undefined> {
  const path = `actions/caches?ref=refs/heads/main&key=${KEY_PREFIX}&sort=created_at&direction=desc&per_page=1`;
  const { actions_caches } = await twice(ask, path, CacheList);
  return actions_caches[0];
}

async function ageStep(): Promise<void> {
  const newest = await tried(() => newestSnapshot(gh));
  if ("failed" in newest) {
    console.log(
      `::error::Couldn't read main's cache list, so the guard's age is unknown: ${newest.failed}`,
    );
    process.exitCode = 1;
    return;
  }
  const now = Date.now();
  output(process.env, { age: String(snapshotAgeSeconds(newest.value, now)) });
  const why = stale(newest.value, now);
  if (why === null) {
    console.log(
      `The newest snapshot, ${newest.value?.key}, was saved at ${newest.value?.created_at}.`,
    );
    return;
  }
  console.log(`::error::${why}`);
  process.exitCode = 1;
}

async function applyStep(env: NodeJS.ProcessEnv): Promise<void> {
  const applied = await applyChanges(restored(), github, GUARDED, began(env));
  save(applied.snapshot);
  report(env, applied.lines);
  output(env, { events: JSON.stringify(applied.snapshot.events) });
}

if (import.meta.main) {
  const command = process.argv[2];
  if (command === "keys") keys(process.env);
  else if (command === "prepare") await prepareStep(process.env);
  else if (command === "plan") await planStep(process.env);
  else if (command === "apply") await applyStep(process.env);
  else if (command === "age") await ageStep();
  else {
    console.log("Usage: npx tsx src/tools/budget-guard.ts keys | prepare | plan | apply | age");
    process.exitCode = 2;
  }
}
