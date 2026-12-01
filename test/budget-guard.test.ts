import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  type Dispatcher,
  dispatchMissing,
  plan,
  prepare,
  type Read,
  read,
  rule,
  type Snapshot,
  type Spend,
  spend,
  timeouts,
} from "../src/tools/budget-guard";
import { type GitHubJob, type GitHubRun, RateLimited } from "../src/tools/ci-usage";

const DEEP = { name: "deep", workflow: ".github/workflows/deep.yml", off: "the deep scope" };
const EVERY_WORD = {
  name: "every-word",
  workflow: ".github/workflows/every-word-pr.yml",
  off: "every word",
};
const CHECKS = [DEEP, EVERY_WORD];
const NOW = Date.parse("2026-12-20T12:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// When a change is saved, by the runner's clock.
const SAVED = Date.parse("2026-12-01T06:00:00Z");
const RUN_URL = "https://github.com/o/r/actions/runs/9";

const money = (over: Partial<Spend> = {}): Spend => ({
  soFar: 10_000,
  inFlight: 41,
  daysLeft: 10,
  required: 611,
  rates: new Map([
    ["deep", 100],
    ["every-word", 30],
  ]),
  ...over,
});

describe("the rule", () => {
  it("turns the lowest-priority check off first: its forecast carries every higher one's rate", () => {
    // deep: 10,000 + 611 x 10 + 100 x 0.25 + 41 = 16,176. every-word: 10,000 + (611 + 100)
    // x 10 + 30 x 0.25 + 41 = 17,158.5, past 17,150.
    expect(rule(money(), CHECKS, 17_150)).toEqual([
      { name: "deep", forecast: 16_176, on: true, with: null },
      { name: "every-word", forecast: 17_158.5, on: false, with: null },
    ]);
    expect(rule(money({ required: 610 }), CHECKS, 17_150).map((v) => v.on)).toEqual([true, true]);
  });

  it("turns a check off at the line, not only past it", () => {
    expect(rule(money({ inFlight: 32.5 }), CHECKS, 17_150)[1]).toMatchObject({
      forecast: 17_150,
      on: false,
    });
  });

  it("turns each lower check off with a higher one, and says so when its own forecast was under", () => {
    // deep's 6 hours alone cross: 13,050 + 4,000 + 400 x 0.25 + 41 = 17,191. Without deep's
    // rate every-word would fit, 17,098.5, which model.mjs would keep on.
    const rates = new Map([
      ["deep", 400],
      ["every-word", 30],
    ]);
    expect(rule(money({ soFar: 13_050, required: 400, rates }), CHECKS, 17_150)).toEqual([
      { name: "deep", forecast: 17_191, on: false, with: null },
      { name: "every-word", forecast: 17_098.5, on: false, with: "deep" },
    ]);
  });

  it("keeps on a check someone turned back on, and counts its rate below it", () => {
    // deep kept: 16,176 past a line of 16,000. every-word carries deep's 100 a day: 17,158.5.
    const kept = [{ ...DEEP, kept: true }, EVERY_WORD];
    expect(rule(money(), kept, 16_000)).toEqual([
      { name: "deep", forecast: 16_176, on: true, with: null },
      { name: "every-word", forecast: 17_158.5, on: false, with: null },
    ]);
  });

  it("leaves a check that is already off out of the forecasts after it", () => {
    // every-word alone: 13,000 + 400 x 10 + 7.5 + 41. With deep on it would add 1,000.
    const found = rule(money({ soFar: 13_000, required: 400 }), [EVERY_WORD], 17_150);
    expect(found).toEqual([{ name: "every-word", forecast: 17_048.5, on: true, with: null }]);
  });
});

// A run GitHub lists, updated `updated` hours before NOW.
function run(id: number, workflow: string, updated: number): GitHubRun {
  const at = new Date(NOW - updated * HOUR).toISOString();
  return {
    id,
    path: workflow,
    event: "pull_request",
    head_sha: "abc",
    head_branch: "b",
    status: "completed",
    conclusion: "success",
    created_at: at,
    updated_at: at,
    html_url: `https://github.com/o/r/actions/runs/${id}`,
  };
}

// A job that started `start` hours before NOW and ran `minutes`, or is still running.
function job(id: number, label: string, start: number, minutes: number | null): GitHubJob {
  const started = NOW - start * HOUR;
  return {
    id,
    name: "CI",
    run_attempt: 1,
    labels: [label],
    runner_name: "r",
    started_at: new Date(started).toISOString(),
    completed_at: minutes === null ? null : new Date(started + minutes * 60_000).toISOString(),
    conclusion: minutes === null ? null : "success",
  };
}

const TWO = "blacksmith-2vcpu-ubuntu-2404";
const EIGHT = "blacksmith-8vcpu-ubuntu-2404";
const EIGHT_ARM = "blacksmith-8vcpu-ubuntu-2404-arm";

// GitHub's answers, failing a call to a run in `refuse` with what it names.
function source(
  runs: GitHubRun[],
  jobs: Record<number, GitHubJob[]>,
  refuse: Record<number, Error> = {},
) {
  const asked: number[] = [];
  return {
    asked,
    runs: async () => runs,
    jobs: async (id: number) => {
      asked.push(id);
      if (refuse[id]) throw refuse[id];
      return jobs[id] ?? [];
    },
  };
}

const EMPTY = { since: 0, jobs: [], running: [] };
const TEN = () => 10;
const NEVER = () => false;

describe("reading GitHub's job records", () => {
  it("prices each Blacksmith job that ended, once, and reserves those still running", async () => {
    const github = source(
      [run(1, ".github/workflows/ci.yml", 3), run(2, ".github/workflows/deep.yml", 2)],
      {
        1: [job(11, TWO, 3, 3.5), job(12, "ubuntu-24.04", 3, 30)],
        2: [job(21, EIGHT, 2, 2.1), job(22, EIGHT, 0.1, null)],
      },
    );
    const first = await read(EMPTY, NOW, github, TEN, NEVER);
    expect(first.jobs.map(({ id, pool }) => [id, pool])).toEqual([
      [11, 4],
      [21, 12],
    ]);
    expect(first.running).toEqual([{ id: 22, reserve: 40, seen: NOW }]);
    expect(first).toMatchObject({ complete: true, done: 2, due: 2, since: NOW - 5 * 60_000 });

    // The deep job ends and its run is updated: priced once, no longer reserved.
    const later = NOW + HOUR;
    const again = source(
      [{ ...run(2, ".github/workflows/deep.yml", 0), updated_at: new Date(later).toISOString() }],
      {
        2: [job(21, EIGHT, 2, 2.1), job(22, EIGHT, 0.1, 3)],
      },
    );
    const second = await read(first, later, again, TEN, NEVER);
    expect(second.jobs.map(({ id }) => id)).toEqual([11, 21, 22]);
    expect(second.running).toEqual([]);
  });

  // The plan's timeout-minutes x vCPUs / 2, at any billing rate: 4 x 8 / 2 = 16, not ARM's 10.
  it("reserves a job in flight at its timeout times vCPUs / 2, whatever its runner bills", async () => {
    const github = source([run(1, "a", 1)], { 1: [job(11, EIGHT_ARM, 0.1, null)] });
    const found = await read(EMPTY, NOW, github, () => 4, NEVER);
    expect(found.running).toEqual([{ id: 11, reserve: 16, seen: NOW }]);
  });

  it("stops when its time runs out, the least recently updated first, and the next read carries on", async () => {
    const runs = [run(3, "a", 1), run(1, "a", 5), run(2, "a", 3)];
    const github = source(runs, { 3: [job(31, TWO, 1, 1)] });
    const first = await read(EMPTY, NOW, github, TEN, () => github.asked.length >= 2);
    expect(github.asked).toEqual([1, 2]);
    expect(first).toMatchObject({ complete: false, done: 2, due: 3, since: NOW - HOUR });
    expect(first.stopped).toBe("its 3 minutes ran out");

    const next = source(runs, { 3: [job(31, TWO, 1, 1)] });
    const second = await read(first, NOW, next, TEN, NEVER);
    expect(next.asked).toEqual([3]);
    expect(second).toMatchObject({ complete: true, jobs: [{ id: 31 }] });
  });

  it("stops at GitHub's rate limit, keeps what it read, and carries on from the first run it couldn't read", async () => {
    const runs = [run(1, "a", 5), run(2, "a", 3), run(3, "a", 1)];
    const jobs = { 1: [job(11, TWO, 5, 1)], 3: [job(31, TWO, 1, 1)] };
    const limited = new RateLimited("GitHub's rate limit: no calls left.");
    const github = source(runs, jobs, { 2: limited });
    const first = await read(EMPTY, NOW, github, TEN, NEVER);
    expect(first).toMatchObject({
      complete: false,
      since: NOW - 3 * HOUR,
      stopped: limited.message,
    });
    expect(first.jobs.map(({ id }) => id).toSorted()).toEqual([11, 31]);

    const next = source(runs, jobs);
    const second = await read(first, NOW, next, TEN, NEVER);
    expect(next.asked).toEqual([2, 3]);
    expect(second.complete).toBe(true);
    expect(second.jobs.map(({ id }) => id).toSorted()).toEqual([11, 31]);
  });

  it("keeps the last reading when GitHub refuses the list of runs for its rate limit", async () => {
    const prev = { since: NOW - HOUR, jobs: [], running: [] };
    const refused = {
      runs: async () => {
        throw new RateLimited("GitHub's rate limit: asked to wait 60 s.");
      },
      jobs: async () => [],
    };
    const found = await read(prev, NOW, refused, TEN, NEVER);
    expect(found).toMatchObject({ complete: false, since: NOW - HOUR, done: 0 });
  });

  it("fails on any other refusal, so the run goes red", async () => {
    const github = source([run(1, "a", 1)], {}, { 1: new Error("HTTP 502") });
    await expect(read(EMPTY, NOW, github, TEN, NEVER)).rejects.toThrow("HTTP 502");
  });

  it("forgets jobs from before the month and the 7 days before now", async () => {
    const prev = {
      since: NOW - HOUR,
      jobs: [
        // Dec 20: the month reaches back further than 7 days.
        { id: 1, workflow: "a", started: Date.parse("2026-11-30T23:59:00Z"), pool: 4 },
        { id: 2, workflow: "a", started: Date.parse("2026-12-01T00:00:00Z"), pool: 4 },
      ],
      running: [],
    };
    const found = await read(prev, NOW, source([], {}), TEN, NEVER);
    expect(found.jobs.map(({ id }) => id)).toEqual([2]);
  });
});

describe("spend", () => {
  it("counts the month so far and splits the last 7 days into required work and each check", () => {
    const now = Date.parse("2026-12-03T00:00:00Z");
    const jobs = [
      { id: 1, workflow: ".github/workflows/ci.yml", started: now - 2 * HOUR, pool: 70 },
      { id: 2, workflow: DEEP.workflow, started: now - 3 * HOUR, pool: 14 },
      // In the 7 days, not in the month.
      {
        id: 3,
        workflow: ".github/workflows/ci.yml",
        started: Date.parse("2026-11-30T23:00:00Z"),
        pool: 7,
      },
    ];
    const running = [{ id: 4, reserve: 20, seen: now }];
    const found = spend({ since: 0, jobs, running }, now, CHECKS);
    expect(found).toMatchObject({ soFar: 84, inFlight: 20, daysLeft: 29, required: 11 });
    expect(found.rates.get("deep")).toBe(2);
  });
});

const snapshot = (over: Partial<Snapshot> = {}): Snapshot => ({
  version: 2,
  month: "2026-12",
  rebuilding: null,
  since: NOW - 6 * HOUR,
  jobs: [],
  running: [],
  off: [],
  overridden: [],
  events: [],
  changes: [],
  ...over,
});

const DONE: Read = {
  since: NOW - 5 * 60_000,
  jobs: [],
  running: [],
  complete: true,
  done: 4,
  due: 4,
  stopped: null,
};
const PARTIAL: Read = { ...DONE, complete: false, done: 2, stopped: "its 3 minutes ran out" };
const states = (deep: boolean, everyWord: boolean) =>
  new Map([
    [DEEP.workflow, deep],
    [EVERY_WORD.workflow, everyWord],
  ]);
const stopOf = (check: typeof DEEP, at = NOW - DAY) => ({
  check: check.name,
  workflow: check.workflow,
  at,
});
const planned = (over: Partial<Parameters<typeof plan>[0]>) =>
  plan({
    restored: snapshot(),
    reading: DONE,
    states: states(true, true),
    now: NOW,
    saved: SAVED,
    line: 17_150,
    checks: CHECKS,
    runUrl: RUN_URL,
    ...over,
  });
const prepared = (over: Partial<Parameters<typeof prepare>[0]>) =>
  prepare({
    restored: snapshot(),
    states: states(true, true),
    now: NOW,
    saved: SAVED,
    checks: CHECKS,
    runUrl: RUN_URL,
    ...over,
  });
const turns = (decided: { snapshot: Snapshot }) =>
  decided.snapshot.changes.map(({ check, to }) => `${check} ${to}`);
const titles = (decided: { snapshot: Snapshot }) =>
  decided.snapshot.events.map(({ title }) => title);

describe("turning checks off", () => {
  it("turns a check off until the 1st, saved before it is made, and files why", () => {
    const decided = planned({ line: 0 });
    expect(decided.snapshot.off.map((stop) => stop.check)).toEqual(["every-word", "deep"]);
    expect(decided.snapshot.changes).toContainEqual({
      check: "deep",
      workflow: DEEP.workflow,
      to: "off",
      saved: SAVED,
    });
    const deep = decided.snapshot.events.find((event) => event.title.includes("deep"))!;
    expect(deep.title).toBe("Budget guard: deep off until Jan 1, 2027");
    expect(deep.text).toContain("- deep: the deep scope");
    expect(deep.text).toContain(`run ${RUN_URL}`);
  });

  // A run stopped between the two calls must leave every-word off and deep on, never the
  // other way round.
  it("turns several checks off the lowest priority first", () => {
    expect(turns(planned({ line: 0 }))).toEqual(["every-word off", "deep off"]);
  });

  it("files one issue per check, and says when one went off only with a higher one", () => {
    // 11 days left. deep: 12,700 + 400 x 11 + 400 x 0.25 = 17,200, past 17,150 on its own 6
    // hours. every-word, without deep's rate: 17,100, under it.
    const reading = { ...DONE, jobs: jobsFor({ soFar: 12_700, required: 400, deep: 400 }) };
    const decided = planned({ reading, now: DEC_21 });
    expect(titles(decided).toSorted()).toEqual([
      "Budget guard: deep off until Jan 1, 2027",
      "Budget guard: every-word off until Jan 1, 2027",
    ]);
    const [everyWord, deep] = decided.snapshot.events;
    expect(deep!.text).toContain("forecast with deep on reached 17,200 pool minutes, at or past");
    expect(everyWord!.text).toContain("it turned deep off in the same run");
    expect(everyWord!.text).toContain("was 17,100 pool minutes, under its line");
  });

  it("changes nothing under the line", () => {
    expect(planned({}).snapshot.changes).toEqual([]);
  });

  // GitHub's job records read so far are a lower bound on the month.
  it("turns a check off on a read that stopped short", () => {
    const decided = planned({ reading: PARTIAL, line: 0 });
    expect(turns(decided)).toEqual(["every-word off", "deep off"]);
    expect(decided.lines).toContain(
      "Stopped short: its 3 minutes ran out. The next run carries on from there. What's read so far is a lower bound on the month, so a stop decided on it stands.",
    );
  });

  it("leaves a check stopped by hand alone", () => {
    const decided = planned({ states: states(true, false), line: 0 });
    expect(turns(decided)).toEqual(["deep off"]);
    expect(decided.lines).toContain("every-word: off by hand; left alone.");
  });
});

// The trailing week as GitHub's records give it, at Dec 21 00:00 UTC (11 days left):
// `soFar` pool minutes this month, of which deep's are `deep` and the rest required work,
// all in the last 7 days.
const DEC_21 = Date.parse("2026-12-21T00:00:00Z");
function jobsFor({ soFar, required, deep }: { soFar: number; required: number; deep: number }) {
  const at = DEC_21 - HOUR;
  const deepPool = deep * 7;
  const others = soFar - deepPool;
  return [
    { id: 1, workflow: DEEP.workflow, started: at, pool: deepPool },
    { id: 2, workflow: ".github/workflows/ci.yml", started: at, pool: required * 7 },
    // Earlier this month, before the week.
    {
      id: 3,
      workflow: ".github/workflows/ci.yml",
      started: Date.parse("2026-12-02T00:00:00Z"),
      pool: others - required * 7,
    },
  ];
}

describe("a check someone turned back on", () => {
  const restored = snapshot({ off: [stopOf(DEEP)] });

  it("is theirs until the 1st: left on, never turned off again, its spend counted", () => {
    // Required work 400 a day and deep 100, 11 days left, 7,000 so far, 41 in flight.
    // every-word with deep's rate counted: 7,000 + 500 x 11 + 41 = 12,541, past a line of
    // 12,000. Without it, 11,441: under.
    const reading = {
      ...DONE,
      jobs: jobsFor({ soFar: 7_000, required: 400, deep: 100 }),
      running: [{ id: 9, reserve: 41, seen: DEC_21 }],
    };
    const decided = planned({ restored, reading, now: DEC_21, line: 12_000 });
    expect(decided.snapshot.off.map((stop) => stop.check)).toEqual(["every-word"]);
    expect(decided.snapshot.overridden).toEqual([DEEP.workflow]);
    expect(turns(decided)).toEqual(["every-word off"]);
    expect(decided.lines).toContain(
      "deep: turned off on Dec 19, 2026, then back on by hand; left on until the 1st, its spend counted.",
    );

    // Past the line on its own, it still stays on.
    const later = planned({ restored: decided.snapshot, states: states(true, false), line: 0 });
    expect(turns(later)).toEqual([]);
    expect(later.lines).toContain("deep: forecast 0, kept on by hand.");
  });

  it("found off again is a manual stop, which the 1st leaves alone", () => {
    const overridden = planned({ restored, line: 99_999 }).snapshot;
    const stopped = planned({ restored: overridden, states: states(false, true), line: 99_999 });
    expect(stopped.lines).toContain("deep: off by hand; left alone.");
    const january = prepared({
      restored: stopped.snapshot,
      states: states(false, true),
      now: Date.parse("2027-01-01T00:17:00Z"),
    });
    expect(turns(january)).toEqual([]);
  });
});

describe("events", () => {
  it("sends each event on every run for 7 days, so a run stopped before Linear only delays it", () => {
    const first = planned({ line: 0 }).snapshot;
    // The next run: both stops hold, nothing new to decide.
    const next = planned({ restored: { ...first, changes: [] }, states: states(false, false) });
    expect(titles(next)).toEqual(titles({ snapshot: first }));
    const week = planned({
      restored: { ...first, changes: [] },
      states: states(false, false),
      now: NOW + 7 * DAY,
    });
    expect(titles(week)).toEqual([]);
  });

  it("still sends a stop's event from a run stopped after saving it", () => {
    const cancelled = planned({ line: 0 }).snapshot;
    const finished = prepared({ restored: cancelled });
    expect(titles(finished)).toEqual(titles({ snapshot: cancelled }));
  });
});

describe("before the read", () => {
  it("makes a change an earlier run saved first, keeping when it was saved", () => {
    const saved = snapshot({
      off: [stopOf(EVERY_WORD, NOW - HOUR)],
      changes: [{ check: "every-word", workflow: EVERY_WORD.workflow, to: "off", saved: SAVED }],
    });
    // The run was stopped before it turned every-word off.
    const decided = prepared({ restored: saved, saved: SAVED + DAY });
    expect(decided.snapshot.changes).toEqual(saved.changes);
    expect(decided.snapshot.off).toEqual(saved.off);
  });

  it("turns its own stops back on at the month's start, the highest priority first, and not a manual stop", () => {
    const november = snapshot({
      month: "2026-11",
      off: [
        stopOf(EVERY_WORD, Date.parse("2026-11-28T06:17:00Z")),
        stopOf(DEEP, Date.parse("2026-11-29T00:17:00Z")),
      ],
    });
    const now = Date.parse("2026-12-01T00:17:00Z");
    const decided = prepared({ restored: november, states: states(false, false), now });
    expect(decided.snapshot).toMatchObject({ month: "2026-12", off: [], overridden: [] });
    expect(decided.snapshot.changes).toEqual([
      {
        check: "deep",
        workflow: DEEP.workflow,
        to: "on",
        offSince: Date.parse("2026-11-29T00:17:00Z"),
        saved: SAVED,
      },
      {
        check: "every-word",
        workflow: EVERY_WORD.workflow,
        to: "on",
        offSince: Date.parse("2026-11-28T06:17:00Z"),
        saved: SAVED,
      },
    ]);
    expect(decided.lines).toEqual([
      "deep: back on for December 2026.",
      "every-word: back on for December 2026.",
    ]);

    const manual = snapshot({ month: "2026-11", off: [stopOf(DEEP)] });
    expect(turns(prepared({ restored: manual, states: states(false, false), now }))).toEqual([
      "deep on",
    ]);
  });

  it("with no snapshot, turns every check off, the lowest priority first, and files it", () => {
    const decided = prepared({ restored: null, states: states(true, true) });
    expect(decided.snapshot.rebuilding).toBe(NOW);
    expect(turns(decided)).toEqual(["every-word off", "deep off"]);
    expect(titles(decided)).toEqual([
      "Budget guard: snapshot lost on Dec 20, 2026, checks off while it reads December 2026 again",
    ]);
  });
});

describe("a lost snapshot", () => {
  const lost = prepared({ restored: null, states: states(true, false) }).snapshot;
  const rebuilding = { ...lost, changes: [] };

  it("keeps every check off while the read stops short, and turns none back on", () => {
    const decided = planned({
      restored: rebuilding,
      reading: PARTIAL,
      states: states(false, true),
    });
    expect(decided.snapshot.rebuilding).toBe(NOW);
    expect(turns(decided)).toEqual([]);
    expect(decided.lines).toContain(
      "Still reading the month again: the checks it turned off stay off.",
    );
  });

  it("once read in full, applies the rule to every check, manual stops too, and files what it did", () => {
    const decided = planned({ restored: rebuilding, states: states(false, false) });
    expect(decided.snapshot).toMatchObject({ rebuilding: null, off: [] });
    expect(turns(decided)).toEqual(["deep on", "every-word on"]);
    const event = decided.snapshot.events.at(-1)!;
    expect(event.title).toBe(
      "Budget guard: read December 2026 again after the snapshot lost on Dec 20, 2026",
    );
    expect(event.text).toContain(
      "Turned back on: deep and every-word. Off until Jan 1, 2027: none.",
    );
  });
});

describe("dispatching what a check missed while it was off", () => {
  // GitHub, with the runs each dispatch makes, created when it's made.
  function stand() {
    const runs: { workflow: string; sha: string; created: number }[] = [];
    let clock = SAVED;
    const dispatched: string[] = [];
    const heads: Record<string, string> = { a: "aaaaaaaaaa", b: "bbbbbbbbbb", c: "cccccccccc" };
    const github: Dispatcher & { stopAfter: number } = {
      stopAfter: Infinity,
      ranSince: async (workflow, sha, since) =>
        runs.some(
          (found) => found.workflow === workflow && found.sha === sha && found.created >= since,
        ),
      dispatch: async (workflow, ref) => {
        if (dispatched.length >= github.stopAfter) throw new Error("run stopped");
        clock += 1_000;
        dispatched.push(ref);
        runs.push({ workflow, sha: heads[ref]!, created: clock });
      },
    };
    const all = Object.entries(heads).map(([ref, sha]) => ({ ref, sha }));
    return { github, dispatched, runs, all };
  }

  it("dispatches each head once, however often a stopped run is made again", async () => {
    const { github, dispatched, all } = stand();
    github.stopAfter = 1;
    await expect(dispatchMissing(DEEP.workflow, all, SAVED, github)).rejects.toThrow("run stopped");
    github.stopAfter = Infinity;
    await dispatchMissing(DEEP.workflow, all, SAVED, github);
    await dispatchMissing(DEEP.workflow, all, SAVED, github);
    expect(dispatched).toEqual(["a", "b", "c"]);
  });

  it("counts only runs since the change was saved", async () => {
    const { github, dispatched, runs, all } = stand();
    runs.push({ workflow: DEEP.workflow, sha: "aaaaaaaaaa", created: SAVED - 1 });
    const lines = await dispatchMissing(DEEP.workflow, all.slice(0, 1), SAVED, github);
    expect(dispatched).toEqual(["a"]);
    expect(lines).toEqual(["Dispatched deep.yml on a (aaaaaaaa)."]);
  });
});

describe("timeouts", () => {
  const timeoutOf = timeouts(".github/workflows");

  it("reads a job's timeout-minutes by the name GitHub gives it", () => {
    expect(timeoutOf(".github/workflows/ci.yml", "CI")).toBe(10);
    expect(timeoutOf(".github/workflows/ci.yml", "Tree check")).toBe(5);
  });

  it("takes the workflow's longest for a job it can't name, and the longest of all for a workflow not here", () => {
    expect(timeoutOf(".github/workflows/ci.yml", "arm 2v")).toBe(10);
    expect(timeoutOf(".github/workflows/gone.yml", "x")).toBe(15);
  });
});

describe("the workflow", () => {
  type Step = {
    name: string;
    if?: string;
    uses?: string;
    run?: string;
    with?: Record<string, unknown>;
  };
  const workflow = parse(readFileSync(".github/workflows/budget-guard.yml", "utf8")) as {
    on: Record<string, unknown>;
    permissions: object;
    concurrency: { "cancel-in-progress": boolean };
    jobs: Record<string, { permissions?: object; steps?: Step[] }>;
  };
  const steps = workflow.jobs.guard!.steps!;

  // GitHub runs a scheduled workflow on the default branch. A run by hand could pick any
  // branch, change main's workflows from there and keep its snapshot in that branch's cache,
  // and a guard on github.ref can't stop it: GitHub compares strings ignoring case.
  it("starts only from its schedule", () => {
    expect(Object.keys(workflow.on)).toEqual(["schedule"]);
  });

  it("turns workflows off and on with actions: write and reads source, nothing more", () => {
    expect(workflow.permissions).toEqual({});
    expect(workflow.jobs.guard!.permissions).toEqual({ actions: "write", contents: "read" });
    expect(workflow.concurrency["cancel-in-progress"]).toBe(false);
  });

  // actions/cache/save warns and passes when its upload fails. A lookup of the exact key right
  // after, failing on a miss, makes that a failed job (test/nightly-workflow.test.ts's shape).
  it("looks up every cache entry it saves", () => {
    const saves = steps.flatMap((save, index) => {
      if (!save.uses?.startsWith("actions/cache/save@")) return [];
      const check = steps[index + 1];
      const looksUp =
        check?.uses === save.uses.replace("/save@", "/restore@") &&
        check.with?.path === save.with?.path &&
        check.with?.key === save.with?.key &&
        check.with?.["lookup-only"] === true &&
        check.with?.["fail-on-cache-miss"] === true &&
        check.if === save.if;
      return [`${save.name}: ${looksUp ? "looked up" : "not looked up"}`];
    });
    expect(saves).toEqual([
      "Save that decision: looked up",
      "Save the read's decision: looked up",
      "Save the snapshot: looked up",
    ]);
  });

  // A step missing, moved or run on another condition changes this list.
  it("saves each decision, and checks the save, before making its changes, then saves the end", () => {
    const key = "${{ steps.keys.outputs.key }}";
    const kinds = steps.flatMap((step) => {
      const when = step.if ? ` if ${step.if}` : "";
      const command = step.run?.match(/budget-guard\.ts (\w+)/)?.[1];
      if (command) return [`${command}${when}`];
      if (step.run?.includes("GUARD_STARTED")) return [`clock${when}`];
      if (step.uses?.startsWith("actions/cache/save@")) return [`save ${step.with?.key}${when}`];
      if (step.uses?.startsWith("actions/cache/restore@")) {
        const kind = step.with?.["lookup-only"] ? "check" : "restore";
        return [`${kind} ${step.with?.key}${when}`];
      }
      return [];
    });
    const prepared = " if steps.prepare.outputs.changes == 'true'";
    const planned = " if steps.plan.outputs.changes == 'true'";
    expect(kinds).toEqual([
      "clock",
      "keys",
      `restore ${key}`,
      "prepare",
      `save ${key}-1${prepared}`,
      `check ${key}-1${prepared}`,
      `apply${prepared}`,
      "plan",
      `save ${key}-2${planned}`,
      `check ${key}-2${planned}`,
      `apply${planned}`,
      `save ${key}`,
      `check ${key}`,
    ]);
  });
});
