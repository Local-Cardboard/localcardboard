// The budget guard (decision 152) turns optional checks off until the 1st.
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
//   npx tsx src/tools/budget-guard.ts age      the nightly's check that the guard still runs:
//                                              fails when main's newest snapshot is over 12
//                                              hours old, or there is none, asking twice
// A decision is saved with its changes before apply makes them, so a run stopped in between
// leaves them for the next run, whose prepare makes them first.
// - The rule, for each check still on, highest priority first: it stays on only while the
//   month so far, plus the 7-day daily rate of the required work and of each
//   higher-priority check still on times the days left, plus its own rate for 6 hours,
//   plus the jobs in flight, is below LINE, 16,814 pool minutes ($15 buys 17,500, less room
//   for one late run). At or above it, the check goes off until the 1st. Each check is judged
//   on its own forecast, as the plan's model.mjs judges it.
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
//   from deciding, saving and applying. Every call fails once CALL_SECONDS pass, every call
//   of the read by READ_SECONDS into the job, and catch-up starts none after its deadline, so
//   no call can hold the job past its timeout (`worstSeconds`, below). An answer that doesn't
//   fit its shape, a time that doesn't parse among them, fails like any call.
// - Each read lists every day whose runs may still start a job it prices (LIST_DAYS), each
//   range on one page, and asks for the jobs of each run listed that is due: one it hasn't
//   read, one GitHub updated since it read it, one with a job that hadn't ended then, or one
//   it owes. A run read with every job ended isn't asked about again until GitHub updates it,
//   so a read never repeats work an earlier one did. Each page, of a listing or of a run's
//   jobs, is asked once more when it fails, so one failed call leaves nothing unread. A 403 or
//   429, as GitHub refuses a rate limit, isn't asked again. The read stops 15 minutes into the
//   job, when the jobs of a run it didn't owe fail, or with RESERVE of GITHUB_TOKEN's calls
//   left for the rest of the run. The run's log names what it didn't read, and the next read
//   asks for it again. So one fault makes a stop at most one run late, which LINE leaves
//   room for.
//   Nothing that answered is dropped. A day whose runs don't all list keeps those that did,
//   which are read; meanwhile the forecast adds the 7-day rate of all work over the time this
//   month since that day last listed. A run whose jobs don't all answer keeps those that did
//   and is owed: every read that lists it asks for all its jobs again, until they answer or
//   GitHub last updated it before the month and the 7 days before now. A run whose jobs answer
//   404 is gone, deleted since it was listed, and so is a run owed that a listing of every day
//   no longer shows: it's dropped, and its minutes are lost to the guard. The run's log names
//   each run gone, and its warning each day not listed and why, and each run still owed.
//   Until a read lists every day, asks about every run due and owes none, what it priced is a
//   lower bound on the month, so a stop decided on it stands; a check comes back on only on
//   the 1st, or once a lost month is read in full.
// - With no snapshot it can't tell its own stops from anyone's. It turns every check off,
//   reads the month again over as many runs as that takes, then applies the rule to every
//   check, so a manual stop needs redoing. Until then every check stays off: one found on,
//   registered since or turned back on by hand, goes off again and files why. A restore that
//   leaves no snapshot it can use, none at all (a miss, or a restore that failed or timed
//   out, which actions/cache reports as a miss), a file cut short or an older version's,
//   counts as lost. The rebuild saves a newer key, which the next restore takes over the bad
//   entry.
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
// Every snapshot's cache key starts with this, then its month.
const KEY_PREFIX = "guard-";
const LIMIT_DOLLARS = 15;
const CAP = FREE_POOL_MINUTES + LIMIT_DOLLARS / DOLLARS_PER_POOL_MINUTE;
// The line keeps back what one late guard run can cost. A check left on by a missed run
// starts jobs for 12 hours, then until the next run's switch: at most that run's longest
// run, 1,190 s (`worstSeconds`). At the plan's 1.2 times the ready-PR pushes of Nov 24-30,
// 2026 that would run each check, the busiest 12 hours and 1,190 s bring 40 deep runs of 12
// pool minutes and 44 every-word runs of 2.07: 686, 3.9% of the cap. None of it is taken
// off for the 6 hours the forecast counts, as that rate is a 7-day average and can be lower
// after a quiet week. So a run that forecasts under the line leaves the month under the cap
// even when the next run is missed, as long as required work runs at its forecast rate and
// no check's 12 hours and 1,190 s pass its busiest at 1.2 times.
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
// @internal Its test derives it from those pushes.
export const LINE = CAP - MISSED_RUN_BUFFER_MINUTES;
// The guard's schedule: a check it leaves on runs at least this long before the next look.
const STEP_DAYS = 0.25;
// How long after GitHub creates a run one of its jobs can start. A rerun is asked for up to
// RERUN_DAYS later. Nightly keeps one run in progress and one pending, and a newer run
// replaces the pending one, so a rerun waits behind one Nightly at most: up to a day for that
// run's flex job to start, then its minutes. Then the rerun's own flex job starts within a
// day. That's under RERUN_DAYS + 3 days, as long as no flex job waits on another flex job,
// which a test checks in every workflow. Every read, a rebuild's too, lists the runs created
// from this long before the earliest job it prices, the month's start or 7 days ago.
const LIST_DAYS = RERUN_DAYS + 3;
// How long into the job the read may go on: every call it makes fails by then. With every step
// before it at its timeout it starts by 535 s (`readStarts`), so it has 365 s. The most a run
// must read is the month's last listing and two 6-hour windows of runs, when the run before
// it read nothing: 151 s at 2.4 s a call, at 1.2 times the runs of Nov 24-30, 2026, as GitHub
// recorded them. That leaves it 2.4 times what it needs. The guard's job answers no push, so
// its timeout is its own to choose.
// @internal Its test replays that read.
export const READ_SECONDS = 900;
// The guard's own steps from the job's start to the read's, not counting the calls: 15 s
// measured Dec 1, 2026, the action steps' measured time included.
const STEPS_SECONDS = 15;

