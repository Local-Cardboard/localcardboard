// The budget guard (decision 21): every 6 hours, on GitHub's own runner, it keeps
// Blacksmith's month under $15 by turning optional checks off until the 1st, the last in
// GUARDED first. .github/workflows/budget-guard.yml runs it around saves of its snapshot to
// the Actions cache:
//   npx tsx src/tools/budget-guard.ts keys    names this run's cache keys
//   npx tsx src/tools/budget-guard.ts plan    reads the snapshot and GitHub's job records,
//                                             decides, and writes the snapshot with every
//                                             change it decided pending
//   npx tsx src/tools/budget-guard.ts apply   turns those workflows off or on, and writes
//                                             the snapshot with nothing pending
// The workflow saves the snapshot after each, so a run cancelled between them leaves its
// change pending, and the next run makes it before anything else.
// - The rule, for each check still on, highest priority first: it stays on only while the
//   month so far, plus the 7-day daily rate of the required work and of each
//   higher-priority check still on times the days left, plus its own rate for 6 hours,
//   plus the jobs in flight, is below 17,150 pool minutes ($15 buys 17,500; 2% is the
//   reserve). At or above it, the check goes off until the 1st.
// - Spend: every Blacksmith job priced as `npm run ci:usage` prices it, in the UTC month it
//   started. A job queued or running counts as its timeout-minutes times vCPUs / 2, once.
// - A workflow off that the snapshot doesn't list is a manual stop, left alone. One the
//   guard turned off that someone turned back on is left on until the 1st.
// - With no snapshot it can't tell its own stops from anyone's. It reads the month again,
//   with every check off while that takes more than one run, then applies the rule to every
//   check, so a manual stop needs redoing.
// For planted runs: GUARD_NOW (an ISO time) moves the clock, GUARD_LINE the line, and
// GUARD_RUNS how many runs' jobs one run reads.
import { execFile } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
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
// GITHUB_TOKEN may make 1,000 calls an hour. Listing takes one or two a day of the 37 to 61
// days listed, and each run's jobs one more.
const RUNS_READ = 700;
// GitHub's updated_at can trail the change it records by a moment.
const SLACK = 5 * 60_000;

// An optional check the guard may turn off: a workflow that holds nothing but that check,
// since turning it off stops all of it.
type Guarded = {
  name: string;
  workflow: string;
  // What a merge goes without while it is off, for the Linear issue.
  off: string;
  // Called when the guard turns the check back on at the month's start, with when it went
  // off, to run what it skipped. Deep on PRs (PR 10) dispatches deep here for each open
  // ready PR whose head changed the prover's inputs since then.
  catchUp?: (since: number) => Promise<string>;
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
});
const Event = z.object({ title: z.string(), text: z.string() });
const Snapshot = z.object({
  version: z.literal(1),
  // The UTC month `off` belongs to, as YYYY-MM.
  month: z.string(),
  // A lost snapshot's reading of the month is still under way.
  rebuilding: z.boolean(),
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
  off: z.array(z.object({ check: z.string(), workflow: z.string(), at: z.number() })),
  // Changes decided and saved but maybe not made, with the Linear issues they file.
  pending: z.object({ changes: z.array(Change), events: z.array(Event) }).nullable(),
});
export type Snapshot = z.infer<typeof Snapshot>;
type Change = z.infer<typeof Change>;
type Event = z.infer<typeof Event>;
type Reading = Pick<Snapshot, "since" | "jobs" | "running">;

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
const names = (checks: { check: string }[]) =>
  checks.map((found) => found.check).join(checks.length === 2 ? " and " : ", ");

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

