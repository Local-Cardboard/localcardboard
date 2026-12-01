import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Bill, report, type RunWithJobs, toRecords } from "../src/tools/ci-usage";

const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// Fixture times are seconds after 10:00 UTC on Nov 25, 2026, inside the one-day window.
const BASE = Date.parse("2026-11-25T10:00:00Z");
const at = (seconds: number) => new Date(BASE + seconds * 1000).toISOString().replace(".000Z", "Z");
const WINDOW = { from: Date.parse("2026-11-25T00:00:00Z"), to: Date.parse("2026-11-26T00:00:00Z") };
const NOW = Date.parse("2026-12-11T00:00:00Z");
const NO_BILL: Bill = { month: { jobs: 0, pool: 0 }, storage: null, window: null };

// One job as GitHub lists it: a null end is a job still queued or running.
type FakeJob = {
  name?: string;
  label?: string;
  runner?: string;
  attempt?: number;
  start: number | null;
  end: number | null;
  conclusion?: string;
};

let ids = 1;

// One workflow run as GitHub lists it, with every attempt's jobs.
function fakeRun(fields: {
  workflow?: string;
  event?: string;
  sha: string;
  branch?: string;
  created: number;
  jobs: FakeJob[];
}): RunWithJobs {
  const id = ids++;
  return {
    id,
    path: `.github/workflows/${fields.workflow ?? "ci.yml"}`,
    event: fields.event ?? "pull_request",
    head_sha: fields.sha,
    head_branch: fields.branch ?? `t3/${fields.sha}`,
    created_at: at(fields.created),
    html_url: `https://github.com/Local-Cardboard/localcardboard/actions/runs/${id}`,
    jobs: fields.jobs.map((job) => ({
      name: job.name ?? "CI",
      run_attempt: job.attempt ?? 1,
      labels: [job.label ?? "blacksmith-2vcpu-ubuntu-2404"],
      runner_name: job.runner ?? "blacksmith-2vcpu-ubuntu-2404-abc",
      started_at: job.start === null ? null : at(job.start),
      completed_at: job.end === null ? null : at(job.end),
      conclusion: job.end === null ? null : (job.conclusion ?? "success"),
    })),
  };
}

// A push to a ready PR whose CI job ran from 10 s after GitHub created the run to `end`.
const ciPush = (sha: string, created: number, end: number) =>
  fakeRun({ sha, created, jobs: [{ start: created + 10, end }] });

function reportOf(
  runs: RunWithJobs[],
  options: { now?: number; check?: boolean; bill?: Bill | { error: string } } = {},
) {
  return report({
    ...toRecords(runs),
    window: WINDOW,
    now: options.now ?? NOW,
    check: options.check ?? false,
    bill: options.bill ?? NO_BILL,
  });
}

const line = (printed: string[], start: string) => printed.find((found) => found.startsWith(start));

