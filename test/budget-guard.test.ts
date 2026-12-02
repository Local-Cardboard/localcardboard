import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import {
  applyChanges,
  dispatchMissing,
  type GitHub,
  gitHub,
  type Head,
  LINE,
  newestSnapshot,
  plan,
  prepare,
  type Read,
  read,
  readAndPlan,
  READ_SECONDS,
  readAndPrepare,
  readStarts,
  RESERVE,
  rule,
  type Snapshot,
  type Spend,
  spend,
  stale,
  timeouts,
  tried,
  worstSeconds,
} from "../src/tools/budget-guard";
import { fileEvent } from "../.github/ci-failure-alert";
import { CALL_SECONDS, type GitHubJob, type GitHubRun } from "../src/tools/ci-usage";

const ROOT = resolve(import.meta.dirname, "..");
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
const RUN_ID = 9;
const RUN_URL = `https://github.com/o/r/actions/runs/${RUN_ID}`;

const money = (over: Partial<Spend> = {}): Spend => ({
  soFar: 10_000,
  inFlight: 41,
  daysLeft: 10,
  required: 611,
  rates: new Map([
    ["deep", 100],
    ["every-word", 30],
  ]),
  unlisted: 0,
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

  // model.mjs judges every-word without the rate of a deep it has just turned off. Turning
  // every-word off with deep would cost it the rest of the month for nothing.
  it("judges a lower check on its own forecast, without the rate of a higher one it turns off", () => {
    // 10 days left. deep: 13,050 + 400 x 10 + 400 x 0.25 + 41 = 17,191, past 17,150.
    // every-word without deep's rate: 13,050 + 4,000 + 30 x 0.25 + 41 = 17,098.5, under it.
    const rates = new Map([
      ["deep", 400],
      ["every-word", 30],
    ]);
    expect(rule(money({ soFar: 13_050, required: 400, rates }), CHECKS, 17_150)).toEqual([
      { name: "deep", forecast: 17_191, on: false },
      { name: "every-word", forecast: 17_098.5, on: true },
    ]);
  });

  it("keeps on a check someone turned back on, and counts its rate below it", () => {
    // deep kept: 16,176 past a line of 16,000. every-word carries deep's 100 a day: 17,158.5.
    const kept = [{ ...DEEP, kept: true }, EVERY_WORD];
    expect(rule(money(), kept, 16_000)).toEqual([
      { name: "deep", forecast: 16_176, on: true },
      { name: "every-word", forecast: 17_158.5, on: false },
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
const EIGHT_ARM = "blacksmith-8vcpu-ubuntu-2404-arm";

// GitHub's answers, every run listed on the last day asked, failing a call to a run in
// `refuse` with what it names, and each day in `unlisted` with why.
function source(
  runs: GitHubRun[],
  jobs: Record<number, GitHubJob[]>,
  refuse: Record<number, string> = {},
  unlisted: Record<string, string> = {},
) {
  const asked: number[] = [];
  return {
    asked,
    runs: async (days: string[]) =>
      days.map((day) => ({
        day,
        found: day === days.at(-1) ? runs : [],
        failed: unlisted[day] ? [unlisted[day]] : [],
      })),
    jobs: async (id: number) => {
      asked.push(id);
      return refuse[id]
        ? { found: [], failed: [refuse[id]], gone: false }
        : { found: jobs[id] ?? [], failed: [], gone: false };
    },
  };
}

const EMPTY = { seen: [], owed: [], listed: [], jobs: [], running: [] };
const BAD_GATEWAY = "gh: Server Error (HTTP 502)";
const ids = (found: { jobs: { id: number }[] }) => found.jobs.map(({ id }) => id).toSorted();
const owedWarning = (owed: GitHubRun) =>
  `Run ${owed.id} (${owed.html_url}) is owed: its jobs couldn't all be read (${BAD_GATEWAY}). Until a read gets them, its minutes are missing and the month is a lower bound.`;
const TEN = () => 10;
const NEVER = () => null;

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
    expect(first).toMatchObject({ complete: true, done: 2, due: 2 });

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

  it("stops when told to, the least recently updated first, and the next read asks only for the rest", async () => {
    const runs = [run(3, "a", 1), run(1, "a", 5), run(2, "a", 3)];
    const github = source(runs, { 3: [job(31, TWO, 1, 1)] });
    const first = await read(EMPTY, NOW, github, TEN, () =>
      github.asked.length >= 2 ? "its time ran out" : null,
    );
    expect(github.asked).toEqual([1, 2]);
    expect(first).toMatchObject({ complete: false, done: 2, due: 3 });
    expect(first.stopped).toBe("its time ran out");

    const next = source(runs, { 3: [job(31, TWO, 1, 1)] });
    const second = await read(first, NOW, next, TEN, NEVER);
    expect(next.asked).toEqual([3]);
    expect(second).toMatchObject({ complete: true, jobs: [{ id: 31 }] });
  });

  it("owes a run whose jobs fail, keeps what it read, and asks for that run again on the next read", async () => {
    const runs = [run(1, "a", 5), run(2, "a", 3), run(3, "a", 1)];
    const jobs = { 1: [job(11, TWO, 5, 1)], 2: [job(21, TWO, 3, 1)], 3: [job(31, TWO, 1, 1)] };
    const first = await read(EMPTY, NOW, source(runs, jobs, { 2: BAD_GATEWAY }), TEN, NEVER);
    expect(first).toMatchObject({
      complete: false,
      owed: [{ id: 2, url: runs[1]!.html_url, failed: BAD_GATEWAY }],
      stopped: `a read failed: ${BAD_GATEWAY}`,
    });
    expect(ids(first)).toEqual([11, 31]);

    const next = source(runs, jobs);
    const second = await read(first, NOW, next, TEN, NEVER);
    expect(next.asked).toEqual([2]);
    expect(second).toMatchObject({ complete: true, owed: [] });
    expect(ids(second)).toEqual([11, 21, 31]);
  });

  it("stops asking about new runs at a failure, and the next read asks for the runs it didn't and the one it owes", async () => {
    // 16 calls at once: run 1's failure stops the read before runs 17 to 20.
    const runs = Array.from({ length: 20 }, (_, index) => run(index + 1, "a", 20 - index));
    const github = source(runs, {}, { 1: BAD_GATEWAY });
    const first = await read(EMPTY, NOW, github, TEN, NEVER);
    expect(github.asked).toHaveLength(16);
    expect(first).toMatchObject({ complete: false, done: 15, due: 20, owed: [{ id: 1 }] });

    const next = source(runs, {});
    const second = await read(first, NOW, next, TEN, NEVER);
    expect(next.asked).toEqual([1, 17, 18, 19, 20]);
    expect(second).toMatchObject({ complete: true, owed: [] });
  });

  // #837's fourth review, finding 1: two deep runs whose jobs answered 502 read after read
  // were read past, and the month without them kept deep on.
  it("counts runs whose jobs failed read after read once they answer, and turns deep off on them", async () => {
    // 17,130 pool minutes earlier this month, before the week, then two deep runs of 16 each.
    const earlier = Date.parse("2026-12-02T00:00:00Z");
    const prev = { ...EMPTY, jobs: [{ id: 1, workflow: "ci", started: earlier, pool: 17_130 }] };
    const runs = [run(2, DEEP.workflow, 3), run(3, DEEP.workflow, 2)];
    const jobs = { 2: [job(21, EIGHT, 3, 3.5)], 3: [job(31, EIGHT, 2, 3.5)] };
    const refuse = { 2: BAD_GATEWAY, 3: BAD_GATEWAY };
    // Three reads in a row get a 502 for both.
    let reading = await read(prev, NOW, source(runs, jobs, refuse), TEN, NEVER);
    reading = await read(reading, NOW, source(runs, jobs, refuse), TEN, NEVER);
    reading = await read(reading, NOW, source(runs, jobs, refuse), TEN, NEVER);
    const meanwhile = planned({ reading, checks: [DEEP] });
    expect(meanwhile.lines).toContain("deep: forecast 17,130, stays on.");

    // 17,162 so far, and deep's 32 over 7 days for 6 hours.
    const answered = await read(reading, NOW, source(runs, jobs), TEN, NEVER);
    const decided = planned({ reading: answered, checks: [DEEP] });
    expect(decided.lines).toContain("deep: forecast 17,163, turned off.");
    expect(turns(decided)).toEqual(["deep off"]);

    expect(meanwhile.warnings).toEqual([owedWarning(runs[0]!), owedWarning(runs[1]!)]);
    expect(meanwhile.lines).toContain(owedWarning(runs[0]!));
    expect(decided.warnings).toEqual([]);
  });

  it("asks again on every read for a run that never answers, without stopping for it, until it falls outside the month", async () => {
    const runs = [run(1, "a", 5), run(2, "a", 3), run(3, "a", 1)];
    const jobs = { 1: [job(11, TWO, 5, 1)], 3: [job(31, TWO, 1, 1)] };
    const refuse = { 2: BAD_GATEWAY };
    const first = await read(EMPTY, NOW, source(runs, jobs, refuse), TEN, NEVER);

    // An hour later, run 4 is new.
    const later = [...runs, run(4, "a", -0.5)];
    const next = source(later, { ...jobs, 4: [job(41, TWO, -0.5, 1)] }, refuse);
    const second = await read(first, NOW + HOUR, next, TEN, NEVER);
    expect(next.asked).toEqual([2, 4]);
    expect(second).toMatchObject({
      complete: false,
      stopped: null,
      owed: [{ id: 2, failed: BAD_GATEWAY }],
    });
    expect(ids(second)).toEqual([11, 31, 41]);

    // Jan 8: the month and the 7 days before begin on Jan 1, after GitHub last updated it.
    const gone = source([], {}, refuse);
    const january = await read(second, Date.parse("2027-01-08T00:00:00Z"), gone, TEN, NEVER);
    expect(gone.asked).toEqual([]);
    expect(january).toMatchObject({ complete: true, owed: [] });
  });

  it("counts a run whose jobs failed once and then answered", async () => {
    const runs = [run(1, "a", 5), run(2, "a", 3)];
    const jobs = { 1: [job(11, TWO, 5, 1)], 2: [job(21, TWO, 3, 1)] };
    const first = await read(EMPTY, NOW, source(runs, jobs, { 2: BAD_GATEWAY }), TEN, NEVER);
    expect(first.owed).toMatchObject([{ id: 2 }]);

    const second = await read(first, NOW, source(runs, jobs), TEN, NEVER);
    expect(second).toMatchObject({ complete: true, owed: [] });
    expect(ids(second)).toEqual([11, 21]);
  });

  // #837's sixth review, finding 1: while a day failed to list, every read asked again for the
  // jobs of every run since that day's, oldest first, until its time ran out.
  it("asks about a run again, while a day fails to list, only once GitHub updates it or while a job in it hasn't ended", async () => {
    const why = "GitHub didn't answer actions/runs?created=2026-11-03…";
    const day = { "2026-11-03": why };
    // Run 1 ended; run 2 has a job still running.
    const runs = [run(1, "a", 5), run(2, "a", 3)];
    const jobs = { 1: [job(11, TWO, 5, 1)], 2: [job(21, TWO, 3, 1), job(22, TWO, 2, null)] };
    const reads = [source(runs, jobs, {}, day)];
    let reading = await read(EMPTY, NOW, reads[0]!, TEN, NEVER);
    // 6 hours on, nothing changed: only run 2 is asked about again.
    reads.push(source(runs, jobs, {}, day));
    reading = await read(reading, NOW + 6 * HOUR, reads[1]!, TEN, NEVER);
    // Run 2's job ends, and GitHub updates the run.
    const ended = { ...run(2, "a", 3), updated_at: new Date(NOW + 7 * HOUR).toISOString() };
    const done = { ...jobs, 2: [job(21, TWO, 3, 1), job(22, TWO, 2, 3)] };
    reads.push(source([runs[0]!, ended], done, {}, day));
    reading = await read(reading, NOW + 12 * HOUR, reads[2]!, TEN, NEVER);
    reads.push(source([runs[0]!, ended], done, {}, day));
    reading = await read(reading, NOW + 18 * HOUR, reads[3]!, TEN, NEVER);

    expect(reads.map((found) => found.asked)).toEqual([[1, 2], [2], [2], []]);
    expect(ids(reading)).toEqual([11, 21, 22]);
    expect(reading).toMatchObject({
      complete: false,
      unlisted: [`Nov 3, 2026 (${why})`],
      stopped: null,
    });
  });

  it("reads a re-run again once GitHub updates the run, and prices each of its jobs once", async () => {
    const first = source([run(1, "a", 5)], { 1: [job(11, EIGHT, 5, 3.5)] });
    const reading = await read(EMPTY, NOW, first, TEN, NEVER);
    expect(spend(reading, NOW, []).soFar).toBe(16);

    // Re-run half an hour on: a second attempt's job, and GitHub updates the run.
    const rerun = { ...run(1, "a", 5), updated_at: new Date(NOW + HOUR).toISOString() };
    const attempts = {
      1: [job(11, EIGHT, 5, 3.5), { ...job(12, EIGHT, -0.5, 3.5), run_attempt: 2 }],
    };
    const second = source([rerun], attempts);
    const after = await read(reading, NOW + 2 * HOUR, second, TEN, NEVER);
    const third = source([rerun], attempts);
    const last = await read(after, NOW + 3 * HOUR, third, TEN, NEVER);

    expect([first.asked, second.asked, third.asked]).toEqual([[1], [1], []]);
    expect(ids(last)).toEqual([11, 12]);
    expect(spend(last, NOW + 3 * HOUR, []).soFar).toBe(32);
  });

  it("keeps the last reading when the list of runs fails", async () => {
    const prev = {
      ...EMPTY,
      seen: [{ id: 1, updated: NOW - HOUR, ended: true }],
      listed: [{ day: "2026-12-20", at: NOW - HOUR }],
      jobs: [{ id: 11, workflow: "a", started: NOW - HOUR, pool: 4 }],
    };
    const refused = {
      runs: async (days: string[]) =>
        days.map((day) => ({ day, found: [], failed: [BAD_GATEWAY] })),
      jobs: async () => ({ found: [], failed: [], gone: false }),
    };
    const found = await read(prev, NOW, refused, TEN, NEVER);
    expect(found).toMatchObject({ ...prev, complete: false, done: 0 });
    // Oct 29 to Dec 20, the day listed an hour ago last.
    expect(found.unlisted).toHaveLength(53);
    expect([found.unlisted[0], found.unlisted.at(-1)]).toEqual([
      `Oct 29, 2026 (${BAD_GATEWAY})`,
      `Dec 20, 2026 (${BAD_GATEWAY})`,
    ]);
  });

  // #837's seventh review, finding 3: GitHub reruns a run up to 30 days after creating it, and
  // the nightly's flex job starts up to a day after that. A Dec 12 rebuild listed from Nov 1.
  it("prices, on a rebuild, an Oct 31 nightly re-run whose flex job started Dec 1", async () => {
    const nightly = {
      ...run(44, ".github/workflows/nightly.yml", 0),
      created_at: "2026-10-31T11:23:00Z",
      updated_at: "2026-12-01T05:25:00Z",
    };
    const flex = {
      ...job(55, EIGHT, 0, 3),
      run_attempt: 2,
      started_at: "2026-12-01T05:22:00Z",
      completed_at: "2026-12-01T05:25:00Z",
    };
    const { github } = world({ active: {}, runs: [nightly], jobs: { 44: [flex] } });
    const rebuilt = await read(EMPTY, Date.parse("2026-12-12T00:17:00Z"), github, TEN, NEVER);
    expect(rebuilt).toMatchObject({ complete: true, jobs: [{ id: 55, pool: 12 }] });
  });

  // #837's eighth review, finding 3: an Oct 30 nightly re-run, asked for just under 30 days
  // on, waited behind the Nov 29 nightly's flex job until Nov 30 07:29, then for its own flex
  // job until Dec 1 03:29. A Dec 12 rebuild listed from Oct 31.
  it("prices, on a rebuild, an Oct 30 nightly re-run that waited behind another nightly and started its flex job Dec 1", async () => {
    const nightly = {
      ...run(44, ".github/workflows/nightly.yml", 0),
      created_at: "2026-10-30T11:23:00Z",
      updated_at: "2026-12-01T03:32:00Z",
    };
    const flex = {
      ...job(55, EIGHT, 0, 3),
      run_attempt: 2,
      started_at: "2026-12-01T03:29:00Z",
      completed_at: "2026-12-01T03:32:00Z",
    };
    const { github } = world({ active: {}, runs: [nightly], jobs: { 44: [flex] } });
    const rebuilt = await read(EMPTY, Date.parse("2026-12-12T00:17:00Z"), github, TEN, NEVER);
    expect(rebuilt).toMatchObject({ complete: true, jobs: [{ id: 55, pool: 12 }] });
  });

  // The window counts one flex wait for the nightly ahead of a re-run and one for the
  // re-run's own flex job. A flex job that waited on another flex job could start a day later.
  it("finds no flex job that waits on another flex job, as the window assumes", () => {
    const dir = ".github/workflows";
    type FlexJob = { "runs-on"?: unknown; needs?: string | string[]; uses?: string };
    const files = new Map(
      readdirSync(dir)
        .filter((file) => /\.ya?ml$/.test(file))
        .map((file) => [
          file,
          (parse(readFileSync(join(dir, file), "utf8")) as { jobs: Record<string, FlexJob> }).jobs,
        ]),
    );
    // A job on flex, or one that calls a workflow here with a job on flex.
    const onFlex = (file: string, id: string): boolean => {
      const found = files.get(file)?.[id];
      if (String(found?.["runs-on"]).includes("scheduling=flex")) return true;
      const called = found?.uses?.match(/^\.\/\.github\/workflows\/([^/]+)$/)?.[1];
      return (
        called !== undefined &&
        called !== file &&
        Object.keys(files.get(called) ?? {}).some((inner) => onFlex(called, inner))
      );
    };
    // Every job that `id` waits on through `needs`.
    const waitsOn = (file: string, id: string): string[] => {
      const needs = [files.get(file)?.[id]?.needs ?? []].flat();
      return [...needs, ...needs.flatMap((need) => waitsOn(file, need))];
    };
    const flex: string[] = [];
    const chained: string[] = [];
    for (const [file, jobs] of files) {
      for (const id of Object.keys(jobs).filter((found) => onFlex(file, found))) {
        flex.push(`${file}: ${id}`);
        for (const need of waitsOn(file, id).filter((found) => onFlex(file, found))) {
          chained.push(`${file}: ${id} needs ${need}`);
        }
      }
    }
    expect(flex).toEqual(expect.arrayContaining(["nightly.yml: deep", "nightly.yml: pglite"]));
    expect(chained).toEqual([]);
  });

  // #837's seventh review, finding 4: GitHub lists at most 1,000 runs for one query, so a day
  // of 1,100 runs left 100 out and still counted as listed.
  it("lists a day of 1,100 runs in full, in halves GitHub lists whole", async () => {
    const day = Date.parse("2026-12-19T00:00:00Z");
    const runs = Array.from({ length: 1_100 }, (_, index) => {
      const at = day + Math.floor((index * DAY) / 1_100);
      return {
        ...run(index + 1, ".github/workflows/ci.yml", 0),
        created_at: new Date(at).toISOString(),
        updated_at: new Date(at + 60_000).toISOString(),
      };
    });
    // One minute on 2 vCPU each: a pool minute.
    const jobs = Object.fromEntries(
      runs.map((one) => [
        one.id,
        [
          {
            ...job(one.id * 10, TWO, 0, 1),
            started_at: one.created_at,
            completed_at: one.updated_at,
          },
        ],
      ]),
    );
    const { github } = world({ active: {}, runs, jobs });
    const found = await read(EMPTY, NOW, github, TEN, NEVER);
    expect(found).toMatchObject({ complete: true, unlisted: [], due: 1_100, done: 1_100 });
    expect(spend(found, NOW, []).soFar).toBe(1_100);
  });

  // #837's eighth review, finding 4: page 1 listed 100 of a day's 101 runs, newest first. The
  // newest was deleted before page 2, so the oldest moved onto page 1, already read, and page
  // 2 came back empty: the oldest, still there, was listed on neither.
  it("lists a day of 101 runs in halves, one page each, and lists every run left when one is deleted meanwhile", async () => {
    const day = Date.parse("2026-12-19T00:00:00Z");
    // Newest first, as GitHub lists them: one every 10 minutes from 00:00, run 1 the oldest.
    const runs = Array.from({ length: 101 }, (_, index) => ({
      ...run(101 - index, ".github/workflows/ci.yml", 0),
      created_at: new Date(day + (100 - index) * 600_000).toISOString(),
    }));
    let listings = 0;
    const { github, calls } = world({
      active: {},
      runs,
      during: (path) => {
        // The newest is deleted once the first listing has answered.
        if (path.startsWith("actions/runs?created=") && ++listings === 2) runs.shift();
      },
    });
    const [listed] = await github.runs(["2026-12-19"]);
    expect(calls).toEqual([
      "actions/runs?created=2026-12-19T00:00:00Z..2026-12-19T23:59:59Z&per_page=100&page=1",
      "actions/runs?created=2026-12-19T00:00:00Z..2026-12-19T11:59:59Z&per_page=100&page=1",
      "actions/runs?created=2026-12-19T12:00:00Z..2026-12-19T23:59:59Z&per_page=100&page=1",
    ]);
    const byId = (a: number, b: number) => a - b;
    expect(listed!.failed).toEqual([]);
    expect(listed!.found.map(({ id }) => id).toSorted(byId)).toEqual(
      Array.from({ length: 100 }, (_, index) => index + 1),
    );
  });

  // #837's eighth review, compound finding: a split dropped what the range's own page had
  // listed when one of its halves then failed.
  it("keeps what a day's page listed when one of its halves fails twice", async () => {
    const day = Date.parse("2026-12-19T00:00:00Z");
    // Newest first, one every 8 minutes from 00:00: 90 before noon and 60 after.
    const runs = Array.from({ length: 150 }, (_, index) => ({
      ...run(150 - index, ".github/workflows/ci.yml", 0),
      created_at: new Date(day + (149 - index) * 480_000).toISOString(),
    }));
    const morning =
      "actions/runs?created=2026-12-19T00:00:00Z..2026-12-19T11:59:59Z&per_page=100&page=1";
    const { github } = world({
      active: {},
      runs,
      refuse: (path) => (path === morning ? BAD_GATEWAY_REFUSAL : undefined),
    });
    const [listed] = await github.runs(["2026-12-19"]);
    expect(listed!.failed).toEqual([BAD_GATEWAY]);
    // The afternoon's 60 and the 40 latest of the morning, on the day's own page.
    expect(listed!.found.map(({ id }) => id).toSorted((a, b) => a - b)).toEqual(
      Array.from({ length: 100 }, (_, index) => index + 51),
    );
  });

  it("counts a second of more than 100 runs as not listed, and the forecast covers that day", async () => {
    const at = "2026-12-20T09:00:00.000Z";
    const runs = Array.from({ length: 101 }, (_, index) => ({
      ...run(index + 1, ".github/workflows/ci.yml", 0),
      created_at: at,
      updated_at: at,
    }));
    const { github } = world({ active: {}, runs });
    const found = await read(EMPTY, NOW, github, TEN, NEVER);
    expect(found).toMatchObject({
      complete: false,
      unlisted: [
        "Dec 20, 2026 (GitHub counts 101 runs created at 2026-12-20T09:00:00Z, more than the 100 a page lists)",
      ],
      // Dec 20, never listed before: from its start to NOW.
      unseen: 0.5,
    });
  });

  it("forgets jobs from before the month and the 7 days before now", async () => {
    const prev = {
      ...EMPTY,
      jobs: [
        // Dec 20: the month reaches back further than 7 days.
        { id: 1, workflow: "a", started: Date.parse("2026-11-30T23:59:00Z"), pool: 4 },
        { id: 2, workflow: "a", started: Date.parse("2026-12-01T00:00:00Z"), pool: 4 },
      ],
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
    const found = spend({ jobs, running, unseen: 0 }, now, CHECKS);
    expect(found).toMatchObject({
      soFar: 84,
      inFlight: 20,
      daysLeft: 29,
      required: 11,
      unlisted: 0,
    });
    expect(found.rates.get("deep")).toBe(2);
  });
});

const snapshot = (over: Partial<Snapshot> = {}): Snapshot => ({
  version: 5,
  month: "2026-12",
  rebuilding: null,
  seen: [],
  owed: [],
  listed: [],
  jobs: [],
  running: [],
  off: [],
  overridden: [],
  events: [],
  sent: null,
  changes: [],
  ...over,
});

const DONE: Read = {
  seen: [],
  owed: [],
  listed: [],
  jobs: [],
  running: [],
  unlisted: [],
  unseen: 0,
  complete: true,
  done: 4,
  due: 4,
  gone: [],
  stopped: null,
};
const PARTIAL: Read = { ...DONE, complete: false, done: 2, stopped: "its time ran out" };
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
    runId: RUN_ID,
    runAttempt: 1,
    ...over,
  });
const prepared = (over: Partial<Parameters<typeof prepare>[0]>) =>
  prepare({
    restored: snapshot(),
    states: states(true, true),
    sentJobs: { found: [], failed: [] },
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
    expect(decided.snapshot.off.map((stop) => stop.check)).toEqual(["deep", "every-word"]);
    expect(decided.snapshot.changes).toContainEqual({
      check: "deep",
      workflow: DEEP.workflow,
      to: "off",
      saved: SAVED,
      event: "Budget guard: deep off until Jan 1, 2027",
    });
    const deep = decided.snapshot.events.find((event) => event.title.includes("deep"))!;
    expect(deep.title).toBe("Budget guard: deep off until Jan 1, 2027");
    expect(deep.text).toContain("- deep: the deep scope");
    expect(deep.text).toContain(`run ${RUN_URL}`);
  });

  // A run stopped between the two calls leaves deep, the higher priority, on.
  it("turns several checks off the lowest priority first", () => {
    expect(turns(planned({ line: 0 }))).toEqual(["every-word off", "deep off"]);
  });

  it("files one issue per check it turns off, each on its own forecast", () => {
    // 11 days left. deep: 12,800 + 400 x 11 + 400 x 0.25 = 17,300. every-word, without deep's
    // rate: 17,200. Both past 17,150.
    const reading = { ...DONE, jobs: jobsFor({ soFar: 12_800, required: 400, deep: 400 }) };
    const decided = planned({ reading, now: DEC_21 });
    expect(titles(decided)).toEqual([
      "Budget guard: deep off until Jan 1, 2027",
      "Budget guard: every-word off until Jan 1, 2027",
    ]);
    const [deep, everyWord] = decided.snapshot.events;
    expect(deep!.text).toContain("forecast with deep on reached 17,300 pool minutes, at or past");
    expect(everyWord!.text).toContain("forecast with every-word on reached 17,200 pool minutes");
  });

  it("keeps every-word on when deep goes off and every-word's own forecast fits", () => {
    // deep: 12,700 + 4,400 + 100 = 17,200. every-word without deep's rate: 17,100.
    const reading = { ...DONE, jobs: jobsFor({ soFar: 12_700, required: 400, deep: 400 }) };
    const decided = planned({ reading, now: DEC_21 });
    expect(turns(decided)).toEqual(["deep off"]);
    expect(titles(decided)).toEqual(["Budget guard: deep off until Jan 1, 2027"]);
    expect(decided.lines).toContain("every-word: forecast 17,100, stays on.");
  });

  it("changes nothing under the line", () => {
    expect(planned({}).snapshot.changes).toEqual([]);
  });

  // GitHub's job records read so far are a lower bound on the month.
  it("turns a check off on a read that stopped short", () => {
    const decided = planned({ reading: PARTIAL, line: 0 });
    expect(turns(decided)).toEqual(["every-word off", "deep off"]);
    expect(decided.lines).toContain(
      "Stopped short: its time ran out. The next run asks for the runs still due. What's read so far is a lower bound on the month, so a stop decided on it stands.",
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

// GitHub with `calls` calls left this hour, shared with other workflows that take
// `othersTake` after each of this run's calls, which it learns of only from its next answer.
// With none left GitHub refuses every call, as its rate limit does: a best-effort read comes
// back failed, the rest throw. A workflow is on until turned off. `attempts` lists every
// switch tried, made or refused.
const EXHAUSTED = "gh: API rate limit exceeded for installation ID 1. (HTTP 403)";
function limitedGitHub(calls: number, runs: GitHubRun[], othersTake = 0) {
  let left = calls;
  let answered: number | null = null;
  const turned: string[] = [];
  const attempts: string[] = [];
  const take = () => {
    if (left <= 0) throw new Error(EXHAUSTED);
    left--;
    answered = left;
    left -= Math.min(left, othersTake);
  };
  const github: GitHub = {
    left: () => answered,
    states: async (workflows) => {
      const found = new Map<string, boolean>();
      for (const workflow of new Set(workflows)) {
        take();
        found.set(workflow, !turned.includes(workflow));
      }
      return found;
    },
    // The whole listing in one call.
    runs: async (days) => {
      try {
        take();
        return days.map((day) => ({ day, found: day === days.at(-1) ? runs : [], failed: [] }));
      } catch (error) {
        return days.map((day) => ({ day, found: [], failed: [(error as Error).message] }));
      }
    },
    jobs: async () => {
      try {
        take();
        return { found: [], failed: [], gone: false };
      } catch (error) {
        return { found: [], failed: [(error as Error).message], gone: false };
      }
    },
    turn: async (workflow, to) => {
      attempts.push(`${workflow} ${to}`);
      take();
      turned.push(workflow);
    },
    ranSince: () =>
      tried(async () => {
        take();
        return false;
      }),
    dispatch: async () => {
      take();
    },
  };
  return { github, turned, attempts };
}

describe("a read GitHub's rate limit cuts short", () => {
  // 17,160 pool minutes known from earlier reads, past 17,150, and one check, on.
  const restored = snapshot({
    jobs: [{ id: 1, workflow: ".github/workflows/ci.yml", started: NOW - DAY, pool: 17_160 }],
  });
  const runs = [run(1, "a", 3), run(2, "a", 2), run(3, "a", 1)];
  const decide = (github: GitHub, reserve: number) =>
    readAndPlan({
      restored,
      now: NOW,
      saved: SAVED,
      line: 17_150,
      checks: [DEEP],
      runUrl: RUN_URL,
      runId: RUN_ID,
      runAttempt: 1,
      github,
      timeoutOf: TEN,
      until: Infinity,
      reserve,
    });

  it("still decides when other workflows' calls run the hour out mid-read: the states come first", async () => {
    // Reading deep's state leaves 299, which other workflows then take; listing the runs is
    // refused.
    const { github } = limitedGitHub(300, runs, 300);
    const decided = await decide(github, 200);
    expect(turns(decided)).toEqual(["deep off"]);
    expect(decided.warnings).toEqual([
      expect.stringMatching(
        `^53 days' runs couldn't all be listed: Oct 29, 2026 \\(${EXHAUSTED.replace(/[().]/g, "\\$&")}\\);.* The next read lists them again\\.`,
      ),
    ]);
  });

  it("stops with calls left for the rest of the run, and makes its changes with them", async () => {
    // 5 calls: deep's state, the listing and run 1's jobs; the 2 left are kept, for reading
    // deep's state again and turning it off.
    const { github, turned } = limitedGitHub(5, runs);
    const decided = await decide(github, 2);
    expect(decided.lines).toContain(
      "Read the jobs of 1 of 3 runs due: those new, updated or still running since they were read, and those owed.",
    );
    expect(decided.lines).toContainEqual(
      expect.stringContaining(
        "Stopped short: GITHUB_TOKEN has 2 calls left this hour, within the 2 the run keeps",
      ),
    );
    expect(decided.snapshot.seen.map(({ id }) => id)).toEqual([1]);
    expect(turns(decided)).toEqual(["deep off"]);
    const applied = await applyChanges(decided.snapshot, github, [DEEP], SAVED);
    expect(turned).toEqual([DEEP.workflow]);
    expect(applied.snapshot.changes).toEqual([]);
  });

  // Finding 1(a) of #837's third review: accepted, as the stop is saved before the switch.
  it("goes red when the hour runs out at the switch, and the next run makes the stop it saved first", async () => {
    // 5 calls and a reserve of 1: deep's state, the listing and 2 runs' jobs leave 1, which
    // reading deep's state again takes. The switch is refused.
    const { github, attempts, turned } = limitedGitHub(5, runs);
    const saved = (await decide(github, 1)).snapshot;
    expect(saved.changes).toMatchObject([{ check: "deep", to: "off" }]);
    await expect(applyChanges(saved, github, [DEEP], SAVED)).rejects.toThrow(EXHAUSTED);
    expect(attempts).toEqual([`${DEEP.workflow} off`]);
    expect(turned).toEqual([]);

    // 6 hours later, in a new hour, the next run restores that save and makes the stop.
    const later = limitedGitHub(100, runs);
    const next = await readAndPrepare({
      restored: saved,
      now: NOW + 6 * HOUR,
      saved: SAVED + 6 * HOUR,
      checks: [DEEP],
      runUrl: RUN_URL,
      github: later.github,
    });
    expect(next.lines).toContain("Finishing a change an earlier run saved: deep off.");
    const made = await applyChanges(next.snapshot, later.github, [DEEP], SAVED + 6 * HOUR);
    expect(later.turned).toEqual([DEEP.workflow]);
    expect(made.snapshot.off.map((stop) => stop.check)).toEqual(["deep"]);
    expect(titles(made)).toEqual(["Budget guard: deep off until Jan 1, 2027"]);
  });
});

// What `gh api --include` throws when GitHub refuses a call: GitHub's answer on stdout, and
// gh's own line on stderr.
function refusal(status: string, headers: string[], message: string): Error {
  return Object.assign(new Error("Command failed: gh api --include repos/{owner}/{repo}/…"), {
    stdout: [`HTTP/2.0 ${status}`, ...headers, "", JSON.stringify({ message })].join("\r\n"),
    stderr: `gh: ${message} (HTTP ${status.slice(0, 3)})\n`,
  });
}
const SECONDARY = refusal(
  "403 Forbidden",
  ["X-Ratelimit-Remaining: 4000"],
  "You have exceeded a secondary rate limit. Please wait a few minutes before you try again.",
);
const THROTTLED = refusal(
  "429 Too Many Requests",
  ["Retry-After: 60", "X-Ratelimit-Remaining: 4000"],
  "Too Many Requests",
);
// Every way a call fails, and how often a page is asked: a 403 or 429 once, as GitHub refuses
// a rate limit, and anything else twice.
const REFUSALS: [string, Error, number][] = [
  ["a secondary rate limit: 403, calls left, no Retry-After", SECONDARY, 1],
  ["a 429 with Retry-After: 60", THROTTLED, 1],
  [
    "the hour's calls run out",
    refusal("403 Forbidden", ["X-Ratelimit-Remaining: 0"], "API rate limit exceeded"),
    1,
  ],
  ["a 502", refusal("502 Bad Gateway", [], "Server Error"), 2],
  [
    "the network",
    Object.assign(new Error("Command failed: gh api"), {
      stdout: "",
      stderr: "error connecting to api.github.com\n",
    }),
    2,
  ],
];
const said = (error: Error) => (error as Error & { stderr: string }).stderr.trim();
const BAD_GATEWAY_REFUSAL = REFUSALS[3]![1];

const GONE = refusal("404 Not Found", [], "Not Found");

// `what` for the first call whose path `matches`, and nothing for every call after it.
function once<T>(matches: (path: string) => boolean, what: T) {
  let given = false;
  return (path: string) => {
    if (given || !matches(path)) return undefined;
    given = true;
    return what;
  };
}
const failsOnce = (matches: (path: string) => boolean) => once(matches, BAD_GATEWAY_REFUSAL);

// GitHub as `gh` answers the guard, through the guard's own `gitHub`: each workflow's state by
// file name, the runs GitHub created in the seconds asked for, as `runs` stands when each call
// is asked, counted in full and listed 100 to a page up to 1,000, as GitHub does, each run's jobs 100 to a page, no run of a workflow
// for any commit, and dispatches. `refuse` fails a call by its path, `answer` gives its body
// in place of GitHub's, `hang` leaves it unanswered for good, `seconds` is how long each call
// takes, and `during` runs as each call is asked, before its answer. `calls` lists every call
// asked, in order.
function world(over: {
  active: Record<string, boolean>;
  runs?: GitHubRun[];
  jobs?: Record<number, GitHubJob[]>;
  refuse?: (path: string) => Error | undefined;
  answer?: (path: string) => unknown;
  hang?: (path: string) => boolean;
  seconds?: number;
  during?: (path: string, active: Map<string, boolean>) => void;
}) {
  const active = new Map(Object.entries(over.active));
  const created = new Map((over.runs ?? []).map((one) => [one.id, Date.parse(one.created_at)]));
  const switches: string[] = [];
  const dispatched: string[] = [];
  const calls: string[] = [];
  const ask = async (
    path: string,
    method?: "PUT" | "POST",
    fields: Record<string, string> = {},
  ) => {
    calls.push(path);
    over.during?.(path, active);
    if (over.seconds) await wait(over.seconds);
    if (over.hang?.(path)) return new Promise<never>(() => {});
    const refused = over.refuse?.(path);
    if (refused) throw refused;
    const given = over.answer?.(path);
    if (given !== undefined) return given;
    const page = Number(path.match(/&page=(\d+)$/)?.[1] ?? 1);
    const paged = <T>(items: T[]) => items.slice((page - 1) * 100, page * 100);
    const turn = path.match(/^actions\/workflows\/([^/]+)\/(enable|disable)$/);
    if (turn && method === "PUT") {
      switches.push(`${turn[1]} ${turn[2]}`);
      active.set(turn[1]!, turn[2] === "enable");
      return null;
    }
    const dispatch = path.match(/^actions\/workflows\/([^/]+)\/dispatches$/)?.[1];
    if (dispatch && method === "POST") {
      dispatched.push(`${dispatch} ${fields.ref}`);
      return null;
    }
    if (/^actions\/workflows\/[^/]+\/runs\?/.test(path)) return { total_count: 0 };
    const workflow = path.match(/^actions\/workflows\/([^/]+)$/)?.[1];
    if (workflow) return { state: active.get(workflow) ? "active" : "disabled_manually" };
    const range = path.match(/^actions\/runs\?created=([^.]+)\.\.([^&]+)&/);
    if (range) {
      const from = Date.parse(range[1]!);
      const to = Date.parse(range[2]!) + 999;
      const found = (over.runs ?? []).filter((one) => {
        const at = created.get(one.id)!;
        return at >= from && at <= to;
      });
      return { total_count: found.length, workflow_runs: page > 10 ? [] : paged(found) };
    }
    const run = path.match(/^actions\/runs\/(\d+)\/jobs/)?.[1];
    if (run) return { jobs: paged(over.jobs?.[Number(run)] ?? []) };
    throw new Error(`No answer for ${path}`);
  };
  return { github: gitHub(ask), active, switches, dispatched, calls };
}

// Waits `seconds`, on the fake clock where a test uses one.
const wait = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000));

const JAN_1 = Date.parse("2027-01-01T00:17:00Z");

describe("a call that fails", () => {
  it.each(REFUSALS)(
    "on %s: a best-effort read comes back failed, its page asked %i times, and a state read or a switch throws",
    async (_, error, asks) => {
      const asked: string[] = [];
      const github = gitHub(async (path) => {
        asked.push(path);
        throw error;
      });
      expect(await github.runs(["2026-12-20"])).toEqual([
        { day: "2026-12-20", found: [], failed: [said(error)] },
      ]);
      expect(asked).toHaveLength(asks);
      expect(await github.jobs(1)).toEqual({ found: [], failed: [said(error)], gone: false });
      expect(await github.ranSince(DEEP.workflow, "abc", NOW)).toEqual({ failed: said(error) });
      await expect(github.states([DEEP.workflow])).rejects.toBe(error);
      await expect(github.turn(DEEP.workflow, "off")).rejects.toBe(error);
      await expect(github.dispatch(DEEP.workflow, "main")).rejects.toBe(error);
    },
  );

  // Run 1's job alone puts the month past the line: 4,300 minutes on 8 vCPU is 17,200.
  const runs = [run(1, "a", 5), run(2, "a", 3), run(3, "a", 1)];
  const jobs = { 1: [job(11, EIGHT, 80, 4300)] };
  // The read's time ends inside the minute a secondary rate limit asks it to wait.
  const decide = (github: GitHub) =>
    readAndPlan({
      restored: snapshot(),
      now: NOW,
      saved: SAVED,
      line: 17_150,
      checks: [DEEP],
      runUrl: RUN_URL,
      runId: RUN_ID,
      runAttempt: 1,
      github,
      timeoutOf: TEN,
      until: Date.now() + 30_000,
      reserve: 200,
    });

  // Finding 1(b) of #837's third review.
  it("keeps what the read found when a secondary rate limit refuses it partway, then decides, saves and applies", async () => {
    const { github, active } = world({
      active: { "deep.yml": true },
      runs,
      jobs,
      refuse: (path) => (path.startsWith("actions/runs/2/jobs") ? SECONDARY : undefined),
    });
    const decided = await decide(github);
    expect(decided.lines).toContain(
      `Stopped short: a read failed: ${said(SECONDARY)}. The next run asks for the runs still due. What's read so far is a lower bound on the month, so a stop decided on it stands.`,
    );
    // Runs 1 to 3 were asked at once.
    expect(decided.snapshot.jobs.map(({ id }) => id)).toEqual([11]);
    expect(decided.snapshot.owed).toMatchObject([{ id: 2, failed: said(SECONDARY) }]);
    expect(decided.snapshot.seen.map(({ id }) => id)).toEqual([1, 3]);
    expect(turns(decided)).toEqual(["deep off"]);
    await applyChanges(decided.snapshot, github, [DEEP], SAVED);
    expect(active.get("deep.yml")).toBe(false);
  });

  // Finding 2 of #837's third review.
  it("leaves a workflow turned off by hand during the read to whoever did it: no stop of the guard's, no issue, still off after the 1st", async () => {
    const { github, switches } = world({
      active: { "deep.yml": true },
      runs,
      jobs,
      during: (path, active) => {
        if (path.startsWith("actions/runs/1/jobs")) active.set("deep.yml", false);
      },
    });
    const decided = await decide(github);
    expect(turns(decided)).toEqual(["deep off"]);
    const applied = await applyChanges(decided.snapshot, github, [DEEP], SAVED);
    expect(switches).toEqual([]);
    expect(applied.snapshot.off).toEqual([]);
    expect(titles(applied)).toEqual([]);
    expect(applied.lines).toEqual([
      "deep: turned off by hand since its state was read; left alone.",
    ]);

    const january = await readAndPrepare({
      restored: applied.snapshot,
      now: JAN_1,
      saved: JAN_1,
      checks: [DEEP],
      runUrl: RUN_URL,
      github,
    });
    expect(turns(january)).toEqual([]);
  });

  // An older stop's event, such as last month's, waits to be told: a stop made by hand now
  // takes only the event its own change would have filed.
  it("keeps an older untold event for the same workflow when a stop is made by hand", async () => {
    const { github } = world({
      active: { "deep.yml": true },
      runs,
      jobs,
      during: (path, active) => {
        if (path.startsWith("actions/runs/1/jobs")) active.set("deep.yml", false);
      },
    });
    const november = { title: "Budget guard: deep off until Dec 1, 2026", text: "t" };
    const decided = await readAndPlan({
      restored: snapshot({ events: [november] }),
      now: NOW,
      saved: SAVED,
      line: 17_150,
      checks: [DEEP],
      runUrl: RUN_URL,
      runId: RUN_ID,
      runAttempt: 1,
      github,
      timeoutOf: TEN,
      until: Infinity,
      reserve: 200,
    });
    expect(titles(decided)).toEqual([november.title, "Budget guard: deep off until Jan 1, 2027"]);
    const applied = await applyChanges(decided.snapshot, github, [DEEP], SAVED);
    expect(titles(applied)).toEqual([november.title]);
  });

  // A run stopped after its switch and before its last save: the next run can't tell its own
  // stop from one made by hand, and keeps it, as before.
  it("keeps a stop an earlier try saved, whose workflow it finds off", async () => {
    const { github, switches } = world({ active: { "deep.yml": false } });
    const saved = planned({ line: 0, checks: [DEEP] }).snapshot;
    const applied = await applyChanges(saved, github, [DEEP], SAVED + HOUR);
    expect(switches).toEqual([]);
    expect(applied.snapshot.off.map((stop) => stop.check)).toEqual(["deep"]);
    expect(titles(applied)).toEqual(["Budget guard: deep off until Jan 1, 2027"]);
    expect(applied.lines).toEqual(["deep: already off."]);
  });

  // Finding 3 of #837's third review.
  it("turns its stops back on at the month's start when the lookup of the last run's Tell Linear jobs answers 429, Retry-After: 60", async () => {
    const december = { ...planned({ line: 0, checks: [DEEP] }).snapshot, changes: [], sent: 42 };
    const { github, active } = world({
      active: { "deep.yml": false },
      refuse: (path) => (path.startsWith("actions/runs/42/jobs") ? THROTTLED : undefined),
    });
    const decided = await readAndPrepare({
      restored: december,
      now: JAN_1,
      saved: JAN_1,
      checks: [DEEP],
      runUrl: RUN_URL,
      github,
    });
    expect(turns(decided)).toEqual(["deep on"]);
    expect(decided.lines).toContain(
      `Sending again, as run 42's jobs couldn't be read (${said(THROTTLED)}): Budget guard: deep off until Jan 1, 2027.`,
    );
    await applyChanges(decided.snapshot, github, [DEEP], JAN_1);
    expect(active.get("deep.yml")).toBe(true);
  });

  // Finding 1 of #837's fifth review: page 1's 100 jobs were dropped when page 2 failed.
  it("counts a run's first page of jobs when the second fails, owes the run, and counts each job once when it answers", async () => {
    const many = Array.from({ length: 105 }, (_, index) => job(100 + index, TWO, 5, 1));
    let refusing = true;
    const { github } = world({
      active: {},
      runs: [run(1, "a", 3)],
      jobs: { 1: many },
      refuse: (path) =>
        refusing && path === "actions/runs/1/jobs?filter=all&per_page=100&page=2"
          ? BAD_GATEWAY_REFUSAL
          : undefined,
    });
    const first = await read(EMPTY, NOW, github, TEN, NEVER);
    expect(first.jobs).toHaveLength(100);
    expect(first).toMatchObject({ complete: false, owed: [{ id: 1, failed: BAD_GATEWAY }] });
    expect(spend(first, NOW, []).soFar).toBe(100);

    refusing = false;
    const second = await read(first, NOW, github, TEN, NEVER);
    expect(second).toMatchObject({ complete: true, owed: [] });
    expect(second.jobs).toHaveLength(105);
    expect(spend(second, NOW, []).soFar).toBe(105);
  });

  // 30 runs an hour apart, each with one 2-vCPU minute, run 1 the least recently updated.
  const thirty = Array.from({ length: 30 }, (_, index) => run(index + 1, "a", 30 - index));
  const ofThirty = Object.fromEntries(
    thirty.map((one) => [one.id, [job(one.id * 10, TWO, 31 - one.id, 1)]]),
  );
  const firstJobs = "actions/runs/1/jobs?filter=all&per_page=100&page=1";

  // #837's eighth review, finding 1: one failed lookup of the oldest run's jobs stopped the
  // read, and the 15 runs after the 16 in flight went unread.
  it("prices all 30 runs when the first run's jobs fail once and then answer", async () => {
    const { github, calls } = world({
      active: {},
      runs: thirty,
      jobs: ofThirty,
      refuse: failsOnce((path) => path.startsWith("actions/runs/1/jobs")),
    });
    const found = await read(EMPTY, NOW, github, TEN, NEVER);
    expect(calls.filter((path) => path.startsWith("actions/runs/1/jobs"))).toHaveLength(2);
    expect(found).toMatchObject({ complete: true, done: 30, due: 30, owed: [], stopped: null });
    expect(spend(found, NOW, []).soFar).toBe(30);
  });

  // #837's ninth review, finding 1: run 1, deleted after it was listed, answered 404 on every
  // read and stayed owed. The read that met it stopped there, so the runs after the 16 in
  // flight went unread.
  it("drops a run deleted after it was listed, prices the other 29, and says so", async () => {
    const ofRun1 = (path: string) => path.startsWith("actions/runs/1/");
    const { github, calls } = world({
      active: {},
      runs: thirty,
      jobs: ofThirty,
      refuse: (path) => (ofRun1(path) ? GONE : undefined),
    });
    const found = await read(EMPTY, NOW, github, TEN, NEVER);
    expect(calls.filter(ofRun1)).toEqual([firstJobs, firstJobs]);
    expect(found).toMatchObject({
      complete: true,
      done: 29,
      due: 30,
      owed: [],
      stopped: null,
      gone: [{ id: 1, url: thirty[0]!.html_url }],
    });
    expect(found.seen.map(({ id }) => id)).not.toContain(1);
    expect(spend(found, NOW, []).soFar).toBe(29);
    expect(planned({ reading: found }).lines).toContain(
      `Run 1 (${thirty[0]!.html_url}) is gone: GitHub no longer has it, so its minutes are lost to the guard.`,
    );
  });

  // #837's tenth review, finding 3: a run owed when it was deleted, never listed again, kept a
  // lost month's rebuild open into January.
  it("drops a run owed that a listing of every day no longer shows, so a rebuild ends by the 1st", async () => {
    const at = Date.parse("2026-12-31T18:17:00Z");
    const deleted = {
      ...run(7, "a", 0),
      created_at: "2026-12-31T17:00:00Z",
      updated_at: "2026-12-31T17:10:00Z",
    };
    const lost = prepared({ restored: null, now: at, states: states(false, false) }).snapshot;
    const first = await read(EMPTY, at, source([deleted], {}, { 7: BAD_GATEWAY }), TEN, NEVER);
    expect(first).toMatchObject({ complete: false, owed: [{ id: 7 }] });

    const second = await read(first, JAN_1, source([], {}), TEN, NEVER);
    expect(second).toMatchObject({
      complete: true,
      owed: [],
      gone: [{ id: 7, url: deleted.html_url }],
    });
    const decided = planned({
      restored: { ...lost, changes: [] },
      reading: second,
      states: states(false, false),
      now: JAN_1,
      saved: JAN_1,
    });
    expect(decided.snapshot.rebuilding).toBeNull();
    expect(turns(decided)).toEqual(["deep on", "every-word on"]);
    expect(decided.lines).toContain(
      `Run 7 (${deleted.html_url}) is gone: GitHub no longer has it, so its minutes are lost to the guard.`,
    );
  });

  // #837's tenth review, finding 5: a time that didn't parse passed, and priced a job as NaN.
  it("fails an answer whose times don't parse, asked twice, and prices nothing from it", async () => {
    const { github, calls } = world({
      active: {},
      runs: [run(1, "a", 1)],
      jobs: { 1: [{ ...job(11, EIGHT, 1, 1), completed_at: "soon" }] },
    });
    const found = await read(EMPTY, NOW, github, TEN, NEVER);
    expect(calls.filter((path) => path === firstJobs)).toHaveLength(2);
    expect(found).toMatchObject({
      complete: false,
      jobs: [],
      owed: [
        {
          id: 1,
          failed: `GitHub's answer to ${firstJobs} doesn't fit: jobs.0.completed_at: not a time`,
        },
      ],
    });
    expect(spend(found, NOW, []).soFar).toBe(0);

    const badRun = { ...run(1, "a", 1), updated_at: "Invalid Date" };
    const listed = await gitHub(async () => ({ total_count: 1, workflow_runs: [badRun] })).runs([
      "2026-12-20",
    ]);
    expect(listed[0]!.failed).toEqual([
      "GitHub's answer to actions/runs?created=2026-12-20T00:00:00Z..2026-12-20T23:59:59Z&per_page=100&page=1 doesn't fit: workflow_runs.0.updated_at: not a time",
    ]);
  });

  // #837's tenth review, finding 6: a 429 on Dec 20's listing left a warning that named no day.
  it("names the day a 429 refused, asked once, and lists it again on the next read", async () => {
    const dec20 =
      "actions/runs?created=2026-12-20T00:00:00Z..2026-12-20T23:59:59Z&per_page=100&page=1";
    const { github, calls } = world({
      active: {},
      runs: [run(1, "a", 1)],
      jobs: { 1: [job(11, TWO, 1, 1)] },
      refuse: once((path) => path === dec20, THROTTLED),
    });
    const first = await read(EMPTY, NOW, github, TEN, NEVER);
    expect(calls.filter((path) => path === dec20)).toHaveLength(1);
    expect(planned({ reading: first }).warnings).toEqual([
      expect.stringMatching(
        /^One day's runs couldn't all be listed: Dec 20, 2026 \(gh: Too Many Requests \(HTTP 429\)\)\. The next read lists them again\./,
      ),
    ]);

    calls.length = 0;
    const second = await read(first, NOW + 6 * HOUR, github, TEN, NEVER);
    expect(calls).toContain(dec20);
    expect(second).toMatchObject({ complete: true, unlisted: [], jobs: [{ id: 11 }] });
  });

  // #837's ninth review, finding 2: an answer that didn't fit its shape failed at once, never
  // asked again.
  it("prices all 30 runs when a day's listing and the first run's jobs each answer null once", async () => {
    const nullJobs = once((path) => path === firstJobs, { jobs: null });
    const nullRuns = once((path) => path.startsWith("actions/runs?created=2026-12-20"), {
      total_count: 12,
      workflow_runs: null,
    });
    const { github, calls } = world({
      active: {},
      runs: thirty,
      jobs: ofThirty,
      answer: (path) => nullJobs(path) ?? nullRuns(path),
    });
    const found = await read(EMPTY, NOW, github, TEN, NEVER);
    expect(calls.filter((path) => path === firstJobs)).toHaveLength(2);
    expect(calls.filter((path) => path.startsWith("actions/runs?created=2026-12-20"))).toHaveLength(
      2,
    );
    expect(found).toMatchObject({ complete: true, done: 30, due: 30, unlisted: [], owed: [] });
    expect(spend(found, NOW, []).soFar).toBe(30);
  });

  it("names the call whose answer doesn't fit, when it doesn't twice", async () => {
    const github = gitHub(async () => ({ jobs: null }));
    expect(await github.jobs(1)).toEqual({
      found: [],
      failed: [
        `GitHub's answer to ${firstJobs} doesn't fit: jobs: Invalid input: expected array, received null`,
      ],
      gone: false,
    });
  });

  // #837's eighth review, finding 2: Nov 30's listing failed once at 06:17 on Dec 1. Its
  // nightly's flex job, started Dec 1, went unpriced, and the estimate for a day not listed
  // starts at the month.
  it("prices a Nov 30 nightly's flex job that started Dec 1 when Nov 30's listing fails once", async () => {
    const at = Date.parse("2026-12-01T06:17:00Z");
    const nightly = {
      ...run(44, ".github/workflows/nightly.yml", 0),
      created_at: "2026-11-30T11:23:00Z",
      updated_at: "2026-12-01T05:25:00Z",
    };
    const flex = {
      ...job(55, EIGHT, 0, 3),
      started_at: "2026-12-01T05:22:00Z",
      completed_at: "2026-12-01T05:25:00Z",
    };
    const november =
      "actions/runs?created=2026-11-30T00:00:00Z..2026-11-30T23:59:59Z&per_page=100&page=1";
    const { github } = world({
      active: {},
      runs: [nightly],
      jobs: { 44: [flex] },
      refuse: failsOnce((path) => path === november),
    });
    const found = await read(EMPTY, at, github, TEN, NEVER);
    expect(found).toMatchObject({ complete: true, unlisted: [], jobs: [{ id: 55, pool: 12 }] });
    expect(spend(found, at, []).soFar).toBe(12);
  });

  it("turns a check back on, and dispatches nothing, when its missed heads can't be read", async () => {
    const { github, active } = world({ active: { "deep.yml": false } });
    const catchUp = async () => {
      throw THROTTLED;
    };
    const back = snapshot({
      changes: [
        { check: "deep", workflow: DEEP.workflow, to: "on", offSince: NOW - DAY, saved: SAVED },
      ],
    });
    const applied = await applyChanges(back, github, [{ ...DEEP, catchUp }], Date.now());
    expect(active.get("deep.yml")).toBe(true);
    expect(applied.lines).toEqual([
      "Turned deep on.",
      `Couldn't read the heads deep missed while off, so none is dispatched; each PR's next push runs it (${said(THROTTLED)}).`,
    ]);
  });
});

// What `pending` comes to once `seconds` pass on the fake clock, failing the test if it hasn't
// by then.
async function by<T>(seconds: number, pending: Promise<T>): Promise<T> {
  let settled = false;
  const done = () => {
    settled = true;
  };
  pending.then(done, done);
  await vi.advanceTimersByTimeAsync(seconds * 1000);
  expect(settled, `still waiting after ${seconds} s`).toBe(true);
  return pending;
}

// Finding 3 of #837's fourth review: a call that never answered held the run until the job's
// timeout, before it saved or made its switch.
describe("a call that never answers", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const late = (path: string, seconds = CALL_SECONDS) =>
    `GitHub didn't answer ${path} in ${seconds} s`;

  it("fails once CALL_SECONDS pass, a best-effort read twice: it comes back failed, and a state read or a switch throws", async () => {
    const github = gitHub(() => new Promise(() => {}));
    const jobsPath = "actions/runs/1/jobs?filter=all&per_page=100&page=1";
    // A page of a list is asked twice.
    const twice = 2 * CALL_SECONDS;
    expect(await by(twice, github.jobs(1))).toEqual({
      found: [],
      failed: [late(jobsPath)],
      gone: false,
    });
    expect(await by(twice, github.runs(["2026-12-20"]))).toEqual([
      {
        day: "2026-12-20",
        found: [],
        failed: [
          late(
            "actions/runs?created=2026-12-20T00:00:00Z..2026-12-20T23:59:59Z&per_page=100&page=1",
          ),
        ],
      },
    ]);
    expect(await by(twice, github.ranSince(DEEP.workflow, "abc", NOW))).toMatchObject({
      failed: expect.stringContaining("GitHub didn't answer actions/workflows/deep.yml/runs?"),
    });
    await expect(by(CALL_SECONDS, github.states([DEEP.workflow]))).rejects.toThrow(
      late("actions/workflows/deep.yml"),
    );
    await expect(by(CALL_SECONDS, github.turn(DEEP.workflow, "off"))).rejects.toThrow(
      late("actions/workflows/deep.yml/disable"),
    );
    await expect(by(CALL_SECONDS, github.dispatch(DEEP.workflow, "main"))).rejects.toThrow(
      late("actions/workflows/deep.yml/dispatches"),
    );
  });

  // 17,200 pool minutes known from earlier reads, past 17,150, and deep on.
  const restored = snapshot({
    jobs: [{ id: 1, workflow: ".github/workflows/ci.yml", started: NOW - DAY, pool: 17_200 }],
  });
  const decide = (github: GitHub, readSeconds = 180) =>
    readAndPlan({
      restored,
      now: NOW,
      saved: SAVED,
      line: 17_150,
      checks: [DEEP],
      runUrl: RUN_URL,
      runId: RUN_ID,
      runAttempt: 1,
      github,
      timeoutOf: TEN,
      until: Date.now() + readSeconds * 1000,
      reserve: 200,
    });

  // The listing asks for 53 days, Oct 29 to Dec 20, 16 at a time: 4 rounds, each page asked
  // twice.
  it.each([
    [
      "the listing",
      (path: string) => path.startsWith("actions/runs?"),
      8,
      "53 days' runs couldn't all be listed: Oct 29, 2026 (GitHub didn't answer actions/runs?created=2026-10-29",
    ],
    [
      "a run's jobs",
      (path: string) => path.startsWith("actions/runs/1/jobs"),
      2,
      "Stopped short: a read failed: GitHub didn't answer actions/runs/1/jobs",
    ],
  ])("still decides, saves and applies when %s never answers", async (_, hang, calls, said) => {
    const { github, active } = world({
      active: { "deep.yml": true },
      runs: [run(1, "a", 3)],
      hang,
    });
    const decided = await by(calls * CALL_SECONDS, decide(github));
    expect(turns(decided)).toEqual(["deep off"]);
    expect(decided.lines).toContainEqual(expect.stringContaining(said));
    await by(CALL_SECONDS, applyChanges(decided.snapshot, github, [DEEP], SAVED));
    expect(active.get("deep.yml")).toBe(false);
  });

  // Finding 1 of #837's fifth review: one November day's listing timed out on two reads in a
  // row, and the December runs listed beside it were dropped with it, deep left on.
  it("reads the runs of the days that listed when one never answers, read after read, and turns deep off as it would with every day listed", async () => {
    // 17,130 pool minutes earlier this month, then two deep runs of 16 each.
    const earlier = Date.parse("2026-12-02T00:00:00Z");
    const prev = { ...EMPTY, jobs: [{ id: 1, workflow: "ci", started: earlier, pool: 17_130 }] };
    const november = {
      ...run(4, "a", 0),
      created_at: "2026-11-03T10:00:00Z",
      updated_at: "2026-11-03T10:05:00Z",
    };
    const runs = [november, run(2, DEEP.workflow, 3), run(3, DEEP.workflow, 2)];
    const jobs = { 2: [job(21, EIGHT, 3, 3.5)], 3: [job(31, EIGHT, 2, 3.5)] };
    const twice = async (hang?: (path: string) => boolean) => {
      const { github } = world({ active: {}, runs, jobs, hang });
      const first = await by(2 * CALL_SECONDS, read(prev, NOW, github, TEN, NEVER));
      return by(2 * CALL_SECONDS, read(first, NOW, github, TEN, NEVER));
    };
    const listing =
      "actions/runs?created=2026-11-03T00:00:00Z..2026-11-03T23:59:59Z&per_page=100&page=1";
    const everyDay = await twice();
    const novemberHangs = await twice((path) => path === listing);

    const answered = planned({ reading: everyDay, checks: [DEEP] });
    const decided = planned({ reading: novemberHangs, checks: [DEEP] });
    expect(answered.lines).toContain("deep: forecast 17,163, turned off.");
    expect(decided.lines).toContain("deep: forecast 17,163, turned off.");
    expect(turns(decided)).toEqual(["deep off"]);
    expect(novemberHangs).toMatchObject({ complete: false, owed: [] });
    expect(decided.warnings).toEqual([
      `One day's runs couldn't all be listed: Nov 3, 2026 (${late(listing)}). The next read lists them again. Until one lists them, the forecast adds 0 pool minutes for the runs created on them this month since each last listed (0.0 hours), at the 7-day rate of all work.`,
    ]);
  });

  it("ends the read at its time, whatever its calls are waiting on", async () => {
    const { github } = world({ active: { "deep.yml": true }, hang: () => true });
    github.states = async (workflows) => new Map([...workflows].map((found) => [found, true]));
    const decided = await by(5, decide(github, 5));
    expect(turns(decided)).toEqual(["deep off"]);
    expect(decided.lines).toContain(
      "Stopped short: its time ran out. The next run asks for the runs still due. What's read so far is a lower bound on the month, so a stop decided on it stands.",
    );
  });

  it("turns its stops back on at the month's start when the lookup of the last run's Tell Linear jobs never answers", async () => {
    const december = { ...planned({ line: 0, checks: [DEEP] }).snapshot, changes: [], sent: 42 };
    const { github, active } = world({
      active: { "deep.yml": false },
      hang: (path) => path.startsWith("actions/runs/42/jobs"),
    });
    const decided = await by(
      2 * CALL_SECONDS,
      readAndPrepare({
        restored: december,
        now: JAN_1,
        saved: JAN_1,
        checks: [DEEP],
        runUrl: RUN_URL,
        github,
      }),
    );
    expect(turns(decided)).toEqual(["deep on"]);
    expect(decided.lines).toContain(
      `Sending again, as run 42's jobs couldn't be read (${late("actions/runs/42/jobs?filter=all&per_page=100&page=1")}): Budget guard: deep off until Jan 1, 2027.`,
    );
    await by(CALL_SECONDS, applyChanges(decided.snapshot, github, [DEEP], JAN_1));
    expect(active.get("deep.yml")).toBe(true);
  });

  it("goes red when a switch never answers, and the next run makes the stop it saved first", async () => {
    const { github } = world({
      active: { "deep.yml": true },
      hang: (path) => path.endsWith("/disable"),
    });
    const saved = (await by(0, decide(github))).snapshot;
    expect(turns({ snapshot: saved })).toEqual(["deep off"]);
    await expect(by(CALL_SECONDS, applyChanges(saved, github, [DEEP], SAVED))).rejects.toThrow(
      late("actions/workflows/deep.yml/disable"),
    );

    const later = world({ active: { "deep.yml": true } });
    const next = await by(
      0,
      readAndPrepare({
        restored: saved,
        now: NOW + 6 * HOUR,
        saved: SAVED + 6 * HOUR,
        checks: [DEEP],
        runUrl: RUN_URL,
        github: later.github,
      }),
    );
    expect(next.lines).toContain("Finishing a change an earlier run saved: deep off.");
    await by(0, applyChanges(next.snapshot, later.github, [DEEP], SAVED + 6 * HOUR));
    expect(later.active.get("deep.yml")).toBe(false);
  });
});

// The guard's job as budget-guard.yml declares it, and how long its restore step may take.
type WorkflowStep = {
  id?: string;
  name: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  "timeout-minutes"?: number;
};
const GUARD_JOB = (
  parse(readFileSync(".github/workflows/budget-guard.yml", "utf8")) as {
    jobs: {
      guard: { "timeout-minutes": number; env: Record<string, string>; steps: WorkflowStep[] };
    };
  }
).jobs.guard;
const RESTORE_SECONDS =
  GUARD_JOB.steps.find((step) => step.name === "Restore the snapshot")!["timeout-minutes"]! * 60;
// The action steps' timeout-minutes, in seconds, before the read's step and after it.
const READ_STEP = GUARD_JOB.steps.findIndex((step) => step.name === "Read the month and decide");
const stepSeconds = (steps: WorkflowStep[]) =>
  steps.reduce((sum, step) => sum + (step["timeout-minutes"] ?? 0) * 60, 0);
const BEFORE = stepSeconds(GUARD_JOB.steps.slice(0, READ_STEP));
const AFTER = stepSeconds(GUARD_JOB.steps.slice(READ_STEP + 1));

// Finding 2 of #837's fifth review: with two checks back on and 14 heads to catch up, the
// apply before the read made 30 calls in a row, the second turn-on after the first's
// catch-up. At 9.9 s a call it alone took 297 s of the job's 300.
describe("a job whose every call takes just under CALL_SECONDS", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: JAN_1 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const SLOW = CALL_SECONDS - 0.1;

  // Two checks back on at the month's start, each with `count` heads to catch up, every call
  // at SLOW. The guard's own steps take their measured time, 15 s before the read and 10 after,
  // and the action steps `before` and `after` seconds more. worstSeconds' model.
  async function rollover(count: number, before: number, after: number) {
    const heads = Array.from({ length: count }, (_, index) => ({
      ref: `pr-${index}`,
      sha: `${String(index).padStart(8, "0")}${"f".repeat(32)}`,
    }));
    // Each check's catch-up reads its heads in one call.
    const catchUp = async () => {
      await wait(SLOW);
      return heads;
    };
    const checks = [
      { ...DEEP, catchUp },
      { ...EVERY_WORD, catchUp },
    ];
    const december = snapshot({ off: [stopOf(DEEP), stopOf(EVERY_WORD)], sent: 42 });
    const found = world({
      active: { "deep.yml": false, "every-word-pr.yml": false },
      seconds: SLOW,
    });
    const { github } = found;
    const began = Date.now();
    const job = async () => {
      // Checkout, setup, install, the keys and the restore, and the pending save and its
      // lookup, all before the read.
      await wait(12 + before);
      const prepared = await readAndPrepare({
        restored: december,
        now: Date.now(),
        saved: Date.now(),
        checks,
        runUrl: RUN_URL,
        github,
      });
      await wait(3);
      const first = await applyChanges(prepared.snapshot, github, checks, began);
      const decided = await readAndPlan({
        restored: first.snapshot,
        now: Date.now(),
        saved: Date.now(),
        line: 17_150,
        checks,
        runUrl: RUN_URL,
        runId: RUN_ID,
        runAttempt: 1,
        github,
        timeoutOf: TEN,
        until: began + READ_SECONDS * 1000,
        reserve: 200,
      });
      // The read's pending save and its lookup, then the last apply, save and lookup.
      await wait(3);
      await applyChanges(decided.snapshot, github, checks, began);
      await wait(7 + after);
      return { first, seconds: (Date.now() - began) / 1000 };
    };
    const { first, seconds } = await by(worstSeconds(2, BEFORE, AFTER), job());
    const lastSwitch = found.calls.findLastIndex((path) => path.endsWith("/enable"));
    const firstCatchUp = found.calls.findIndex((path) =>
      /\/(runs\?head_sha|dispatches)/.test(path),
    );
    const switchesFirst = firstCatchUp === -1 || lastSwitch < firstCatchUp;
    return { ...found, heads, first, seconds, switchesFirst };
  }
  const name = (head: Head) => `${head.ref} (${head.sha.slice(0, 8)})`;

  it("turns both checks back on before any catch-up, and dispatches each of 14 heads once", async () => {
    const { switches, switchesFirst, dispatched, heads, first } = await rollover(14, 0, 0);
    expect(switches).toEqual(["deep.yml enable", "every-word-pr.yml enable"]);
    expect(switchesFirst).toBe(true);
    const each = (file: string) => heads.map((head) => `${file} ${head.ref}`);
    expect(dispatched).toEqual([...each("deep.yml"), ...each("every-word-pr.yml")]);
    expect(first.snapshot.changes).toEqual([]);
  });

  // A dispatch made stays made; the heads left go to each PR's next push.
  it("stops catching up at its deadline with 100 heads, and leaves the rest to each PR's next push", async () => {
    const { switches, switchesFirst, dispatched, heads, first } = await rollover(100, 0, 0);
    expect(switches).toEqual(["deep.yml enable", "every-word-pr.yml enable"]);
    expect(switchesFirst).toBe(true);
    const made = dispatched.length;
    const left = heads.slice(made).map(name).join(", ");
    expect(dispatched).toEqual(heads.slice(0, made).map((head) => `deep.yml ${head.ref}`));
    expect(first.lines).toEqual([
      "Turned deep on.",
      "Turned every-word on.",
      ...heads.slice(0, made).map((head) => `Dispatched deep.yml on ${name(head)}.`),
      `Out of time to catch up: deep.yml not dispatched on ${left}; each PR's next push runs it.`,
      "Couldn't read the heads every-word missed while off, so none is dispatched; each PR's next push runs it (no time left to ask GitHub for the heads every-word missed).",
    ]);
    expect(first.snapshot.changes).toEqual([]);
  });

  // #837's sixth review, finding 2: the restore had no limit and could wait 10 minutes. Each
  // action step now stops at its minute, and worstSeconds counts every one at it.
  it.each([
    ["their measured time", 0, 0],
    ["all of their timeout-minutes", BEFORE, AFTER],
  ])(
    "ends within worstSeconds with 100 heads to catch up and the action steps taking %s",
    async (_, before, after) => {
      const { seconds } = await rollover(100, before, after);
      expect(seconds).toBeLessThanOrEqual(worstSeconds(2, before, after));
    },
  );
});

// #837's seventh review, finding 1, as its replay: the last two December runs, each from the
// same snapshot of 16,850 pool minutes priced, with 155 CI jobs of 4 pool minutes in the last
// 6 hours. When December 31's first listing page timed out, the read counted none of them and
// deep stayed on: the month ended at 17,526, past the 17,500 $15 buys.
describe("a run whose own day's listing times out near the line", () => {
  const AT = Date.parse("2026-12-31T18:17:00Z");
  const CI = ".github/workflows/ci.yml";
  const DEC_31 =
    "actions/runs?created=2026-12-31T00:00:00Z..2026-12-31T23:59:59Z&per_page=100&page=1";
  const iso = (time: number) => new Date(time).toISOString();
  const base = snapshot({
    jobs: [
      { id: 1, workflow: CI, started: Date.parse("2026-12-01T08:00:00Z"), pool: 14_750 },
      { id: 2, workflow: CI, started: Date.parse("2026-12-29T08:00:00Z"), pool: 1_960 },
      { id: 3, workflow: DEEP.workflow, started: Date.parse("2026-12-29T10:00:00Z"), pool: 140 },
    ],
  });
  // A CI run every 2 minutes from 12:18, each one job of 4 minutes on 2 vCPU.
  const jobs = Array.from({ length: 155 }, (_, index) => {
    const started = AT - 6 * HOUR + 60_000 + index * 120_000;
    return {
      ...job(1_000 + index, TWO, 0, 4),
      started_at: iso(started),
      completed_at: iso(started + 4 * 60_000),
    };
  });
  const runs = jobs.map((one) => ({
    ...run(one.id, CI, 0),
    created_at: one.started_at,
    updated_at: one.completed_at,
  }));
  beforeEach(() => {
    vi.useFakeTimers({ now: AT });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function guard(now: number, hang?: (path: string) => boolean) {
    vi.setSystemTime(now);
    const { github, active } = world({
      active: { "deep.yml": true },
      runs: runs.filter((one) => Date.parse(one.created_at) <= now),
      jobs: Object.fromEntries(jobs.map((one) => [one.id, [one]])),
      hang,
    });
    const decided = await by(
      2 * CALL_SECONDS,
      readAndPlan({
        restored: base,
        now,
        saved: now,
        line: 17_150,
        checks: [DEEP],
        runUrl: RUN_URL,
        runId: RUN_ID,
        runAttempt: 1,
        github,
        timeoutOf: TEN,
        until: now + 165_000,
        reserve: RESERVE,
      }),
    );
    await by(CALL_SECONDS, applyChanges(decided.snapshot, github, [DEEP], now));
    return { lines: decided.lines, on: active.get("deep.yml") };
  }

  it("turns deep off on the 18:17 run, as it does when that day lists", async () => {
    const before = await guard(AT - 6 * HOUR);
    const listed = await guard(AT);
    const timedOut = await guard(AT, (path) => path === DEC_31);

    expect(before.lines).toContain("deep: forecast 16,992, stays on.");
    expect(listed.lines).toContain("deep: forecast 17,563, turned off.");
    // 16,850, plus 280 a day of required work for 0.24 days, deep's 20 for 6 hours, and the
    // 300 a day of all work for the 18.3 hours of Dec 31 the read couldn't see.
    expect(timedOut.lines).toContain("deep: forecast 17,150, turned off.");
    expect([before.on, listed.on, timedOut.on]).toEqual([true, false, false]);
    expect(timedOut.lines).toContain(
      "December 2026 so far: 16,850 pool minutes from Blacksmith jobs that ended; in flight: 0 reserved for 0 jobs. Not listed: 229 estimated, in the forecast only.",
    );
    expect(timedOut.lines).toContain(
      `One day's runs couldn't all be listed: Dec 31, 2026 (GitHub didn't answer ${DEC_31} in ${CALL_SECONDS} s). The next read lists them again. Until one lists them, the forecast adds 229 pool minutes for the runs created on them this month since each last listed (18.3 hours), at the 7-day rate of all work.`,
    );
  });
});

// #837's sixth review, finding 1, as its month replay: every run of the guard from Nov 30 to the
// end of December, through its own adapter, decisions and switches, on a fake clock, every
// call taking 8 s. GitHub has a run every hour from Nov 1, CI's and deep's in turn, each with
// one job on 8 vCPU that starts a minute after the run and takes CI's 10 minutes or deep's 2:
// 480 pool minutes a day of required work and 96 of deep's.
describe("a month of the guard's runs", () => {
  const FIRST_RUN = Date.parse("2026-11-01T00:05:00Z");
  const DECEMBER = Date.parse("2026-12-01T00:00:00Z");
  const FROM = Date.parse("2026-11-30T18:17:00Z");
  const LAST = Date.parse("2026-12-31T18:17:00Z");
  const NOV_3 =
    "actions/runs?created=2026-11-03T00:00:00Z..2026-11-03T23:59:59Z&per_page=100&page=1";
  const iso = (time: number) => new Date(time).toISOString();
  beforeEach(() => {
    vi.useFakeTimers({ now: FROM });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // GitHub's records at `now`, and December's pool minutes from the jobs that ended by then.
  // A run is in progress, updated when its last job started, until that job ends: then it is
  // completed, updated then. `reruns` re-runs a run, by id, at a time: a second attempt's job,
  // alike, starts then.
  function records(now: number, reruns: Record<number, number> = {}) {
    const runs: GitHubRun[] = [];
    const jobs: Record<number, GitHubJob[]> = {};
    let pool = 0;
    for (let hour = 0; FIRST_RUN + hour * HOUR <= now; hour++) {
      const created = FIRST_RUN + hour * HOUR;
      const id = 1_000 + hour;
      const deep = hour % 2 === 1;
      const minutes = deep ? 2 : 10;
      const rerun = reruns[id];
      const starts = [created + 60_000, ...(rerun !== undefined && rerun <= now ? [rerun] : [])];
      jobs[id] = starts.map((started, attempt) => {
        const end = started + minutes * 60_000;
        if (end <= now && started >= DECEMBER) pool += minutes * 4;
        return {
          ...job(id * 10 + attempt, EIGHT, 0, null),
          run_attempt: attempt + 1,
          started_at: iso(started),
          completed_at: end <= now ? iso(end) : null,
          conclusion: end <= now ? "success" : null,
        };
      });
      const started = starts.at(-1)!;
      const end = started + minutes * 60_000;
      runs.push({
        ...run(id, deep ? DEEP.workflow : ".github/workflows/ci.yml", 0),
        status: end <= now ? "completed" : "in_progress",
        created_at: iso(created),
        updated_at: iso(end <= now ? end : started),
      });
    }
    return { runs, jobs, pool };
  }

  // The guard's run every 6 hours from FROM to `to`, each on GitHub's records as it starts,
  // with deep guarded, `hang` never answered, and no snapshot restored at `lost`. Returns
  // what each run said.
  async function replay(over: {
    hang?: (path: string) => boolean;
    reruns?: Record<number, number>;
    lost?: number;
    to?: number;
  }) {
    let restored: Snapshot | null = snapshot({ month: "2026-11" });
    let active: Record<string, boolean> = { "deep.yml": true };
    const said: { at: number; lines: string[]; active: boolean }[] = [];
    for (let at = FROM; at <= (over.to ?? LAST); at += 6 * HOUR) {
      vi.setSystemTime(at);
      const { runs, jobs } = records(at, over.reruns);
      const found = world({ active, runs, jobs, hang: over.hang, seconds: 8 });
      const { github } = found;
      const job = async () => {
        const prepared = await readAndPrepare({
          restored: at === over.lost ? null : restored,
          now: at,
          saved: at,
          checks: [DEEP],
          runUrl: RUN_URL,
          github,
        });
        const first = await applyChanges(prepared.snapshot, github, [DEEP], at);
        const decided = await readAndPlan({
          restored: first.snapshot,
          now: at,
          saved: at,
          line: 17_150,
          checks: [DEEP],
          runUrl: RUN_URL,
          runId: RUN_ID,
          runAttempt: 1,
          github,
          timeoutOf: TEN,
          // The read's 180 s, less the steps before it.
          until: at + 165_000,
          reserve: 200,
        });
        const last = await applyChanges(decided.snapshot, github, [DEEP], at);
        return {
          snapshot: last.snapshot,
          lines: [...prepared.lines, ...first.lines, ...decided.lines, ...last.lines],
        };
      };
      const done = await by(300, job());
      restored = done.snapshot;
      active = Object.fromEntries(found.active);
      said.push({ at, lines: done.lines, active: found.active.get("deep.yml")! });
    }
    return said;
  }
  const saying = (said: { at: number; lines: string[] }[], pattern: RegExp) =>
    said.flatMap(({ at, lines }) =>
      lines.filter((line) => pattern.test(line)).map((line) => `${iso(at)} ${line}`),
    );
  const stops = (said: { at: number; lines: string[] }[]) =>
    saying(said, /^deep: forecast .*, turned off\.$/);
  const soFar = (lines: string[]) =>
    Number(
      lines
        .find((line) => line.startsWith("December 2026 so far: "))!
        .match(/so far: ([\d,]+)/)![1]!
        .replaceAll(",", ""),
    );

  it("turns deep off on the same run, at the same forecast, when one November day never lists", async () => {
    const healthy = await replay({});
    const novemberHangs = await replay({ hang: (path) => path === NOV_3 });

    expect(stops(healthy)).toEqual(["2026-12-24T06:17:00.000Z deep: forecast 17,170, turned off."]);
    expect(stops(novemberHangs)).toEqual(stops(healthy));
    // Every read lists that day again and says so, and prices all of December all the same.
    expect(saying(novemberHangs, /^One day's runs couldn't all be listed/)).toHaveLength(125);
    expect(soFar(novemberHangs.at(-1)!.lines)).toBe(records(LAST).pool);
    expect(soFar(healthy.at(-1)!.lines)).toBe(records(LAST).pool);
  });

  it("prices a re-run once, reads the month again after a lost snapshot, and turns deep back on at the month's start", async () => {
    // A CI run of Dec 10 re-run on Dec 12, and no snapshot restored on Dec 20.
    const ci = 1_000 + 24 * 39;
    const reruns = { [ci]: Date.parse("2026-12-12T03:00:00Z") };
    const lost = Date.parse("2026-12-20T06:17:00Z");
    const said = await replay({ reruns, lost, to: Date.parse("2027-01-01T00:17:00Z") });
    const december = said.slice(0, -1);
    const january = said.at(-1)!;

    expect(saying(said, /^Turned deep (on|off)\.$/)).toEqual([
      "2026-12-20T06:17:00.000Z Turned deep off.",
      "2026-12-20T18:17:00.000Z Turned deep on.",
      "2026-12-23T18:17:00.000Z Turned deep off.",
      "2027-01-01T00:17:00.000Z Turned deep on.",
    ]);
    expect(saying(said, /^Still reading the month again/)).toHaveLength(2);
    expect(stops(said)).toEqual(["2026-12-23T18:17:00.000Z deep: forecast 17,162, turned off."]);
    expect(soFar(december.at(-1)!.lines)).toBe(records(LAST, reruns).pool);
    expect(records(LAST, reruns).pool).toBe(records(LAST).pool + 40);
    expect(january.lines).toContain("deep: back on for January 2027.");
    expect(january.active).toBe(true);
  });
});

// #837's sixth review asked the read's calls, time and snapshot at the plan's 1.2 times the
// runs of Nov 24-30, 2026, on the longest window: Dec 31, when it lists from Oct 29. Each day
// has that week's runs over again, times 1.2, spread through the day and done 10 minutes after
// they start; four in five have a 10-minute job on 8 vCPU. The read before, 6 hours earlier,
// read every run, so this one reads what GitHub made or updated since, as the guard does every
// 6 hours. Every call takes the 2.4 s a page of 100 runs took on Dec 1.
// The runs of Nov 24-30, 2026, as GitHub recorded them: for each day, the second of the day
// each run was created.
const RECORDED = JSON.parse(
  readFileSync(join(ROOT, "test/fixtures/ci-runs-nov-24-30.json"), "utf8"),
) as number[][];

describe("a read at 1.2 times late November's runs, as GitHub recorded them", () => {
  // The month's last run, on a day that takes Nov 27's runs, the busiest of the week: 317 runs
  // in the 6 hours before its 12:17 run, then 143 before 18:17.
  const AT = Date.parse("2026-12-31T18:17:00Z");
  const iso = (time: number) => new Date(time).toISOString();
  afterEach(() => {
    vi.useRealTimers();
  });

  // Each day from Oct 1 to `now` takes the runs of a day of that week, every fifth run twice,
  // each updated as it ends 10 minutes after GitHub created it. Four runs in five have a job
  // on 8 vCPU.
  function records(now: number) {
    const runs: GitHubRun[] = [];
    const jobs: Record<number, GitHubJob[]> = {};
    const first = Date.parse("2026-10-01T00:00:00Z");
    // Dec 31 is day 91, 13 weeks on, and takes Nov 27's runs, the week's fourth day.
    for (let day = 0; first + day * DAY <= now; day++) {
      const seconds = RECORDED[(day + 3) % 7]!;
      for (const [n, second] of seconds.entries()) {
        for (let twice = 0; twice < (n % 5 === 0 ? 2 : 1); twice++) {
          const created = first + day * DAY + second * 1000;
          if (created > now) break;
          const ended = created + 10 * 60_000;
          const done = ended <= now;
          // As long as GitHub's: 11 digits, and 12 for a job.
          const id = 41_700_000_000 + day * 1_000 + n * 2 + twice;
          runs.push({
            ...run(id, ".github/workflows/ci.yml", 0),
            status: done ? "completed" : "in_progress",
            created_at: iso(created),
            updated_at: iso(done ? ended : created),
          });
          if (n % 5 === 4) continue;
          jobs[id] = [
            {
              ...job(id * 10, EIGHT, 0, null),
              started_at: iso(created),
              completed_at: done ? iso(ended) : null,
              conclusion: done ? "success" : null,
            },
          ];
        }
      }
    }
    return { runs, jobs };
  }

  // Every run due read, every day listed, nothing owed.
  const whole = (lines: string[]) =>
    lines.filter((line) =>
      /^(Read the jobs of|Stopped short|One day's|\d+ days'|Run \d+ .* is (owed|gone))/.test(line),
    );
  const decide = (now: number, restored: Snapshot, github: GitHub, until: number) =>
    readAndPlan({
      restored,
      now,
      saved: now,
      line: 17_150,
      checks: [DEEP],
      runUrl: RUN_URL,
      runId: RUN_ID,
      runAttempt: 1,
      github,
      timeoutOf: TEN,
      until,
      reserve: RESERVE,
    });

  it("lists 64 days and reads 6 hours of runs in 514 calls and 108 s, its listing inside the reserve", async () => {
    const before = AT - 6 * HOUR;
    vi.useFakeTimers({ now: before });
    const earlier = world({ active: { "deep.yml": true }, ...records(before) });
    const read = await by(1, decide(before, snapshot(), earlier.github, before + HOUR));
    expect(whole(read.lines)).toEqual([
      expect.stringMatching(/^Read the jobs of (\d+) of \1 runs due/),
    ]);

    vi.setSystemTime(AT);
    const { github, calls } = world({ active: { "deep.yml": true }, ...records(AT), seconds: 2.4 });
    const timed = decide(AT, read.snapshot, github, AT + 300_000).then((decided) => ({
      decided,
      seconds: (Date.now() - AT) / 1000,
    }));
    const { decided, seconds } = await by(300, timed);

    const pages = calls.filter((path) => path.startsWith("actions/runs?created=")).length;
    const jobs = calls.filter((path) => /^actions\/runs\/\d+\/jobs/.test(path)).length;
    expect(whole(decided.lines)).toEqual([
      expect.stringMatching(/^Read the jobs of (\d+) of \1 runs due/),
    ]);
    expect({ pages, jobs, calls: calls.length, seconds }).toEqual({
      pages: 368,
      jobs: 145,
      calls: 514,
      seconds: 108,
    });
    // Past the reserve's check: the listing, or 16 calls in flight, each asked twice when it
    // fails; then 2 per check and the failure alert's few reads.
    expect(2 * pages + 2 * 2 + 10).toBeLessThan(RESERVE);
    // The snapshot the cache keeps, at its largest, the month's last run: 59 KB in zstd, as
    // actions/cache saves it.
    const size = JSON.stringify(decided.snapshot).length;
    expect({
      seen: decided.snapshot.seen.length,
      jobs: decided.snapshot.jobs.length,
      size,
    }).toEqual({
      seen: 6_338,
      jobs: 5_288,
      size: 845_294,
    });
  });

  // #837's ninth review, finding 6: one slow setup step cut the read short, and nothing showed
  // the next run could read what it missed. The most a run must read is two windows of runs, when the
  // run before it read nothing. Even with every step before it at its timeout, the read has
  // twice the time that takes, and asks for the runs the run before missed first.
  it("reads the busiest 12 hours after a run that read nothing, oldest first, in under half its time with every step before it at its timeout", async () => {
    vi.useFakeTimers({ now: AT });
    const { runs, jobs } = records(AT);
    // What the run before last read: every run GitHub last updated 12 hours or more ago.
    const seen = runs
      .map((one) => ({ id: one.id, updated: Date.parse(one.updated_at), ended: true }))
      .filter((one) => one.updated <= AT - 12 * HOUR);
    const missed = runs.filter((one) => {
      const updated = Date.parse(one.updated_at);
      return updated > AT - 12 * HOUR && updated <= AT - 6 * HOUR;
    });
    const { github, calls } = world({ active: {}, runs, jobs, seconds: 2.4 });
    const budget = READ_SECONDS - readStarts(2, BEFORE);
    const timed = read({ ...EMPTY, seen }, AT, github, TEN, NEVER, AT + budget * 1000).then(
      (found) => ({ found, seconds: (Date.now() - AT) / 1000 }),
    );
    const { found, seconds } = await by(budget, timed);

    expect(found).toMatchObject({ complete: true, done: 462, due: 462, stopped: null });
    expect({ missed: missed.length, seconds, budget }).toEqual({
      missed: 317,
      seconds: 151.2,
      budget: 365,
    });
    expect(2 * seconds).toBeLessThanOrEqual(budget);
    const asked = calls
      .filter((path) => /^actions\/runs\/\d+\/jobs/.test(path))
      .map((path) => Number(path.match(/\d+/)![0]));
    expect(asked.slice(0, missed.length).toSorted()).toEqual(
      missed.map((one) => one.id).toSorted(),
    );
  });
});

// The ready-PR pushes of Nov 24-30, 2026 that would run each check, as the CI bar plan
// estimates them (`~/ci-bar/tools/paths-receipt-count.sh`), and each run's pool minutes in its
// trial: deep on 8 vCPU, every-word from the saved copy on 2.
const PUSHES = JSON.parse(
  readFileSync(join(ROOT, "test/fixtures/optional-check-pushes-nov-24-30.json"), "utf8"),
) as Record<string, string[]>;
const RUN_POOL: Record<string, number> = { deep: 12, "every-word": 2.07 };

// #837's tenth review, finding 1: with one guard run missed on a busy last day, deep ran 6
// hours more and the month passed 17,500. The eleventh review, finding 1: taking off the 6
// hours the forecast counts at a week's average let a quiet week's month reach 17,525. The
// twelfth review, finding 1: a deep run started while the stopping run read, before its
// switch, and the month reached 17,509.50.
describe("the line", () => {
  it("keeps back each check's busiest 12 hours, plus the stopping run's time, at 1.2 times, in full", () => {
    const window = 12 * HOUR + worstSeconds(2, BEFORE, AFTER) * 1000;
    const busiest = (times: number[]) =>
      Math.max(
        ...times.map((start) => times.filter((at) => at >= start && at < start + window).length),
      );
    const counts = Object.fromEntries(
      Object.entries(PUSHES).map(([name, pushes]) => [name, busiest(pushes.map(Date.parse))]),
    );
    const late = Object.entries(counts).reduce(
      (sum, [name, runs]) => sum + 1.2 * RUN_POOL[name]! * runs,
      0,
    );
    expect(counts).toEqual({ deep: 40, "every-word": 44 });
    // 1.2 x 12 x 40 + 1.2 x 2.07 x 44 = 576 + 109.296.
    expect(late).toBeCloseTo(685.296, 6);
    expect(Math.ceil(late)).toBe(686);
    expect(LINE).toBe(16_814);
    expect(LINE).toBe(17_500 - Math.ceil(late));
  });
});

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

// GitHub's record of the job that files an event, in the run that sent it.
const fileJob = (title: string, conclusion: string | null): GitHubJob => ({
  id: 1,
  name: `Tell Linear (${title}) / File it in Linear`,
  run_attempt: 1,
  labels: ["ubuntu-24.04"],
  runner_name: "GitHub Actions 1",
  started_at: new Date(NOW).toISOString(),
  completed_at: new Date(NOW + 60_000).toISOString(),
  conclusion,
});

describe("events", () => {
  const first = planned({ line: 0 }).snapshot;
  const [deep, everyWord] = titles({ snapshot: first }) as [string, string];

  it("records the run that sends them", () => {
    expect(first.sent).toBe(RUN_ID);
    expect(planned({}).snapshot.sent).toBeNull();
  });

  it("sends each event until a run's job for it succeeds, then no more", () => {
    // Run 9 filed deep's event; every-word's job failed and its next try was cancelled.
    const next = prepared({
      restored: { ...first, changes: [] },
      states: states(false, false),
      sentJobs: { found: [fileJob(deep, "success"), fileJob(everyWord, "failure")], failed: [] },
    });
    expect(titles(next)).toEqual([everyWord]);
    expect(next.lines).toEqual([
      `Told Linear in run 9: ${deep}.`,
      `Sending again, as run 9's job for it ended failure: ${everyWord}.`,
    ]);
    for (const conclusion of ["cancelled", "skipped", null]) {
      const again = prepared({
        restored: first,
        sentJobs: { found: [fileJob(everyWord, conclusion)], failed: [] },
      });
      expect(titles(again)).toEqual([deep, everyWord]);
    }
  });

  // #837's sixth review: an earlier attempt that failed, listed first, hid the one that
  // succeeded, and the event was sent again.
  it("counts an event told when any attempt of its job succeeded", () => {
    // Filed on the second attempt, and the whole run re-run after it failed again.
    const retried = { ...fileJob(deep, "success"), id: 2, run_attempt: 2 };
    const rerun = { ...fileJob(deep, "failure"), id: 3, run_attempt: 3 };
    const next = prepared({
      restored: { ...first, changes: [] },
      states: states(false, false),
      sentJobs: { found: [fileJob(deep, "failure"), retried, rerun], failed: [] },
    });
    expect(titles(next)).toEqual([everyWord]);
    expect(next.lines).toContain(`Told Linear in run 9: ${deep}.`);
  });

  it("keeps an event no job filed however long that takes", () => {
    // Linear's key was rejected for a week and more: still sent on Dec 28.
    const unfiled = { ...first, changes: [] };
    const late = planned({ restored: unfiled, states: states(false, false), now: NOW + 8 * DAY });
    expect(titles(late)).toEqual([deep, everyWord]);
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

  const JANUARY = Date.parse("2027-01-01T00:17:00Z");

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

  // A run cancelled once it saved every-word off, then deep off, before turning either off.
  const cancelled = planned({ line: 0 }).snapshot;

  it("drops a stop saved last month that never took effect, and its issue", () => {
    const decided = prepared({ restored: cancelled, states: states(true, true), now: JANUARY });
    expect(decided.snapshot).toMatchObject({ month: "2027-01", off: [], changes: [], events: [] });
    expect(decided.lines).toEqual([
      "deep: its stop of Dec 20, 2026 never took effect; dropped, and its issue with it.",
      "every-word: its stop of Dec 20, 2026 never took effect; dropped, and its issue with it.",
    ]);
  });

  // Finding 2 of #837's fourth review.
  it("keeps an untold issue from an earlier month when it drops a stop of the same workflow that never took effect", () => {
    // November: deep goes off, and its issue isn't told yet. Dec 1 turns it back on.
    const nov20 = Date.parse("2026-11-20T12:00:00Z");
    const restored = snapshot({ month: "2026-11" });
    const november = planned({ restored, now: nov20, line: 0, checks: [DEEP] });
    const dec1 = Date.parse("2026-12-01T00:17:00Z");
    const back = { ...november.snapshot, changes: [] };
    const december = prepared({ restored: back, states: states(false, true), now: dec1 });
    expect(turns(december)).toEqual(["deep on"]);
    // Dec 20: deep's stop is saved, and the run is stopped before making it.
    const on = { ...december.snapshot, changes: [] };
    const stopped = planned({ restored: on, line: 0, checks: [DEEP] });
    expect(titles(stopped)).toEqual([
      "Budget guard: deep off until Dec 1, 2026",
      "Budget guard: deep off until Jan 1, 2027",
    ]);

    const january = prepared({ restored: stopped.snapshot, now: JANUARY });
    expect(turns(january)).toEqual([]);
    expect(titles(january)).toEqual(["Budget guard: deep off until Dec 1, 2026"]);
  });

  it("turns back on only the stops that took effect, and keeps their issues", () => {
    // every-word's stop was made; the run was stopped before deep's.
    const decided = prepared({ restored: cancelled, states: states(true, false), now: JANUARY });
    expect(turns(decided)).toEqual(["every-word on"]);
    expect(titles(decided)).toEqual(["Budget guard: every-word off until Jan 1, 2027"]);
  });

  it("turns stops made but not yet cleared back on the highest priority first", () => {
    // Both stops were made, and the run stopped before saving that. Listed every-word first,
    // they still come back deep first.
    const restored = { ...cancelled, off: cancelled.off.toReversed() };
    const decided = prepared({ restored, states: states(false, false), now: JANUARY });
    expect(turns(decided)).toEqual(["deep on", "every-word on"]);
    expect(titles(decided)).toEqual(titles({ snapshot: cancelled }));
  });

  it("with no snapshot, turns every check off, the lowest priority first, and files it", () => {
    const decided = prepared({ restored: null, states: states(true, true) });
    expect(decided.snapshot.rebuilding).toBe(NOW);
    expect(turns(decided)).toEqual(["every-word off", "deep off"]);
    expect(titles(decided)).toEqual([
      "Budget guard: snapshot lost on Dec 20, 2026, deep and every-word off while it reads December 2026 again",
    ]);
  });
});

// #837's seventh review, finding 2: a cache entry the restore couldn't use, listed in GitHub's
// cache, failed the job red on every run, as each restore took the same entry again. A restore
// that leaves no snapshot the guard can use now counts as lost.
describe("a restore that leaves no snapshot it can use", () => {
  const file = join(ROOT, ".budget-guard/snapshot.json");
  let kept: string | null = null;
  let bin = "";
  beforeEach(() => {
    kept = existsSync(file) ? readFileSync(file, "utf8") : null;
    bin = mkdtempSync(join(tmpdir(), "budget-guard-"));
    writeFileSync(join(bin, "gh"), '#!/bin/sh\necho "refused: $3" >&2\nexit 1\n');
    chmodSync(join(bin, "gh"), 0o755);
  });
  afterEach(() => {
    rmSync(bin, { recursive: true });
    if (kept === null) rmSync(dirname(file), { recursive: true, force: true });
    else writeFileSync(file, kept);
  });

  // The prepare step as the workflow runs it after the restore, at `now`, with a gh that
  // refuses every call and nowhere to write the step's outputs.
  const prepareStep = (now: number) =>
    spawnSync(
      process.execPath,
      [join(ROOT, "node_modules/tsx/dist/cli.mjs"), "src/tools/budget-guard.ts", "prepare"],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_OUTPUT: undefined,
          GITHUB_STEP_SUMMARY: undefined,
          PATH: `${bin}${delimiter}${process.env.PATH}`,
          GUARD_NOW: new Date(now).toISOString(),
        },
      },
    );

  it.each([
    ["cut short", '{"version":5,"month":"2026-12","rebuil'],
    ["of an older version", JSON.stringify({ ...snapshot(), version: 4 })],
  ])(
    "reads the month again from a snapshot %s, and the next run goes on from the rebuild's",
    (_, text) => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
      const first = prepareStep(NOW);
      expect(first.stderr).toBe("");
      expect(first.status).toBe(0);
      expect(first.stdout).toContain("The snapshot restored can't be used, so it counts as lost:");
      expect(first.stdout).toContain(
        "No snapshot: reading the month again, every check off meanwhile.",
      );
      const rebuilt = JSON.parse(readFileSync(file, "utf8")) as Snapshot;
      expect(rebuilt).toMatchObject({ version: 5, rebuilding: NOW });

      // The rebuild's save is the newest key, which the next restore takes.
      const next = prepareStep(NOW + 6 * HOUR);
      expect(next.status).toBe(0);
      expect(next.stdout).not.toContain("counts as lost");
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(rebuilt);
    },
    30_000,
  );
});

describe("a lost snapshot", () => {
  const lost = prepared({ restored: null, states: states(true, false) }).snapshot;
  const rebuilding = { ...lost, changes: [] };

  it("keeps every check off while the read stops short: one found on goes off, and none comes back on", () => {
    const decided = planned({
      restored: rebuilding,
      reading: PARTIAL,
      states: states(false, true),
    });
    expect(decided.snapshot.rebuilding).toBe(NOW);
    expect(turns(decided)).toEqual(["every-word off"]);
    expect(decided.lines).toContain(
      "Still reading the month again: every check stays off. Turning off every-word, found on.",
    );
  });

  // #837's ninth review, finding 4: a check registered after the snapshot was lost was left on.
  it("turns off a check registered since the snapshot was lost, while the read stops short", () => {
    const deepOnly = prepared({ restored: null, states: states(true, true), checks: [DEEP] });
    expect(turns(deepOnly)).toEqual(["deep off"]);
    const decided = planned({
      restored: { ...deepOnly.snapshot, changes: [] },
      reading: PARTIAL,
      states: states(false, true),
    });
    expect(turns(decided)).toEqual(["every-word off"]);
    expect(titles(decided)).toEqual([
      "Budget guard: snapshot lost on Dec 20, 2026, deep off while it reads December 2026 again",
      "Budget guard: snapshot lost on Dec 20, 2026, every-word off in run 9 attempt 1 while it reads December 2026 again",
    ]);
  });

  // #837's tenth review, finding 4: deep, registered after a snapshot lost with no check
  // listed, went off with no issue.
  it("files a check registered since the snapshot was lost when it turns it off", async () => {
    const empty = prepared({ restored: null, checks: [] });
    expect(titles(empty)).toEqual([]);
    const decided = planned({
      restored: { ...empty.snapshot, changes: [] },
      reading: PARTIAL,
      states: states(true, false),
      checks: [DEEP],
    });
    const { github } = world({ active: { "deep.yml": true } });
    const applied = await applyChanges(decided.snapshot, github, [DEEP], SAVED);
    expect(applied.lines).toEqual(["Turned deep off."]);
    expect(titles(applied)).toEqual([
      "Budget guard: snapshot lost on Dec 20, 2026, deep off in run 9 attempt 1 while it reads December 2026 again",
    ]);
  });

  // #837's eleventh review, finding 2: deep, turned off twice in one rebuild and turned back on
  // by hand in between, took the first stop's title again, and the alert, which files a title
  // once, filed nothing for the second.
  it("files each stop a rebuild makes under its own title", () => {
    const told = { ...rebuilding, events: [] };
    const first = planned({ restored: told, reading: PARTIAL, states: states(true, false) });
    const again = { ...first.snapshot, changes: [], events: [] };
    const second = planned({
      restored: again,
      reading: PARTIAL,
      states: states(true, false),
      runId: 10,
    });
    expect([...titles(first), ...titles(second)]).toEqual([
      "Budget guard: snapshot lost on Dec 20, 2026, deep off in run 9 attempt 1 while it reads December 2026 again",
      "Budget guard: snapshot lost on Dec 20, 2026, deep off in run 10 attempt 1 while it reads December 2026 again",
    ]);
    expect(titles({ snapshot: lost })).toEqual([
      "Budget guard: snapshot lost on Dec 20, 2026, deep off while it reads December 2026 again",
    ]);
  });

  // #837's twelfth review, finding 2: attempt 1 of a run turned deep off and filed it. Someone
  // turned deep back on, and attempt 2 of that run turned it off again under the same title,
  // so the alert filed nothing for the second stop.
  it("files a stop on another attempt of a run again, and each stop's resends once", async () => {
    const filed: string[] = [];
    // Linear as the alert sees it: an issue for each title filed, found by that exact title.
    const send = async (query: string, variables: Record<string, unknown>) => {
      if (query.includes("issueCreate(")) {
        filed.push((variables.input as { title: string }).title);
        return {
          issueCreate: { success: true, issue: { id: "i", identifier: "LCB-1", url: "u" } },
        };
      }
      const nodes = filed
        .filter((title) => title === variables.title)
        .map(() => ({
          id: "i",
          identifier: "LCB-1",
          url: "u",
          createdAt: "",
          state: { type: "triage" },
        }));
      return { issues: { nodes } };
    };
    const tell = async (decided: { snapshot: Snapshot }) => {
      for (const event of decided.snapshot.events) await fileEvent(event, send);
    };

    const told = { ...rebuilding, events: [] };
    const first = planned({ restored: told, reading: PARTIAL, states: states(true, false) });
    await tell(first);
    // Deep turned back on by hand, then attempt 2 before attempt 1's event was known told.
    const second = planned({
      restored: { ...first.snapshot, changes: [] },
      reading: PARTIAL,
      states: states(true, false),
      runAttempt: 2,
    });
    await tell(second);
    // The next run finds deep off and sends both again.
    const third = planned({
      restored: { ...second.snapshot, changes: [] },
      reading: PARTIAL,
      states: states(false, false),
      runId: 10,
    });
    await tell(third);

    expect(titles(third)).toEqual(titles(second));
    expect(filed).toEqual([
      "Budget guard: snapshot lost on Dec 20, 2026, deep off in run 9 attempt 1 while it reads December 2026 again",
      "Budget guard: snapshot lost on Dec 20, 2026, deep off in run 9 attempt 2 while it reads December 2026 again",
    ]);
  });

  // Finding 1 of #837's fourth review.
  it("keeps every check off while a run is owed, however much else it read", async () => {
    const runs = [run(2, "a", 3), run(3, "a", 2)];
    const refuse = { 2: BAD_GATEWAY };
    const first = await read(EMPTY, NOW, source(runs, {}, refuse), TEN, NEVER);
    const second = await read(first, NOW, source(runs, {}, refuse), TEN, NEVER);
    const decided = planned({
      restored: rebuilding,
      reading: second,
      states: states(false, false),
    });
    expect(turns(decided)).toEqual([]);
    expect(decided.snapshot.rebuilding).toBe(NOW);
    expect(second).toMatchObject({ complete: false, stopped: null, owed: [{ id: 2 }] });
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
  // GitHub, with the runs each dispatch makes. A dispatch's run shows up `lag` dispatches
  // later, or at once.
  function stand(lag = 0) {
    const runs: { workflow: string; sha: string; created: number }[] = [];
    const coming: typeof runs = [];
    let clock = SAVED;
    const dispatched: string[] = [];
    const heads: Record<string, string> = { a: "aaaaaaaaaa", b: "bbbbbbbbbb", c: "cccccccccc" };
    const github: Pick<GitHub, "ranSince" | "dispatch"> & { stopAfter: number } = {
      stopAfter: Infinity,
      ranSince: async (workflow, sha, since) => ({
        value: runs.some(
          (found) => found.workflow === workflow && found.sha === sha && found.created >= since,
        ),
      }),
      dispatch: async (workflow, ref) => {
        if (dispatched.length >= github.stopAfter) throw new Error("run stopped");
        clock += 1_000;
        dispatched.push(ref);
        coming.push({ workflow, sha: heads[ref] ?? heads.a!, created: clock });
        runs.push(...coming.splice(0, coming.length - lag));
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

  it("dispatches a head when whether it ran can't be read", async () => {
    const dispatched: string[] = [];
    const github = {
      ranSince: async () => ({ failed: said(THROTTLED) }),
      dispatch: async (_: string, ref: string) => {
        dispatched.push(ref);
      },
    };
    const heads = [{ ref: "a", sha: "aaaaaaaaaa" }];
    const lines = await dispatchMissing(DEEP.workflow, heads, SAVED, github);
    expect(dispatched).toEqual(["a"]);
    expect(lines).toEqual([
      `Dispatched deep.yml on a (aaaaaaaa), as whether it had run couldn't be read (${said(THROTTLED)}).`,
    ]);
  });

  // GitHub lists a dispatch's run a moment after the dispatch.
  it("dispatches a commit two heads share once", async () => {
    const { github, dispatched } = stand(1);
    const heads = [
      { ref: "a", sha: "aaaaaaaaaa" },
      { ref: "a-again", sha: "aaaaaaaaaa" },
    ];
    await dispatchMissing(DEEP.workflow, heads, SAVED, github);
    expect(dispatched).toEqual(["a"]);
  });

  it("finds a run GitHub made in the second the change was saved", async () => {
    const saved = Date.parse("2026-12-01T06:36:58.350Z");
    const runs: { sha: string; created: number }[] = [];
    const dispatched: string[] = [];
    // GitHub records a run's creation in whole seconds and compares `created` at the
    // precision it's given.
    const call = async (path: string, method?: string, fields: Record<string, string> = {}) => {
      if (method === "POST") {
        dispatched.push(fields.ref!);
        runs.push({ sha: "aaaaaaaaaa", created: Date.parse("2026-12-01T06:36:58Z") });
        return null;
      }
      const query = new URL(path, "https://api.github.com/").searchParams;
      const since = Date.parse(query.get("created")!.replace(/^>=/, ""));
      const sha = query.get("head_sha");
      return {
        total_count: runs.filter((found) => found.sha === sha && found.created >= since).length,
      };
    };
    const heads = [{ ref: "a", sha: "aaaaaaaaaa" }];
    await dispatchMissing(DEEP.workflow, heads, saved, gitHub(call));
    await dispatchMissing(DEEP.workflow, heads, saved, gitHub(call));
    expect(dispatched).toEqual(["a"]);
  });
});

// Plan item 9: a guard that stops running fails the nightly, which files it.
describe("the nightly's check that the guard still runs", () => {
  const at = "2026-12-20T06:17:30.000Z";
  const newest = { key: "guard-2026-12-46600000000-1-final", created_at: at };
  const saved = Date.parse(at);

  it("passes while main's newest snapshot is at most 12 hours old", () => {
    expect(stale(newest, saved + 11 * HOUR + 59 * 60_000)).toBeNull();
  });

  // #837's ninth review, finding 5: one failed call to the cache list failed the nightly.
  it("asks main's cache list once more when a call fails", async () => {
    const asked: string[] = [];
    const refuse = failsOnce(() => true);
    const ask = async (path: string) => {
      asked.push(path);
      const refused = refuse(path);
      if (refused) throw refused;
      return { actions_caches: [newest] };
    };
    const found = await newestSnapshot(ask);
    expect(asked).toHaveLength(2);
    expect(stale(found, saved + HOUR)).toBeNull();
  });

  // #837's tenth review, finding 7: one 429 failed the nightly as if the guard had stopped.
  it("says it couldn't read the cache list, asked once, when GitHub answers 429", () => {
    const bin = mkdtempSync(join(tmpdir(), "budget-guard-"));
    const asked = join(bin, "asked");
    writeFileSync(
      join(bin, "gh"),
      `#!/bin/sh\necho "$3" >> "${asked}"\nprintf 'HTTP/2.0 429 Too Many Requests\\r\\n\\r\\n{}'\necho "gh: Too Many Requests (HTTP 429)" >&2\nexit 1\n`,
    );
    chmodSync(join(bin, "gh"), 0o755);
    const age = spawnSync(
      process.execPath,
      [join(ROOT, "node_modules/tsx/dist/cli.mjs"), "src/tools/budget-guard.ts", "age"],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
      },
    );
    const calls = readFileSync(asked, "utf8").trim().split("\n");
    rmSync(bin, { recursive: true });
    expect(age.status).toBe(1);
    expect(age.stdout).toBe(
      "::error::Couldn't read main's cache list, so the guard's age is unknown: gh: Too Many Requests (HTTP 429)\n",
    );
    expect(calls).toHaveLength(1);
  }, 30_000);

  it("fails when main's newest snapshot is over 12 hours old, or there is none", () => {
    expect(stale(newest, saved + 12 * HOUR + 60_000)).toBe(
      `The budget guard's newest snapshot, ${newest.key}, was saved at ${at}, over 12 hours ago: the guard has stopped running.`,
    );
    expect(stale(undefined, saved)).toBe(
      "No budget guard snapshot in main's cache: no key starts with guard-.",
    );
  });
});

describe("timeouts", () => {
  const timeoutOf = timeouts(".github/workflows");

  it("reads a job's timeout-minutes by the name GitHub gives it", () => {
    expect(timeoutOf(".github/workflows/ci.yml", "CI")).toBe(10);
    expect(timeoutOf(".github/workflows/ci.yml", "Tree check")).toBe(5);
  });

  // GitHub lists the nightly's full CI job, which nightly.yml runs by calling ci.yml, as
  // `CI / CI`.
  it("reads a called workflow's job as `<caller> / <called>`", () => {
    expect(timeoutOf(".github/workflows/nightly.yml", "CI / CI")).toBe(10);
    expect(timeoutOf(".github/workflows/nightly.yml", "PGlite")).toBe(7);
  });

  it("takes the longest of a workflow and those it calls for a job it can't name, and the longest of all for a workflow not here", () => {
    expect(timeoutOf(".github/workflows/ci.yml", "arm 2v")).toBe(10);
    expect(timeoutOf(".github/workflows/nightly.yml", "CI / arm 2v")).toBe(10);
    expect(timeoutOf(".github/workflows/gone.yml", "x")).toBe(21);
  });
});

describe("the workflow", () => {
  type Job = {
    name?: string;
    "timeout-minutes"?: number;
    permissions?: object;
    outputs?: Record<string, string>;
    steps?: WorkflowStep[];
    strategy?: Record<string, unknown>;
  };
  const read = (file: string) =>
    parse(readFileSync(`.github/workflows/${file}`, "utf8")) as {
      on: Record<string, unknown>;
      permissions: object;
      concurrency: { group: string; "cancel-in-progress": boolean };
      jobs: Record<string, Job>;
    };
  const workflow = read("budget-guard.yml");
  const steps = workflow.jobs.guard!.steps!;

  // budget-guard.ts's worstSeconds: every call at its full limit, catch-up to its deadline
  // whatever the heads, every action step at its timeout, with deep and every-word guarded,
  // and a minute to spare. "A job whose every call takes just under CALL_SECONDS" holds it to
  // the real calls.
  it("fits its longest run inside its timeout", () => {
    expect({ before: BEFORE, after: AFTER }).toEqual({ before: 420, after: 240 });
    expect(worstSeconds(2, BEFORE, AFTER)).toBeLessThanOrEqual(
      workflow.jobs.guard!["timeout-minutes"]! * 60 - 60,
    );
  });

  // #837's sixth review, finding 2. GitHub takes a step's timeout-minutes in whole minutes and
  // reads a fraction as 0, no limit (actions/runner's ConvertToStepTimeout).
  it("stops each action step and the install at a whole minute, and a cache download inside it", () => {
    const waiting = steps.filter((step) => step.uses || step.run?.startsWith("bun install"));
    const limits = waiting.map((step) => `${step.name}: ${step["timeout-minutes"]}`);
    expect(limits).toEqual(waiting.map((step) => `${step.name}: 1`));
    expect(waiting.filter((step) => step.uses?.startsWith("actions/cache/"))).toHaveLength(7);
    const download = Number(GUARD_JOB.env.SEGMENT_DOWNLOAD_TIMEOUT_MINS) * 60;
    expect(download).toBeGreaterThan(0);
    expect(download).toBeLessThan(RESTORE_SECONDS);
  });

  // #837's seventh review, finding 2. A restore that runs out its minute goes on to prepare,
  // which reads the month again, rather than failing the job and leaving the next run the same
  // entry. The rebuild's key names its run, and the restore takes the newest key by prefix.
  it("goes on to prepare from a restore that fails or runs out its minute", () => {
    const restore = steps.find((step) => step.name === "Restore the snapshot")!;
    expect(restore).toMatchObject({
      "timeout-minutes": 1,
      "continue-on-error": true,
      with: {
        key: "${{ steps.keys.outputs.key }}-final",
        "restore-keys":
          "guard-${{ steps.keys.outputs.month }}-\nguard-${{ steps.keys.outputs.previous }}-\n",
      },
    });
    expect(steps.find((step) => step.id === "keys")).toMatchObject({
      run: "npx tsx src/tools/budget-guard.ts keys",
    });
  });

  // GitHub runs a scheduled workflow, and one a repository_dispatch starts, on the default
  // branch. A run by hand could pick any branch, change main's workflows from there and keep
  // its snapshot in that branch's cache, and a guard on github.ref can't stop it: GitHub
  // compares strings ignoring case.
  it("starts only from its schedule and the budget-guard-due dispatch", () => {
    expect(workflow.on).toEqual({
      schedule: [{ cron: "17 */6 * * *" }],
      repository_dispatch: { types: ["budget-guard-due"] },
    });
  });

  it("takes nothing from the event that started it", () => {
    expect(readFileSync(".github/workflows/budget-guard.yml", "utf8")).not.toMatch(
      /github\.event\b|client_payload/,
    );
    const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"))!;
    expect(checkout.with).toEqual({ "persist-credentials": false });
  });

  it("turns workflows off and on with actions: write and reads source, nothing more", () => {
    expect(workflow.permissions).toEqual({});
    expect(workflow.jobs.guard!.permissions).toEqual({ actions: "write", contents: "read" });
  });

  it("runs one at a time and never cancels a run in progress", () => {
    expect(workflow.concurrency).toEqual({
      group: "${{ github.workflow }}",
      "cancel-in-progress": false,
    });
  });

  // test/nightly-workflow.test.ts checks that every workflow looks up each cache entry it
  // saves, and fails unless it finds that key itself. Here: each decision is saved and
  // looked up before its changes are made. A step missing, moved or run on another condition
  // changes this list.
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
      const exact = step.if?.match(/^steps\.([\w-]+)\.outcome == 'success' && /)?.[1];
      if (exact) return [`exact ${exact}`];
      return [];
    });
    const prepared = " if steps.prepare.outputs.changes == 'true'";
    const planned = " if steps.plan.outputs.changes == 'true'";
    expect(kinds).toEqual([
      "clock",
      "keys",
      `restore ${key}-final`,
      "prepare",
      `save ${key}-pending-1${prepared}`,
      `check ${key}-pending-1${prepared}`,
      "exact saved-1",
      `apply${prepared}`,
      "plan",
      `save ${key}-pending-2${planned}`,
      `check ${key}-pending-2${planned}`,
      "exact saved-2",
      "apply",
      `save ${key}-final`,
      `check ${key}-final`,
      "exact saved-final",
    ]);
  });

  // A lookup of a key also takes a longer key that starts with it.
  it("saves under keys none of which starts with another", () => {
    const saved = steps
      .filter((step) => step.uses?.startsWith("actions/cache/save@"))
      .map((step) => String(step.with?.key));
    const prefixes = saved.flatMap((a) => saved.filter((b) => b !== a && b.startsWith(a)));
    expect(saved).toHaveLength(3);
    expect(prefixes).toEqual([]);
  });

  // The last apply can drop a stop someone made by hand, and its issue with it.
  it("takes the events to send from the last apply, which runs every time", () => {
    const last = steps.findLast((step) => step.run?.includes("budget-guard.ts apply"))!;
    expect(last).toMatchObject({ id: "apply" });
    expect(last.if).toBeUndefined();
    expect(workflow.jobs.guard!.outputs).toEqual({ events: "${{ steps.apply.outputs.events }}" });
  });

  // The next run finds whether an event got through by its job's name: this job's, then the
  // failure alert's job that files it.
  it("names each event's job as the next run looks for it, and lets one fail without stopping the rest", () => {
    const tell = workflow.jobs.tell!;
    expect(tell.name).toBe("Tell Linear (${{ matrix.event.title }})");
    expect(tell.strategy?.["fail-fast"]).toBe(false);
    expect(read("ci-failure-alert.yml").jobs.file!.name).toBe("File it in Linear");
  });
});