// Reads the jobs of every run GitHub updated since the last read, at most `most` runs, the
// least recently updated first. A job is priced once, by its id.
export async function read(
  prev: Reading,
  now: number,
  most: number,
  source: Source,
  timeoutOf: (workflow: string, job: string) => number,
): Promise<Reading & { done: number; due: number }> {
  const from = lookFrom(now);
  const updated = (run: GitHubRun) => Date.parse(run.updated_at);
  const listed = new Map(
    (await source.runs(utcDays(from - RERUN_DAYS * DAY, now))).map((run) => [run.id, run]),
  );
  const due = [...listed.values()]
    .filter((run) => updated(run) >= Math.max(prev.since, from))
    .sort((a, b) => updated(a) - updated(b) || a.id - b.id);
  const taken = due.slice(0, most);
  const jobs = new Map(prev.jobs.filter((job) => job.started >= from).map((job) => [job.id, job]));
  // A job not seen for two days is gone: GitHub fails a job that waits a day for a runner.
  const running = new Map(
    prev.running.filter((job) => job.seen > now - 2 * DAY).map((job) => [job.id, job]),
  );
  const read = await inTurns(taken, async (run) => ({ run, jobs: await source.jobs(run.id) }));
  for (const { run, jobs: found } of read) {
    for (const job of found) {
      const { vcpus, rate } = runner(job.labels);
      if (vcpus === 0) continue;
      if (job.completed_at === null) {
        const reserve = timeoutOf(run.path, job.name) * (vcpus / 2) * rate;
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
  const next = due[taken.length];
  return {
    since: next ? updated(next) : now - SLACK,
    jobs: [...jobs.values()],
    running: [...running.values()],
    done: taken.length,
    due: due.length,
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

// The rule, over the checks still on, highest priority first. Once one goes off, each after
// it goes off too. ~/ci-bar/tools/model.mjs judges a check without the rate of a higher one
// it has just turned off, so when both cross in one run it keeps the lower one on: never
// in its scenarios, whose output this changes in no digit.
export function rule(
  money: Spend,
  checks: readonly { name: string }[],
  line: number,
): { name: string; forecast: number; on: boolean }[] {
  let committed = money.required;
  let stopped = false;
  return checks.map(({ name }) => {
    const own = money.rates.get(name) ?? 0;
    const forecast = money.soFar + committed * money.daysLeft + own * STEP_DAYS + money.inFlight;
    const on = !stopped && forecast < line;
    if (on) committed += own;
    else stopped = true;
    return { name, forecast, on };
  });
}

type Decision = { snapshot: Snapshot; lines: string[] };

// What to turn off or on, from the restored snapshot (null when lost), this run's reading,
// and GitHub's state of each workflow (true when active).
export function decide(input: {
  restored: Snapshot | null;
  reading: Reading & { done: number; due: number };
  states: ReadonlyMap<string, boolean>;
  now: number;
  line: number;
  checks: readonly Guarded[];
  runUrl: string;
}): Decision {
  const { restored, reading, now, line, checks, runUrl } = input;
  const lines: string[] = [];
  // A restored pending change counts as made: this run makes it first.
  const active = new Map(input.states);
  const changes = new Map<string, Change>();
  for (const change of restored?.pending?.changes ?? []) {
    active.set(change.workflow, change.to === "on");
    changes.set(change.workflow, change);
    lines.push(`Finishing a change an earlier run left pending: ${change.check} ${change.to}.`);
  }
  const events = [...(restored?.pending?.events ?? [])];
  const turn = (
    check: { check: string; workflow: string },
    to: "on" | "off",
    offSince?: number,
  ) => {
    if (active.get(check.workflow) === (to === "on")) return false;
    active.set(check.workflow, to === "on");
    changes.set(check.workflow, { check: check.check, workflow: check.workflow, to, offSince });
    return true;
  };
  const named = (check: Guarded) => ({ check: check.name, workflow: check.workflow });
  let off = restored?.off ?? [];
  let rebuilding = restored === null || restored.rebuilding;
  if (restored === null) lines.push("No snapshot: reading the month again.");
  if (restored && restored.month !== monthKey(now) && !restored.rebuilding) {
    for (const stop of off) {
      if (turn(stop, "on", stop.at)) lines.push(`${stop.check}: back on for ${monthName(now)}.`);
    }
    off = [];
  }

  const money = spend(reading, now, checks);
  const until = dayName(nextMonth(now));
  const rates = [...money.rates].map(([name, rate]) => `, ${name} ${rate.toFixed(1)}`).join("");
  const numbers = [
    `${monthName(now)} so far: ${count(money.soFar)} pool minutes from Blacksmith jobs that ended; in flight: ${count(money.inFlight)} reserved for ${reading.running.length} jobs.`,
    `7-day daily rates: required work ${money.required.toFixed(1)}${rates}; ${money.daysLeft.toFixed(2)} days left; line ${count(line)}.`,
  ];
  lines.push(
    `Read ${reading.done} of ${reading.due} runs updated since the last read.`,
    ...numbers,
  );
  const facts = { numbers, runUrl, until, month: monthName(now), line };

  if (rebuilding && reading.done < reading.due) {
    const stopped = checks.filter((check) => turn(named(check), "off"));
    off = checks.map(
      (check) =>
        off.find((stop) => stop.workflow === check.workflow) ?? { ...named(check), at: now },
    );
    const turned = names(stopped.map((check) => ({ check: check.name })));
    lines.push(`Still reading: every check stays off.${turned ? ` Turned off ${turned}.` : ""}`);
    if (stopped.length) events.push(rebuildingEvent(stopped, facts));
  } else if (rebuilding) {
    rebuilding = false;
    const back: Guarded[] = [];
    const kept: Guarded[] = [];
    off = [];
    for (const [index, verdict] of rule(money, checks, line).entries()) {
      const check = checks[index]!;
      lines.push(
        `${check.name}: forecast ${count(verdict.forecast)}, ${verdict.on ? "on" : "off"}.`,
      );
      if (verdict.on) {
        if (turn(named(check), "on")) back.push(check);
      } else {
        turn(named(check), "off");
        off.push({ ...named(check), at: now });
        kept.push(check);
      }
    }
    if (back.length || kept.length) events.push(rebuiltEvent(back, kept, facts));
  } else if (reading.done < reading.due) {
    lines.push("The read isn't finished, so nothing changes until the next run.");
  } else {
    const candidates = checks.filter((check) => {
      const stop = off.find((found) => found.workflow === check.workflow);
      const on = active.get(check.workflow) ?? false;
      if (stop && on)
        lines.push(
          `${check.name}: turned off on ${dayName(stop.at)}, then back on by hand; left on until the 1st.`,
        );
      else if (stop) lines.push(`${check.name}: off until ${until}.`);
      else if (!on) lines.push(`${check.name}: off by hand; left alone.`);
      return !stop && on;
    });
    const stopped: { check: Guarded; forecast: number }[] = [];
    for (const [index, verdict] of rule(money, candidates, line).entries()) {
      const check = candidates[index]!;
      lines.push(
        `${check.name}: forecast ${count(verdict.forecast)}, ${verdict.on ? "stays on" : "turned off"}.`,
      );
      if (verdict.on) continue;
      turn(named(check), "off");
      off = [...off, { ...named(check), at: now }];
      stopped.push({ check, forecast: verdict.forecast });
    }
    if (stopped.length) events.push(turnedOffEvent(stopped, facts));
  }

  const pending = changes.size || events.length ? { changes: [...changes.values()], events } : null;
  return {
    snapshot: {
      version: 1,
      month: monthKey(now),
      rebuilding,
      since: reading.since,
      jobs: reading.jobs,
      running: reading.running,
      off,
      pending,
    },
    lines,
  };
}

type Facts = { numbers: string[]; runUrl: string; until: string; month: string; line: number };

const notes = (
  facts: Facts,
) => `**Found while:** Budget guard, run ${facts.runUrl}. Filed by: GitHub Actions (\`.github/workflows/budget-guard.yml\`)

+++ Agent notes

- ${facts.numbers.join("\n- ")}
- The rule and its 6-hourly runs: \`src/tools/budget-guard.ts\`, decision 21.

+++`;

const without = (checks: Guarded[]) =>
  checks.map((check) => `- ${check.name}: ${check.off}`).join("\n");

function turnedOffEvent(stopped: { check: Guarded; forecast: number }[], facts: Facts): Event {
  const list = names(stopped.map(({ check }) => ({ check: check.name })));
  const forecasts = stopped.map(
    ({ check, forecast }) => `${count(forecast)} pool minutes with ${check.name} on`,
  );
  return {
    title: `Budget guard: ${list} off until ${facts.until}`,
    text: `**What's wrong:** The budget guard turned ${list} off until ${facts.until}, 00:00 UTC: ${facts.month}'s forecast reached ${forecasts.join(", ")}, at or past its line of ${count(facts.line)} pool minutes ($${LIMIT_DOLLARS} buys ${count(CAP)}).

**Why it matters:** Until then a merge goes without:
${without(stopped.map(({ check }) => check))}

**Done when:** The guard turns it back on on ${facts.until}. Turned back on by hand in GitHub's Actions tab, it stays on until then, and the month may pass $${LIMIT_DOLLARS}.

${notes(facts)}`,
  };
}

function rebuildingEvent(stopped: Guarded[], facts: Facts): Event {
  const list = names(stopped.map((check) => ({ check: check.name })));
  return {
    title: `Budget guard: ${list} off while it reads ${facts.month} again`,
    text: `**What's wrong:** The budget guard found no snapshot of ${facts.month}'s spend in the Actions cache, so it reads the month from GitHub's job records again, over as many runs as GITHUB_TOKEN's 1,000 calls an hour need. Until it has, it turned ${list} off.

**Why it matters:** Meanwhile a merge goes without:
${without(stopped)}

**Done when:** The guard has read the month and applied its rule to every check. It files what it turned back on.

${notes(facts)}`,
  };
}

function rebuiltEvent(back: Guarded[], kept: Guarded[], facts: Facts): Event {
  const list = (checks: Guarded[]) =>
    names(checks.map((check) => ({ check: check.name }))) || "none";
  return {
    title: `Budget guard: read ${facts.month} again after a lost snapshot`,
    text: `**What's wrong:** The budget guard lost its snapshot of ${facts.month}'s spend and read the month again. With no snapshot it can't tell its own stops from anyone's, so it applied its rule to every check. Turned back on: ${list(back)}. Off until ${facts.until}: ${list(kept)}.${kept.length ? `\n\nA merge goes without:\n${without(kept)}` : ""}

**Why it matters:** A check someone had turned off by hand may be back on.

**Done when:** Each check stopped by hand before is off again, in GitHub's Actions tab.

${notes(facts)}`,
  };
}

const workflowPath = (workflow: string) => `actions/workflows/${basename(workflow)}`;

async function workflowStates(workflows: Iterable<string>): Promise<Map<string, boolean>> {
  const states = new Map<string, boolean>();
  for (const workflow of new Set(workflows)) {
    const { state } = z.object({ state: z.string() }).parse(await gh(workflowPath(workflow)));
    states.set(workflow, state === "active");
  }
  return states;
}

function restore(): Snapshot | null {
  if (!existsSync(SNAPSHOT)) return null;
  const parsed = Snapshot.safeParse(JSON.parse(readFileSync(SNAPSHOT, "utf8")));
  if (!parsed.success)
    console.log(`The snapshot doesn't parse, so it counts as lost: ${parsed.error.message}`);
  return parsed.success ? parsed.data : null;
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
  console.log(lines.join("\n"));
  const summary = lines.map((line) => `- ${line}\n`).join("");
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
}

const clock = (env: NodeJS.ProcessEnv) => (env.GUARD_NOW ? Date.parse(env.GUARD_NOW) : Date.now());

function keys(env: NodeJS.ProcessEnv): void {
  const now = clock(env);
  const month = monthKey(now);
  output(env, {
    key: `guard-${month}-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT ?? 1}`,
    month,
    previous: monthKey(monthStart(now) - 1),
  });
}

async function plan(env: NodeJS.ProcessEnv): Promise<void> {
  const now = clock(env);
  const restored = restore();
  const start: Reading = restored ?? { since: 0, jobs: [], running: [] };
  const reading = await read(
    start,
    now,
    Number(env.GUARD_RUNS ?? RUNS_READ),
    { runs: listRuns, jobs: readJobs },
    timeouts(join(ROOT, ".github/workflows")),
  );
  const states = await workflowStates([
    ...GUARDED.map((check) => check.workflow),
    ...(restored?.off ?? []).map((stop) => stop.workflow),
  ]);
  const { snapshot, lines } = decide({
    restored,
    reading,
    states,
    now,
    line: Number(env.GUARD_LINE ?? LINE),
    checks: GUARDED,
    runUrl: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
  });
  save(snapshot);
  // Asking costs no call.
  const { stdout } = await promisify(execFile)("gh", ["api", "rate_limit"]);
  const { remaining, reset } = z
    .object({
      resources: z.object({ core: z.object({ remaining: z.number(), reset: z.number() }) }),
    })
    .parse(JSON.parse(stdout)).resources.core;
  lines.push(
    `GITHUB_TOKEN calls left this hour: ${remaining}, until ${new Date(reset * 1000).toISOString()}.`,
  );
  report(env, lines);
  output(env, { pending: String(snapshot.pending !== null) });
}

async function apply(env: NodeJS.ProcessEnv): Promise<void> {
  const snapshot = restore();
  if (!snapshot) throw new Error("No snapshot to apply: the plan step writes one.");
  const lines: string[] = [];
  for (const change of snapshot.pending?.changes ?? []) {
    await gh(
      `${workflowPath(change.workflow)}/${change.to === "on" ? "enable" : "disable"}`,
      "PUT",
    );
    lines.push(`Turned ${change.check} ${change.to}.`);
    const catchUp = GUARDED.find((check) => check.workflow === change.workflow)?.catchUp;
    if (change.offSince !== undefined && catchUp) lines.push(await catchUp(change.offSince));
  }
  const events = snapshot.pending?.events ?? [];
  save({ ...snapshot, pending: null });
  if (lines.length) report(env, lines);
  output(env, { events: JSON.stringify(events) });
}

if (import.meta.main) {
  const command = process.argv[2];
  if (command === "keys") keys(process.env);
  else if (command === "plan") await plan(process.env);
  else if (command === "apply") await apply(process.env);
  else {
    console.log("Usage: npx tsx src/tools/budget-guard.ts keys | plan | apply");
    process.exitCode = 2;
  }
}