describe("ci:usage's figures", () => {
  it("times a push from GitHub creating its CI run to the end of the last job it started, in any workflow", () => {
    const ci = ciPush("aaa", 0, 150);
    const runs = [
      ci,
      fakeRun({
        workflow: "transitions-agent.yml",
        sha: "aaa",
        created: 1,
        jobs: [{ name: "Motion score", label: "ubuntu-24.04", start: 3, end: 20 }],
      }),
      fakeRun({
        workflow: "every-word.yml",
        sha: "aaa",
        created: 1,
        jobs: [{ name: "Every word", label: "ubuntu-24.04", start: 260, end: 513 }],
      }),
    ];

    const { lines: printed } = reportOf(runs);

    expect(printed.slice(0, 7)).toEqual([
      "Nov 25 to Nov 25, 2026, UTC",
      "Pushes to ready PRs: 1 answered, 0 cancelled by a newer push, 0 still running",
      "Time to every answer: p90 513 s, p50 513 s (bar: p90 under 240 s, none over 300 s)",
      "Over 300 s: 1",
      `  513 s  Every word  ${ci.html_url}`,
      "Pushes that ran deep: 0 runs",
      "Pushes that ran every-word: 1, p90 513 s, 1 over 300 s",
    ]);
  });

  it("takes the nearest-rank p90 and p50 over the window's pushes, and leaves out pushes outside it", () => {
    const runs = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000].map((took, index) =>
      ciPush(`p${index}`, index * 2000, index * 2000 + took),
    );
    runs.push(ciPush("yesterday", -11 * 3600, -11 * 3600 + 5000));

    const { lines: printed } = reportOf(runs);

    expect(line(printed, "Pushes to ready PRs")).toBe(
      "Pushes to ready PRs: 10 answered, 0 cancelled by a newer push, 0 still running",
    );
    expect(line(printed, "Time to every answer")).toMatch(
      /^Time to every answer: p90 900 s, p50 500 s /,
    );
    expect(line(printed, "Over 300 s")).toBe("Over 300 s: 7");
  });

  it("leaves out a push a newer push to its PR cancelled, and counts it", () => {
    const runs = [
      fakeRun({
        sha: "old",
        branch: "t3/pr",
        created: 0,
        jobs: [{ start: 10, end: 65, conclusion: "cancelled" }],
      }),
      fakeRun({ sha: "new", branch: "t3/pr", created: 60, jobs: [{ start: 70, end: 200 }] }),
    ];

    const { lines: printed } = reportOf(runs);

    expect(line(printed, "Pushes to ready PRs")).toBe(
      "Pushes to ready PRs: 1 answered, 1 cancelled by a newer push, 0 still running",
    );
    expect(line(printed, "Time to every answer")).toMatch(/: p90 140 s, p50 140 s /);
  });

  it("keeps a push whose job ran out of time when no newer push came", () => {
    const runs = [
      fakeRun({ sha: "slow", created: 0, jobs: [{ start: 5, end: 605, conclusion: "cancelled" }] }),
      fakeRun({ sha: "later", branch: "t3/slow", created: 900, jobs: [{ start: 905, end: 1000 }] }),
    ];

    const { lines: printed } = reportOf(runs);

    expect(line(printed, "Pushes to ready PRs")).toBe(
      "Pushes to ready PRs: 2 answered, 0 cancelled by a newer push, 0 still running",
    );
    expect(printed).toContain(`  605 s  CI  ${runs[0]!.html_url}`);
  });

  it("times first attempts only, and bills every attempt", () => {
    const runs = [
      fakeRun({
        sha: "rerun",
        created: 0,
        jobs: [
          { start: 10, end: 100, conclusion: "failure" },
          { attempt: 2, start: 4000, end: 4100 },
        ],
      }),
    ];

    const { lines: printed } = reportOf(runs);

    expect(line(printed, "Time to every answer")).toMatch(/: p90 100 s, /);
    expect(line(printed, "Pool minutes")).toBe("Pool minutes: 4 (billed jobs: 2)");
  });

  it("skips a draft PR's push, times it from the CI run its PR's ready mark started, and counts one still running", () => {
    const runs = [
      fakeRun({ sha: "draft", created: 0, jobs: [{ start: 1, end: 1, conclusion: "skipped" }] }),
      fakeRun({
        workflow: "transitions-agent.yml",
        sha: "draft",
        created: 0,
        jobs: [{ name: "Motion score", start: 1, end: 1, conclusion: "skipped" }],
      }),
      fakeRun({ sha: "draft", created: 3600, jobs: [{ start: 3610, end: 3720 }] }),
      fakeRun({
        workflow: "transitions-agent.yml",
        sha: "draft",
        created: 3601,
        jobs: [{ name: "Motion score", label: "ubuntu-24.04", start: 3605, end: 3650 }],
      }),
      fakeRun({ sha: "busy", created: 100, jobs: [{ start: 110, end: null }] }),
    ];

    const { lines: printed } = reportOf(runs);

    expect(line(printed, "Pushes to ready PRs")).toBe(
      "Pushes to ready PRs: 1 answered, 0 cancelled by a newer push, 1 still running",
    );
    expect(line(printed, "Time to every answer")).toMatch(/: p90 120 s, /);
  });

  it("bills each job's runtime rounded up to a minute, times vCPUs / 2, 0.625 on ARM, and nothing without a runner", () => {
    const runs = [
      fakeRun({ sha: "a", created: 0, jobs: [{ start: 0, end: 61 }] }),
      fakeRun({
        workflow: "trial.yml",
        sha: "b",
        created: 0,
        jobs: [{ name: "4v", label: "blacksmith-4vcpu-ubuntu-2404", start: 0, end: 60 }],
      }),
      fakeRun({
        workflow: "trial.yml",
        sha: "c",
        created: 0,
        jobs: [{ name: "arm", label: "blacksmith-8vcpu-ubuntu-2404-arm", start: 0, end: 330 }],
      }),
      fakeRun({
        sha: "d",
        created: 0,
        jobs: [{ runner: "", start: 0, end: 900, conclusion: "cancelled" }],
      }),
      fakeRun({
        workflow: "every-word.yml",
        sha: "e",
        created: 0,
        jobs: [{ name: "Every word", label: "ubuntu-24.04", start: 0, end: 400 }],
      }),
      fakeRun({
        event: "push",
        sha: "f",
        branch: "main",
        created: -11 * 3600,
        jobs: [{ start: -11 * 3600, end: -11 * 3600 + 120 }],
      }),
    ];

    const { lines: printed } = reportOf(runs);

    expect(line(printed, "CI job")).toBe("CI job: mean 2.00 pool minutes (billed jobs: 1)");
    expect(line(printed, "Pool minutes")).toBe("Pool minutes: 19 (billed jobs: 3)");
  });

  it("forecasts the month so far plus the last 7 days' daily rate times the days left, for the required work and each check", () => {
    const day = (date: string) => (Date.parse(`${date}T12:00:00Z`) - BASE) / 1000;
    const job = (date: string, minutes: number, workflow = "ci.yml") =>
      fakeRun({
        workflow,
        event: "push",
        sha: date,
        branch: "main",
        created: day(date),
        jobs: [
          {
            name: workflow === "ci.yml" ? "CI" : "Every word",
            start: day(date),
            end: day(date) + minutes * 60,
          },
        ],
      });
    const runs = [
      job("2026-11-30", 50),
      job("2026-12-01", 10),
      job("2026-12-05", 10),
      job("2026-12-10", 20),
      job("2026-12-09", 7, "every-word.yml"),
    ];

    const { lines: printed } = reportOf(runs);

    expect(printed.slice(-2)).toEqual([
      "Month-end forecast: 158 pool minutes, $0.00: required work 130, deep 0, every-word 28",
      "  month so far 47 + 7-day rate 5.3 a day x 21.00 days left, from GitHub's job records",
    ]);
  });

  it("prices the month Blacksmith bills past the 10,000 free pool minutes, with its sticky disks", () => {
    const bill: Bill = {
      month: { jobs: 900, pool: 12_500 },
      storage: { gbHours: 120.98, dollars: 0.084 },
      window: null,
    };

    const { lines: printed } = reportOf([], { bill });

    expect(line(printed, "December 2026 so far")).toBe(
      "December 2026 so far: Blacksmith bills 12,500 pool minutes, $5.00 past the 10,000 free; sticky disks 121 GB-hours, $0.08 at list price",
    );
    expect(line(printed, "Time to every answer")).toBe("Time to every answer: no answers");
    expect(line(printed, "Pushes that ran deep")).toBe("Pushes that ran deep: 0 runs");
  });

  it("checks the window's pool minutes against blacksmith usage, failing past 1% apart", () => {
    const runs = [fakeRun({ sha: "a", created: 0, jobs: [{ start: 0, end: 6000 }] })];
    const bill = (pool: number): Bill => ({ ...NO_BILL, window: { jobs: 1, pool } });

    const close = reportOf(runs, { check: true, bill: bill(101) });
    const far = reportOf(runs, { check: true, bill: bill(102) });

    expect(close.failed).toBe(false);
    expect(close.lines.at(-1)).toBe(
      "Check: 100 pool minutes here, 101 in blacksmith usage (billing minutes / 2), -0.99% apart; jobs: 1 here, 1 there",
    );
    expect(far.failed).toBe(true);
    expect(far.lines.at(-1)).toMatch(/, -1\.96% apart;/);
  });

  it("says when Blacksmith's CLI didn't answer, and fails a check without it", () => {
    const bill = { error: "blacksmith: not signed in" };

    const plain = reportOf([], { bill });
    const checked = reportOf([], { bill, check: true });

    expect(plain.failed).toBe(false);
    expect(line(plain.lines, "December 2026 so far")).toBe(
      "December 2026 so far: Blacksmith's CLI didn't answer: blacksmith: not signed in",
    );
    expect(checked.failed).toBe(true);
    expect(checked.lines.at(-1)).toBe("Check: no answer from blacksmith usage");
  });
});