// How long into the job catch-up may start a call, with `checks` guarded: its last dispatch,
// the steps and plan's state reads after it still end by READ_SECONDS, so it never holds the
// job longer than the read does. 855 s with 2 checks.
const catchUpSeconds = (checks: number) =>
  READ_SECONDS - STEPS_SECONDS - (checks + 1) * CALL_SECONDS;

// How long into the job the read starts at the latest, in seconds, with `checks` guarded and
// no heads to catch up, when the action steps before it take all of `before`, their
// timeout-minutes, and every call its full CALL_SECONDS: the steps, prepare's state for each
// check, the last run's jobs asked twice, a state and a switch for each check, then plan's
// state for each check. With 2 checks and 7 steps of a minute: 15 + 420 + 20 + 20 + 40 + 20 =
// 535 s.
// @internal Its test holds the read's time to the workflow's timeouts.
export function readStarts(checks: number, before: number): number {
  const states = checks * CALL_SECONDS;
  return STEPS_SECONDS + before + states + 2 * CALL_SECONDS + 2 * states + states;
}

// The job's longest run, in seconds, with `checks` guarded, for its timeout, when every action
// step takes all of its timeout-minutes, `before` seconds of them before the read and `after`
// after it, and every call its full CALL_SECONDS: one that answers just inside it. A
// must-succeed call that takes longer fails the job sooner, its change saved before it. With 2
// checks, 420 s of steps before the read and 240 s after:
// - Before the read: `readStarts`, 535 s. On the 1st catch-up starts no call after 855 s, so
//   its last dispatch ends by 865 s; then the steps again, all 15 s of them taken here for a
//   bound, and plan's state for each check: 900 s.
// - The read: its calls end by READ_SECONDS, whenever they started.
// - After it: the action steps, a state and a switch for each check, 40 s, and 10 s of steps
//   (6 s measured).
// That's 900 + 240 + 40 + 10 = 1,190 s of the timeout's 1,260.
// @internal Only its test calls it, which holds it to the workflow's timeouts.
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
  // prover's inputs since then. Best effort: when it fails, or doesn't answer by catch-up's
  // deadline, the guard dispatches none, and each PR's next push runs the check. Each of its
  // calls takes `signal`, which aborts at that deadline.
  catchUp?: (offSince: number, signal: AbortSignal) => Promise<Head[]>;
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
  // The title of the event a stop raised, the one event that goes when the stop is dropped
  // (`eventsLeft`).
  event: z.string().optional(),
});
const Event = z.object({ title: z.string(), text: z.string() });
const Stop = z.object({ check: z.string(), workflow: z.string(), at: z.number() });
// A run whose jobs a read got in full, as GitHub had last updated it then, and whether the
// run and every job in it had ended.
const Seen = z.object({ id: z.number(), updated: z.number(), ended: z.boolean() });
// A run whose jobs a read asked for and didn't all get, and why.
const Owed = z.object({ id: z.number(), updated: z.number(), url: z.string(), failed: z.string() });
const Snapshot = z.object({
  version: z.literal(5),
  // The UTC month `off` and `overridden` belong to, as YYYY-MM.
  month: z.string(),
  // When a lost snapshot's month began to be read again, while that is under way.
  rebuilding: z.number().nullable(),
  // The runs read, while GitHub last updated them since the month and the 7 days before now.
  // A read asks about one again once GitHub updates it, or while it hadn't ended.
  seen: z.array(Seen),
  // Runs whose jobs didn't all answer: every read that lists one asks again, until they
  // answer or GitHub last updated it before the month and the 7 days before now.
  owed: z.array(Owed),
  // Each day a read lists, as YYYY-MM-DD, and when a read last listed all its runs.
  listed: z.array(z.object({ day: z.string(), at: z.number() })),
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
type Reading = Pick<Snapshot, "seen" | "owed" | "listed" | "jobs" | "running">;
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
  // Best effort: every other read. Any failure, a rate limit of either kind, a 5xx, the
  // network or no answer in time, comes back as `failed`, never thrown, and the run decides,
  // saves and applies on what it has: the month read so far is a lower bound, an event whose
  // job can't be read counts as not told and is sent again, and a head that can't be checked
  // counts as not run and is dispatched. A list asks each page once more when it fails, but
  // for a 403 or 429, and keeps every day and page that answered (`Listing`). A read's calls
  // also fail at `until`.
  runs: (days: string[], until?: number) => Promise<DayListing[]>;
  jobs: (run: number, until?: number) => Promise<Jobs>;
  // Whether `workflow` has a run for `sha` that GitHub created at `since` or later.
  ranSince: (
    workflow: string,
    sha: string,
    since: number,
    until?: number,
  ) => Promise<Tried<boolean>>;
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
  // Each day that didn't list in full, and why: the next read lists it again.
  unlisted: string[];
  // The time this month, in days, whose runs those days hid: on each, from when a read last
  // listed it, or its start, to now or its end.
  unseen: number;
  // Every day listed, every run due asked about, and none owed: what it found is the month,
  // not a lower bound on it.
  complete: boolean;
  done: number;
  due: number;
  // Runs GitHub no longer has, as after a deletion: their jobs answered 404, or, owed, a
  // listing of every day no longer shows them. Neither seen nor owed, their minutes lost.
  gone: { id: number; url: string }[];
  // Why it stopped short.
  stopped: string | null;
};

// Lists every day whose runs may still start a job it prices, then asks for the jobs of each
// run listed that is due: one not seen, one GitHub updated since it was seen, one seen before
// it ended, or one owed. The least recently updated first, until `shouldStop` names a reason
// or the jobs of a run not owed fail, each call by `until` at the latest. What answered is
// kept: a day that fails keeps the days that listed, and a run whose jobs don't all answer
// keeps those that did and is owed. A failed day or a run already owed doesn't stop the read,
// so one that never answers can't hold the month still. A run GitHub no longer has is dropped
// and doesn't stop the read. A job is priced once, by its id, however often its run is read.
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
  // A read stopped before it lists leaves every day unlisted, for the reason it stopped.
  const listing: DayListing[] = stop()
    ? days.map((day) => ({ day, found: [], failed: [stopped ?? ""] }))
    : await source.runs(days, until);
  const unlisted = listing.filter((found) => found.failed.length > 0);
  for (const found of listing) if (!found.failed.length) listed.set(found.day, now);
  // A day that fails doesn't stop the read, unless its time or its calls ran out meanwhile.
  if (unlisted.length) stop();
  const month = monthStart(now);
  const unseen = unlisted.reduce((sum, { day }) => {
    const start = Date.parse(`${day}T00:00:00Z`);
    const since = Math.max(listed.get(day) ?? start, month);
    return sum + Math.max(0, Math.min(now, start + DAY) - since) / DAY;
  }, 0);
  const shown = listing.flatMap((found) => found.found);
  const gone: Read["gone"] = [];
  // With every day listed, a run owed that none shows was deleted.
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
  // Daily rates over the last 7 days: the required work, and each guarded check by name.
  required: number;
  rates: Map<string, number>;
  // What the days that didn't list hid (Read's `unseen`), at the 7-day rate of all work: in
  // the forecast, never in `soFar`.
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

// The rule, over the checks still on, highest priority first, each on its own forecast. A
// check someone turned back on after the guard turned it off (`kept`) stays on. A check's
// rate counts in the forecasts below it only while it stays on, so when deep crosses,
// every-word is judged without deep and may fit. What days that didn't list hid counts in
// every forecast.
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

// `warnings` also show as annotations on the run.
type Decision = { snapshot: Snapshot; lines: string[]; warnings?: string[] };

// The events left once `dropped`, changes that will never be made, are dropped: each takes
// the event it raised, by its exact title, and no other, such as an untold one from an older
// stop of the same workflow. Every change dropped drops its events here.
function eventsLeft(events: readonly Event[], dropped: readonly Change[]): Event[] {
  return events.filter((event) => !dropped.some((found) => found.event === event.title));
}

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
  // At a month's start, a stop saved last month whose workflow is still on never took
  // effect: it never happened, so neither its turn-on nor its issue follows.
  const dropped = rollover
    ? restored.changes.filter((found) => found.to === "off" && isOn(found.workflow))
    : [];
  const never = new Set(dropped.map((found) => found.workflow));
  for (const stop of restored.off.filter((found) => never.has(found.workflow))) {
    lines.push(
      `${stop.check}: its stop of ${dayName(stop.at)} never took effect; dropped, and its issue with it.`,
    );
  }
  // Jobs that can't be read show no event told. Any attempt of an event's job that succeeded
  // told it.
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
  // The guard's own stops that took effect come back on.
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
  runAttempt: number;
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
    // Every check stays off until the month is read, as prepare turned them off when it was
    // lost. One found on, registered since or turned back on, goes off too, and files why.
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

// One issue per check a month: the title names both.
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

// The rebuild's first stop, from prepare, names no run. Each later stop names the run and
// attempt that made it, so a check turned off again after someone turned it back on files
// again, even from another attempt of one run. A resend keeps the title it was saved with.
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

// Dispatches `workflow` once on each commit in `heads` with no run of it since `since`, the
// time its change was first saved, starting no call after `until`: the heads left then aren't
// dispatched, and each PR's next push runs the check. A run stopped after some dispatches
// leaves that change saved, so the next run dispatches only the rest.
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
    // Past `until` this fails at once, without a call.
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

// What `call` answers, or a failure once `ms` pass, whether or not it ends: its signal aborts
// then, which kills gh's process, and a stand-in that ignores it is left behind.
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

// GitHub, through `unlimited` (`gh`, or a test's stand-in), sorted into the two kinds of call.
// Every call goes through `ask`, which fails it once `callMs` pass, or at `until` when a read
// gives one and that comes first.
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
  const sentJobs =
    restored?.sent == null ? { found: [], failed: [] } : await github.jobs(restored.sent);
  return prepare({ ...input, states, sentJobs });
}

