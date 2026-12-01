import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  decide,
  read,
  rule,
  type Snapshot,
  type Spend,
  spend,
  timeouts,
} from "../src/tools/budget-guard";
import type { GitHubJob, GitHubRun } from "../src/tools/ci-usage";

const DEEP = { name: "deep", workflow: ".github/workflows/deep.yml", off: "the deep scope" };
const EVERY_WORD = {
  name: "every-word",
  workflow: ".github/workflows/every-word-pr.yml",
  off: "every word",
};
const CHECKS = [DEEP, EVERY_WORD];
const NOW = Date.parse("2026-12-20T12:00:00Z");
const HOUR = 3_600_000;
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
      { name: "deep", forecast: 16_176, on: true },
      { name: "every-word", forecast: 17_158.5, on: false },
    ]);
    expect(rule(money({ required: 610 }), CHECKS, 17_150).map((v) => v.on)).toEqual([true, true]);
  });

  it("turns a check off at the line, not only past it", () => {
    expect(rule(money({ inFlight: 32.5 }), CHECKS, 17_150)[1]).toMatchObject({
      forecast: 17_150,
      on: false,
    });
  });

  it("never keeps a check on after turning a higher one off in the same run", () => {
    // deep's 6 hours alone cross: 13,050 + 4,000 + 400 x 0.25 + 41 = 17,191. Without deep's
    // rate every-word would fit, 17,098.5, which model.mjs would keep on.
    const rates = new Map([
      ["deep", 400],
      ["every-word", 30],
    ]);
    expect(rule(money({ soFar: 13_050, required: 400, rates }), CHECKS, 17_150)).toEqual([
      { name: "deep", forecast: 17_191, on: false },
      { name: "every-word", forecast: 17_098.5, on: false },
    ]);
  });

  it("leaves a check that is already off out of the forecasts after it", () => {
    // every-word alone: 13,000 + 400 x 10 + 7.5 + 41. With deep on it would add 1,000.
    const found = rule(money({ soFar: 13_000, required: 400 }), [EVERY_WORD], 17_150);
    expect(found).toEqual([{ name: "every-word", forecast: 17_048.5, on: true }]);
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

function source(runs: GitHubRun[], jobs: Record<number, GitHubJob[]>) {
  const asked: number[] = [];
  return {
    asked,
    runs: async () => runs,
    jobs: async (id: number) => {
      asked.push(id);
      return jobs[id] ?? [];
    },
  };
}

const EMPTY = { since: 0, jobs: [], running: [] };
const TEN = () => 10;

describe("reading GitHub's job records", () => {
  it("prices each Blacksmith job that ended, once, and reserves those still running", async () => {
    const github = source(
      [run(1, ".github/workflows/ci.yml", 3), run(2, ".github/workflows/deep.yml", 2)],
      {
        1: [job(11, TWO, 3, 3.5), job(12, "ubuntu-24.04", 3, 30)],
        2: [job(21, EIGHT, 2, 2.1), job(22, EIGHT, 0.1, null)],
      },
    );
    const first = await read(EMPTY, NOW, 700, github, TEN);
    expect(first.jobs.map(({ id, pool }) => [id, pool])).toEqual([
      [11, 4],
      [21, 12],
    ]);
    expect(first.running).toEqual([{ id: 22, reserve: 40, seen: NOW }]);
    expect([first.done, first.due, first.since]).toEqual([2, 2, NOW - 5 * 60_000]);

    // The deep job ends and its run is updated: priced once, no longer reserved.
    const later = NOW + HOUR;
    const again = source(
      [{ ...run(2, ".github/workflows/deep.yml", 0), updated_at: new Date(later).toISOString() }],
      {
        2: [job(21, EIGHT, 2, 2.1), job(22, EIGHT, 0.1, 3)],
      },
    );
    const second = await read(first, later, 700, again, TEN);
    expect(second.jobs.map(({ id }) => id)).toEqual([11, 21, 22]);
    expect(second.running).toEqual([]);
  });

  it("reads at most `most` runs, the least recently updated first, and resumes there", async () => {
    const runs = [run(3, "a", 1), run(1, "a", 5), run(2, "a", 3)];
    const github = source(runs, {});
    const first = await read(EMPTY, NOW, 2, github, TEN);
    expect(github.asked).toEqual([1, 2]);
    expect([first.done, first.due, first.since]).toEqual([2, 3, NOW - HOUR]);
    const next = source(runs, {});
    await read(first, NOW, 2, next, TEN);
    expect(next.asked).toEqual([3]);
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
    const found = await read(prev, NOW, 700, source([], {}), TEN);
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
  version: 1,
  month: "2026-12",
  rebuilding: false,
  since: NOW - 6 * HOUR,
  jobs: [],
  running: [],
  off: [],
  pending: null,
  ...over,
});

const DONE = { since: NOW - 5 * 60_000, jobs: [], running: [], done: 4, due: 4 };
const states = (deep: boolean, everyWord: boolean) =>
  new Map([
    [DEEP.workflow, deep],
    [EVERY_WORD.workflow, everyWord],
  ]);
const guard = (over: Partial<Parameters<typeof decide>[0]>) =>
  decide({
    restored: snapshot(),
    reading: DONE,
    states: states(true, true),
    now: NOW,
    line: 17_150,
    checks: CHECKS,
    runUrl: RUN_URL,
    ...over,
  });

describe("deciding", () => {
  it("turns a check off until the 1st, keeps it pending, and files why", () => {
    const { snapshot: next } = guard({ line: 0 });
    expect(next.off.map((stop) => stop.check)).toEqual(["deep", "every-word"]);
    expect(next.pending?.changes.map(({ check, to }) => `${check} ${to}`)).toEqual([
      "deep off",
      "every-word off",
    ]);
    const [event] = next.pending!.events;
    expect(event!.title).toBe("Budget guard: deep and every-word off until Jan 1, 2027");
    expect(event!.text).toContain("- deep: the deep scope");
    expect(event!.text).toContain(`run ${RUN_URL}`);
  });

  it("changes nothing under the line", () => {
    expect(guard({}).snapshot.pending).toBeNull();
  });

  it("leaves a check stopped by hand alone", () => {
    const { snapshot: next, lines } = guard({ states: states(true, false), line: 0 });
    expect(next.pending?.changes.map(({ check }) => check)).toEqual(["deep"]);
    expect(lines).toContain("every-word: off by hand; left alone.");
  });

  it("leaves on a check it turned off that someone turned back on", () => {
    const restored = snapshot({
      off: [{ check: "deep", workflow: DEEP.workflow, at: NOW - 24 * HOUR }],
    });
    const { snapshot: next } = guard({ restored, states: states(true, false), line: 0 });
    expect(next.pending).toBeNull();
    expect(next.off).toEqual(restored.off);
  });

  it("turns its own stops back on at the month's start, and not a manual stop", () => {
    const restored = snapshot({
      month: "2026-11",
      off: [{ check: "every-word", workflow: EVERY_WORD.workflow, at: NOW - 30 * 24 * HOUR }],
    });
    const now = Date.parse("2026-12-01T00:17:00Z");
    const { snapshot: next } = guard({ restored, states: states(false, false), now });
    expect(next.month).toBe("2026-12");
    expect(next.off).toEqual([]);
    expect(next.pending?.changes).toEqual([
      {
        check: "every-word",
        workflow: EVERY_WORD.workflow,
        to: "on",
        offSince: NOW - 30 * 24 * HOUR,
      },
    ]);
    expect(next.pending?.events).toEqual([]);
  });

  it("makes a pending change an earlier run saved first, and still files its event", () => {
    const filed = { title: "Budget guard: every-word off until Jan 1, 2027", text: "t" };
    const restored = snapshot({
      off: [{ check: "every-word", workflow: EVERY_WORD.workflow, at: NOW - HOUR }],
      pending: {
        changes: [{ check: "every-word", workflow: EVERY_WORD.workflow, to: "off" }],
        events: [filed],
      },
    });
    // The run was cancelled before it turned every-word off.
    const { snapshot: next } = guard({ restored, states: states(true, true) });
    expect(next.pending).toEqual(restored.pending);
    expect(next.off).toEqual(restored.off);
  });

  it("with no snapshot, keeps every check off while the read takes more than one run", () => {
    const reading = { ...DONE, done: 700, due: 1_300 };
    const { snapshot: next } = guard({ restored: null, reading, states: states(true, false) });
    expect(next.rebuilding).toBe(true);
    expect(next.off.map((stop) => stop.check)).toEqual(["deep", "every-word"]);
    expect(next.pending?.changes.map(({ check, to }) => `${check} ${to}`)).toEqual(["deep off"]);
    expect(next.pending?.events[0]?.title).toBe(
      "Budget guard: deep off while it reads December 2026 again",
    );
  });

  it("once the month is read again, applies the rule to every check, manual stops too", () => {
    const restored = snapshot({
      rebuilding: true,
      off: CHECKS.map((check) => ({
        check: check.name,
        workflow: check.workflow,
        at: NOW - 6 * HOUR,
      })),
    });
    const { snapshot: next } = guard({ restored, states: states(false, false) });
    expect(next.rebuilding).toBe(false);
    expect(next.off).toEqual([]);
    expect(next.pending?.changes.map(({ check, to }) => `${check} ${to}`)).toEqual([
      "deep on",
      "every-word on",
    ]);
    const [event] = next.pending!.events;
    expect(event!.title).toBe("Budget guard: read December 2026 again after a lost snapshot");
    expect(event!.text).toContain(
      "Turned back on: deep and every-word. Off until Jan 1, 2027: none.",
    );
  });

  it("changes nothing on a read that isn't finished", () => {
    const { snapshot: next } = guard({ reading: { ...DONE, done: 700, due: 900 }, line: 0 });
    expect(next.pending).toBeNull();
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
  const workflow = parse(readFileSync(".github/workflows/budget-guard.yml", "utf8")) as {
    permissions: object;
    concurrency: { "cancel-in-progress": boolean };
    jobs: Record<string, { permissions?: object; steps?: { name: string }[] }>;
  };

  it("turns workflows off and on with actions: write and reads source, nothing more", () => {
    expect(workflow.permissions).toEqual({});
    expect(workflow.jobs.guard!.permissions).toEqual({ actions: "write", contents: "read" });
    expect(workflow.concurrency["cancel-in-progress"]).toBe(false);
  });

  it("saves the pending change before it turns anything off or on", () => {
    const steps = workflow.jobs.guard!.steps!.map((step) => step.name);
    expect(steps.indexOf("Save the pending change")).toBeLessThan(
      steps.indexOf("Turn checks off or on"),
    );
    expect(steps.indexOf("Turn checks off or on")).toBeLessThan(steps.indexOf("Save the snapshot"));
  });
});