// Runs `npm run ci:usage` against a stand-in `gh` that lists `runs` on Nov 25, 2026 and no
// run on any other day, and a stand-in Blacksmith CLI that bills `billed` pool minutes then.
function command(args: string[], runs: RunWithJobs[] = [], billed = 0, ghFails = false) {
  const dir = mkdtempSync(join(tmpdir(), "ci-usage-"));
  folders.push(dir);
  writeFileSync(join(dir, "runs.json"), JSON.stringify({ workflow_runs: runs }));
  for (const run of runs) writeFileSync(join(dir, `jobs-${run.id}.json`), JSON.stringify(run));
  const gh = join(dir, "gh");
  writeFileSync(
    gh,
    `#!/bin/sh
${ghFails ? 'printf "gh: not found\\nmore\\n" >&2; exit 1' : ""}
case "$2" in
  */runs/*/jobs\\?filter=all\\&per_page=100) run=\${2%/jobs*}; exec cat '${dir}'/jobs-\${run##*/}.json ;;
  */runs\\?created=2026-11-25T00:00:00Z..2026-11-25T23:59:59Z\\&per_page=100\\&page=1) exec cat '${dir}'/runs.json ;;
  */runs\\?created=*) echo '{"workflow_runs":[]}' ;;
  *) exit 1 ;;
esac
`,
  );
  mkdirSync(join(dir, ".local/bin"), { recursive: true });
  const blacksmith = join(dir, ".local/bin/blacksmith");
  writeFileSync(
    blacksmith,
    `#!/bin/sh
[ "$BLACKSMITH_DISABLE_AUTO_UPDATE" = 1 ] || { echo "would update itself" >&2; exit 1; }
case "$*" in
  "usage storage "*) echo '{"summary":{"gb_hours":0,"estimated_cost_usd":0}}' ;;
  "usage --start-time 2026-11-25T00:00:00Z --end-time 2026-11-26T00:00:00Z --format json") echo '{"summary":{"jobs":1,"billing_minutes":${billed * 2}}}' ;;
  "usage --start-time "*) echo '{"summary":{"jobs":0,"billing_minutes":0}}' ;;
  *) exit 1 ;;
esac
`,
  );
  chmodSync(gh, 0o755);
  chmodSync(blacksmith, 0o755);
  const result = spawnSync(
    resolve("node_modules/.bin/tsx"),
    [resolve("src/tools/ci-usage.ts"), ...args],
    {
      encoding: "utf8",
      env: { ...process.env, HOME: dir, PATH: `${dir}${delimiter}${process.env.PATH}` },
    },
  );
  return { status: result.status, lines: result.stdout.trim().split("\n") };
}