// The read and the decision on it. Every workflow's state is read first, as the rule's "still
// on", and the read is best effort and stops with `reserve` calls left, so however it ends,
// the run still decides, saves and makes its changes.
export async function readAndPlan(
  input: Omit<Parameters<typeof plan>[0], "reading" | "states"> & {
    github: GitHub;
    timeoutOf: (workflow: string, job: string) => number;
    // When the read's time runs out, by the runner's clock: its calls fail then.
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

// Makes the saved changes in order. Right before turning a workflow off it reads that
// workflow's state again, and makes no call when it is already off. A change saved since this
// job `began` had no earlier try, so the workflow was turned off by hand while the guard read:
// that stop isn't the guard's, so the 1st leaves it off, and its issue goes. A change an
// earlier try saved may have been made by that try, so its stop stays the guard's. Once every
// switch is made, on each check turned back on at the month's start it dispatches the heads
// the check missed while off, until catch-up's deadline.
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

// The snapshot the restore step left, or null when it left none this run can use: no file, a
// file cut short, or another version's. Each counts as lost.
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
// When the job began, by the runner's clock: GUARD_STARTED, in seconds, from its first step.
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

// How old main's newest snapshot may be before the nightly fails: two of the guard's runs in
// a row saved nothing.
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

// main's newest cache entry whose key starts with KEY_PREFIX. The list is asked once more when
// the call fails, but for a 403 or 429, so one failed call files no issue.
export async function newestSnapshot(ask: Ask): Promise<CacheEntry | undefined> {
  const path = `actions/caches?ref=refs/heads/main&key=${KEY_PREFIX}&sort=created_at&direction=desc&per_page=1`;
  const { actions_caches } = await twice(ask, path, CacheList);
  return actions_caches[0];
}

// Fails when the guard has stopped running, or when main's cache list can't be read, saying which.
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

// The last apply names the events for the Tell Linear jobs, once a stop someone made by hand
// has taken its issue with it.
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