describe("npm run ci:usage", () => {
  it("reads each day's runs and each run's jobs from GitHub, and checks the window against blacksmith usage", () => {
    const runs = [fakeRun({ sha: "a", created: 0, jobs: [{ start: 10, end: 130 }] })];

    const same = command(["--from", "2026-11-25", "--to", "2026-11-25", "--check"], runs, 2);
    const apart = command(["--from", "2026-11-25", "--to", "2026-11-25", "--check"], runs, 3);

    expect(same.status).toBe(0);
    expect(same.lines.slice(0, 3)).toEqual([
      "Nov 25 to Nov 25, 2026, UTC",
      "Pushes to ready PRs: 1 answered, 0 cancelled by a newer push, 0 still running",
      "Time to every answer: p90 130 s, p50 130 s (bar: p90 under 240 s, none over 300 s)",
    ]);
    expect(same.lines.at(-1)).toBe(
      "Check: 2 pool minutes here, 2 in blacksmith usage (billing minutes / 2), 0.00% apart; jobs: 1 here, 1 there",
    );
    expect(apart.status).toBe(1);
    expect(apart.lines.at(-1)).toMatch(/, -33\.33% apart;/);
  });

  it("refuses a day that isn't a YYYY-MM-DD date, a window ending before it starts, or another argument", () => {
    for (const args of [
      ["--from", "2026-11-31"],
      ["--to", "yesterday"],
      ["--from", "2026-11-30", "--to", "2026-11-01"],
      ["--days", "7"],
      ["7"],
    ]) {
      const { status, lines: printed } = command(args);

      expect(status).toBe(2);
      expect(printed).toEqual([
        "Usage: npm run ci:usage [-- [--from <YYYY-MM-DD>] [--to <YYYY-MM-DD>] [--check]]",
      ]);
    }
  });

  it("reports the first line of gh's error", () => {
    const { status, lines: printed } = command(
      ["--from", "2026-11-25", "--to", "2026-11-25"],
      [],
      0,
      true,
    );

    expect(status).toBe(1);
    expect(printed).toEqual(["Couldn't read CI's runs: gh: not found"]);
  });
});
