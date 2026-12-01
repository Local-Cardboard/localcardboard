import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type Bill,
  CALL_SECONDS,
  callsIn,
  gh,
  inTurns,
  type Pull,
  report,
  type RunWithJobs,
  toRecords,
} from "../src/tools/ci-usage";

const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// Fixture times are seconds after 10:00 UTC on Nov 25, 2026, inside the one-day window.
const BASE = Date.parse("2026-11-25T10:00:00Z");
const at = (seconds: number) => new Date(BASE + seconds * 1000).toISOString().replace(".000Z", "Z");
const WINDOW = { from: Date.parse("2026-11-25T00:00:00Z"), to: Date.parse("2026-11-26T00:00:00Z") };
const NOW = Date.parse("2026-12-11T00:00:00Z");
const NO_BILL: Bill = { month: { jobs: 0, pool: 0 }, storage: null, window: null };
// The workflows whose concurrency cancels a run in progress, as their files say.
const CANCELLING = new Set([".github/workflows/ci.yml", ".github/workflows/transitions-agent.yml"]);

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

// One workflow run as GitHub lists it, with every attempt's jobs. GitHub last updated it
// when its last job ended, unless `updated` says when. It's completed once every job ended,
// unless `status` says otherwise.
function fakeRun(fields: {
  workflow?: string;
  event?: string;
  sha: string;
  branch?: string;
  created: number;
  updated?: number;
  status?: string;
  conclusion?: string;
  jobs: FakeJob[];
}): RunWithJobs {
  const id = ids++;
  const ends = fields.jobs.map((job) => job.end ?? job.start ?? fields.created);
  const status =
    fields.status ?? (fields.jobs.some((job) => job.end === null) ? "in_progress" : "completed");
  return {
    id,
    path: `.github/workflows/${fields.workflow ?? "ci.yml"}`,
    event: fields.event ?? "pull_request",
    head_sha: fields.sha,
    head_branch: fields.branch ?? `t3/${fields.sha}`,
    status,
    conclusion: fields.conclusion ?? (status === "completed" ? "success" : null),
    created_at: at(fields.created),
    updated_at: at(fields.updated ?? Math.max(fields.created, ...ends)),
    html_url: `https://github.com/Local-Cardboard/localcardboard/actions/runs/${id}`,
    jobs: fields.jobs.map((job) => ({
      id: ids++,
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

// A PR as GitHub lists it, opened from `branch`.
const pull = (number: number, branch: string, created: number): Pull => ({
  number,
  created_at: at(created),
  updated_at: at(created),
  head: { ref: branch },
});

function reportOf(
  runs: RunWithJobs[],
  options: { pulls?: Pull[]; now?: number; check?: boolean; bill?: Bill | { error: string } } = {},
) {
  return report({
    ...toRecords(runs, options.pulls ?? []),
    cancelling: CANCELLING,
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

    expect(printed.slice(0, 9)).toEqual([
      "Nov 25 to Nov 25, 2026, UTC",
      "Pushes to ready PRs: 1 answered, 0 cancelled before they answered, 0 still running",
      "  answered with a cancelled job: 0 (a timeout, or no newer run for the PR cancelled it)",
      "  later CI runs on a commit already pushed, not timed: 0 (the PR reopened or marked ready)",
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
      "Pushes to ready PRs: 10 answered, 0 cancelled before they answered, 0 still running",
    );
    expect(line(printed, "Time to every answer")).toMatch(
      /^Time to every answer: p90 900 s, p50 500 s /,
    );
    expect(line(printed, "Over 300 s")).toBe("Over 300 s: 7");
  });

  it("leaves out a push a newer CI run for its PR cancelled, and counts it", () => {
    const runs = [
      fakeRun({
        sha: "old",
        branch: "t3/pr",
        created: 0,
        jobs: [{ start: 10, end: 65, conclusion: "cancelled" }],
      }),
      fakeRun({ sha: "new", branch: "t3/pr", created: 60, jobs: [{ start: 70, end: 200 }] }),
      // GitHub made two CI runs for one PR's commit in the same second; the second, for a
      // draft, cancelled the first.
      fakeRun({
        sha: "twice",
        created: 1000,
        jobs: [{ start: 1001, end: 1001, conclusion: "cancelled" }],
      }),
      fakeRun({
        sha: "twice",
        created: 1000,
        jobs: [{ start: 1001, end: 1001, conclusion: "skipped" }],
      }),
    ];

    const { lines: printed } = reportOf(runs);

    expect(line(printed, "Pushes to ready PRs")).toBe(
      "Pushes to ready PRs: 1 answered, 2 cancelled before they answered, 0 still running",
    );
    expect(line(printed, "Time to every answer")).toMatch(/: p90 140 s, p50 140 s /);
  });

  it("counts a push GitHub cancelled before making its CI job, and one with a check GitHub hasn't made jobs for yet", () => {
    const runs = [
      fakeRun({
        sha: "first",
        branch: "t3/pr",
        created: 0,
        jobs: [{ start: 10, end: 65, conclusion: "cancelled" }],
      }),
      // GitHub lists no jobs for a run cancelled while it waited, as on PR #831.
      fakeRun({ sha: "second", branch: "t3/pr", created: 60, conclusion: "cancelled", jobs: [] }),
      fakeRun({ sha: "third", branch: "t3/pr", created: 120, jobs: [{ start: 130, end: 250 }] }),
      ciPush("waiting", 1000, 1150),
      fakeRun({
        workflow: "every-word.yml",
        sha: "waiting",
        created: 1001,
        status: "queued",
        jobs: [],
      }),
    ];

    const { lines: printed } = reportOf(runs);

    expect(line(printed, "Pushes to ready PRs")).toBe(
      "Pushes to ready PRs: 1 answered, 2 cancelled before they answered, 1 still running",
    );
    expect(line(printed, "Time to every answer")).toMatch(/: p90 130 s, p50 130 s /);
  });

  it("leaves out a push whose waiting check a newer run replaced", () => {
    // every-word.yml runs one at a time, and a newer run from any PR replaces one waiting.
    const runs = [
      ciPush("replaced", 0, 100),
      fakeRun({
        workflow: "every-word.yml",
        sha: "replaced",
        created: 1,
        conclusion: "cancelled",
        jobs: [],
      }),
      ciPush("newer", 300, 400),
      fakeRun({
        workflow: "every-word.yml",
        sha: "newer",
        created: 301,
        jobs: [{ name: "Every word", label: "ubuntu-24.04", start: 310, end: 500 }],
      }),
    ];

    const { lines: printed } = reportOf(runs);

    expect(line(printed, "Pushes to ready PRs")).toBe(
      "Pushes to ready PRs: 1 answered, 1 cancelled before they answered, 0 still running",
    );
    expect(line(printed, "Time to every answer")).toMatch(/: p90 200 s, p50 200 s /);
  });

  it("keeps a push whose job ran out of time when no newer run for its PR came before the end", () => {
    const runs = [
      fakeRun({ sha: "slow", created: 0, jobs: [{ start: 5, end: 605, conclusion: "cancelled" }] }),
      fakeRun({ sha: "other", created: 300, jobs: [{ start: 305, end: 400 }] }),
      fakeRun({ sha: "later", branch: "t3/slow", created: 900, jobs: [{ start: 905, end: 1000 }] }),
    ];

    const { lines: printed } = reportOf(runs);

    expect(printed).toContain(`  605 s  CI  ${runs[0]!.html_url}`);
    expect(line(printed, "Pushes to ready PRs")).toBe(
      "Pushes to ready PRs: 3 answered, 0 cancelled before they answered, 0 still running",
    );
    expect(line(printed, "  answered with a cancelled job")).toMatch(/: 1 /);
  });

  it("keeps a push whose check timed out in a workflow that doesn't cancel in progress", () => {
    // every-word.yml runs one at a time with cancel-in-progress false, so only its own
    // 5-minute timeout cancels it, whatever newer runs its PR has.
    const runs = [
      ciPush("w1", 0, 150),
      fakeRun({
        workflow: "every-word.yml",
        sha: "w1",
        created: 1,
        jobs: [{ name: "Every word", start: 5, end: 501, conclusion: "cancelled" }],
      }),
      fakeRun({ sha: "w2", branch: "t3/w1", created: 300, jobs: [{ start: 310, end: 420 }] }),
    ];

    const { lines: printed } = reportOf(runs);

    expect(printed).toContain(`  501 s  Every word  ${runs[0]!.html_url}`);
    expect(line(printed, "Pushes to ready PRs")).toBe(
      "Pushes to ready PRs: 2 answered, 0 cancelled before they answered, 0 still running",
    );
    expect(line(printed, "  answered with a cancelled job")).toMatch(/: 1 /);
  });

  it("times a PR's commit once: a later CI run on it is counted apart, and a new PR from its branch pushes again", () => {
    // PR #507's shape: closed and reopened on the same commit, which runs CI again.
    const pulls = [pull(1, "t3/reopened", -100), pull(2, "t3/reopened", 1000)];
    const runs = [
      fakeRun({ sha: "same", branch: "t3/reopened", created: 0, jobs: [{ start: 10, end: 100 }] }),
      fakeRun({
        workflow: "transitions-agent.yml",
        sha: "same",
        branch: "t3/reopened",
        created: 201,
        jobs: [{ name: "Motion score", label: "ubuntu-24.04", start: 205, end: 900 }],
      }),
      fakeRun({
        sha: "same",
        branch: "t3/reopened",
        created: 200,
        jobs: [{ start: 210, end: 500 }],
      }),
      fakeRun({
        sha: "same",
        branch: "t3/reopened",
        created: 1010,
        jobs: [{ start: 1020, end: 1130 }],
      }),
    ];

    const { lines: printed } = reportOf(runs, { pulls });

    expect(line(printed, "Time to every answer")).toMatch(/: p90 120 s, p50 100 s /);
    expect(line(printed, "Pushes to ready PRs")).toMatch(/^Pushes to ready PRs: 2 answered, /);
    expect(line(printed, "  later CI runs")).toMatch(/: 1 /);
  });

  it("times a PR pushed back to an earlier commit as a new push", () => {
    const runs = [
      fakeRun({ sha: "a", branch: "t3/back", created: 0, jobs: [{ start: 10, end: 150 }] }),
      fakeRun({ sha: "b", branch: "t3/back", created: 200, jobs: [{ start: 210, end: 350 }] }),
      fakeRun({ sha: "a", branch: "t3/back", created: 600, jobs: [{ start: 610, end: 1000 }] }),
    ];

    const { lines: printed } = reportOf(runs);

    expect(line(printed, "Pushes to ready PRs")).toMatch(/^Pushes to ready PRs: 3 answered, /);
    expect(line(printed, "  later CI runs")).toMatch(/: 0 /);
    expect(line(printed, "Time to every answer")).toMatch(/: p90 400 s, p50 150 s /);
  });

  it("matches a check's run to the push for its own PR when two PRs share a commit", () => {
    const first = ciPush("shared", 0, 100);
    const runs = [
      first,
      fakeRun({
        workflow: "every-word.yml",
        sha: "shared",
        created: 29,
        jobs: [{ name: "Every word", label: "ubuntu-24.04", start: 40, end: 600 }],
      }),
      fakeRun({ sha: "shared", branch: "t3/other", created: 30, jobs: [{ start: 40, end: 130 }] }),
    ];

    const { lines: printed } = reportOf(runs);

    expect(printed).toContain(`  600 s  Every word  ${first.html_url}`);
    expect(line(printed, "Over 300 s")).toBe("Over 300 s: 1");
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

  it("skips a draft PR's push, counts its ready mark's CI run apart without timing it, and counts one still running", () => {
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
      "Pushes to ready PRs: 0 answered, 0 cancelled before they answered, 1 still running",
    );
    expect(line(printed, "  later CI runs")).toMatch(/: 1 /);
    expect(line(printed, "Time to every answer")).toBe("Time to every answer: no answers");
  });

  it("bills each job's runtime rounded up to a minute, times vCPUs / 2, 0.625 on ARM, flex in full, and nothing without a runner", () => {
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
        workflow: "nightly.yml",
        event: "schedule",
        sha: "g",
        branch: "main",
        created: 0,
        jobs: [
          {
            name: "Deep scope",
            label: "blacksmith-8vcpu-ubuntu-2404;scheduling=flex",
            start: 0,
            end: 150,
          },
        ],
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
    // 2 + 2 + 15 on ARM + 12 on flex, as `blacksmith usage` reports it.
    expect(line(printed, "Pool minutes")).toBe("Pool minutes: 31 (billed jobs: 4)");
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

// What GitHub answers for each page `gh api repos/{owner}/{repo}/<path>` asks for: each
// run listed on the UTC day GitHub created it, and its jobs 100 to a page.
function pagesOf(runs: RunWithJobs[]): Record<string, unknown> {
  const pages: Record<string, unknown> = {};
  for (const { jobs, ...run } of runs) {
    const day = run.created_at.slice(0, 10);
    const list = `actions/runs?created=${day}T00:00:00Z..${day}T23:59:59Z&per_page=100&page=1`;
    const listed = (pages[list] ?? { workflow_runs: [] }) as { workflow_runs: unknown[] };
    const workflow_runs = [...listed.workflow_runs, run];
    pages[list] = { total_count: workflow_runs.length, workflow_runs };
    for (let page = 1; page === 1 || jobs.length > (page - 1) * 100; page++) {
      pages[`actions/runs/${run.id}/jobs?filter=all&per_page=100&page=${page}`] = {
        jobs: jobs.slice((page - 1) * 100, page * 100),
      };
    }
  }
  return pages;
}

// A file name for one page, which the stand-in `gh` works out the same way. A path without
// a page asks for the first.
const pageFile = (path: string) => path.replace(/&page=1$/, "").replace(/[^A-Za-z0-9]/g, "_");

// Runs `npm run ci:usage` against a stand-in `gh` that answers `pages`, no run on any other
// day and no PR, and a stand-in Blacksmith CLI that bills `billed` pool minutes on Nov 25, 2026.
// `fail` makes a page's call fail, printing the error it names, and `failOnce` only its first.
function command(
  args: string[],
  {
    pages = {},
    billed = 0,
    ghFails = false,
    fail = {},
    failOnce = {},
  }: Partial<{
    pages: Record<string, unknown>;
    billed: number;
    ghFails: boolean;
    fail: Record<string, string>;
    failOnce: Record<string, string>;
  }> = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "ci-usage-"));
  folders.push(dir);
  for (const [path, page] of Object.entries(pages)) {
    writeFileSync(join(dir, pageFile(`repos/{owner}/{repo}/${path}`)), JSON.stringify(page));
  }
  for (const [path, error] of Object.entries(fail)) {
    writeFileSync(join(dir, `${pageFile(`repos/{owner}/{repo}/${path}`)}.fail`), error);
  }
  for (const [path, error] of Object.entries(failOnce)) {
    writeFileSync(join(dir, `${pageFile(`repos/{owner}/{repo}/${path}`)}.once`), error);
  }
  const gh = join(dir, "gh");
  writeFileSync(
    gh,
    `#!/bin/sh
${ghFails ? 'printf "gh: not found\\nmore\\n" >&2; exit 1' : ""}
[ "$1 $2" = "api --include" ] || exit 1
file='${dir}'/$(printf %s "\${3%&page=1}" | tr -c 'A-Za-z0-9' '_')
[ -f "$file.fail" ] && { cat "$file.fail" >&2; exit 1; }
[ -f "$file.once" ] && { cat "$file.once" >&2; rm "$file.once"; exit 1; }
ok() { printf 'HTTP/2.0 200 OK\\r\\nContent-Type: application/json\\r\\n\\r\\n'; }
[ -f "$file" ] && { ok; exec cat "$file"; }
case "$3" in
  */actions/runs\\?created=*) ok; echo '{"total_count":0,"workflow_runs":[]}' ;;
  */pulls\\?*) ok; echo '[]' ;;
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
    const pages = pagesOf([fakeRun({ sha: "a", created: 0, jobs: [{ start: 10, end: 130 }] })]);

    const same = command(["--from", "2026-11-25", "--to", "2026-11-25", "--check"], {
      pages,
      billed: 2,
    });
    const apart = command(["--from", "2026-11-25", "--to", "2026-11-25", "--check"], {
      pages,
      billed: 3,
    });

    expect(same.status).toBe(0);
    expect([same.lines[0], same.lines[1], same.lines[4]]).toEqual([
      "Nov 25 to Nov 25, 2026, UTC",
      "Pushes to ready PRs: 1 answered, 0 cancelled before they answered, 0 still running",
      "Time to every answer: p90 130 s, p50 130 s (bar: p90 under 240 s, none over 300 s)",
    ]);
    expect(same.lines.at(-1)).toBe(
      "Check: 2 pool minutes here, 2 in blacksmith usage (billing minutes / 2), 0.00% apart; jobs: 1 here, 1 there",
    );
    expect(apart.status).toBe(1);
    expect(apart.lines.at(-1)).toMatch(/, -33\.33% apart;/);
  });

  it("bills a re-run of a run created days before the window, every page of a run's jobs, each job once, and reads no jobs of a run untouched since before the window", () => {
    const day = 24 * 3600;
    const main = (fields: { created: number; updated?: number; jobs: FakeJob[] }) =>
      fakeRun({ event: "push", sha: `main${ids}`, branch: "main", ...fields });
    const rerun = main({
      created: -3 * day,
      jobs: [
        { start: -3 * day, end: -3 * day + 120 },
        { attempt: 2, start: 0, end: 180 },
      ],
    });
    const wide = main({
      created: 0,
      jobs: Array.from({ length: 101 }, () => ({ name: "Shard", start: 0, end: 60 })),
    });
    const untouched = main({ created: -5 * day, jobs: [{ start: -5 * day, end: -5 * day + 60 }] });
    const pages = pagesOf([rerun, wide, untouched]);
    const second = `actions/runs/${wide.id}/jobs?filter=all&per_page=100&page=2`;
    pages[second] = { jobs: [...wide.jobs.slice(100), wide.jobs[0]] };
    delete pages[`actions/runs/${untouched.id}/jobs?filter=all&per_page=100&page=1`];

    const { status, lines: printed } = command(
      ["--from", "2026-11-25", "--to", "2026-11-25", "--check"],
      { pages, billed: 104 },
    );

    expect(line(printed, "Pool minutes")).toBe("Pool minutes: 104 (billed jobs: 102)");
    expect(status).toBe(0);
  });

  it("reads from each workflow's file whether a newer run cancels one in progress", () => {
    // ci.yml cancels a run in progress for the same PR; every-word.yml doesn't, so its
    // job that timed out is an answer.
    const runs = [
      fakeRun({
        sha: "a",
        branch: "t3/x",
        created: 0,
        jobs: [{ start: 10, end: 80, conclusion: "cancelled" }],
      }),
      fakeRun({ sha: "b", branch: "t3/x", created: 60, jobs: [{ start: 70, end: 200 }] }),
      fakeRun({
        workflow: "every-word.yml",
        sha: "b",
        branch: "t3/x",
        created: 61,
        jobs: [{ name: "Every word", start: 65, end: 561, conclusion: "cancelled" }],
      }),
      fakeRun({ sha: "c", branch: "t3/x", created: 400, jobs: [{ start: 410, end: 500 }] }),
      fakeRun({
        workflow: "every-word.yml",
        sha: "c",
        branch: "t3/x",
        created: 401,
        jobs: [{ name: "Every word", start: 562, end: 700 }],
      }),
    ];

    const { lines: printed } = command(["--from", "2026-11-25", "--to", "2026-11-25"], {
      pages: pagesOf(runs),
    });

    expect(printed.slice(1, 3)).toEqual([
      "Pushes to ready PRs: 2 answered, 1 cancelled before they answered, 0 still running",
      "  answered with a cancelled job: 1 (a timeout, or no newer run for the PR cancelled it)",
    ]);
    expect(printed).toContain(`  501 s  Every word  ${runs[1]!.html_url}`);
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

  // The budget guard keeps what answered of a list. ci:usage reports a window read in full, or
  // says it couldn't read it.
  it("says it couldn't read CI's runs when one day's runs or a page of a run's jobs fails", () => {
    const wide = fakeRun({
      event: "push",
      sha: "wide",
      branch: "main",
      created: 0,
      jobs: Array.from({ length: 101 }, () => ({ name: "Shard", start: 0, end: 60 })),
    });
    const pages = pagesOf([wide]);
    const window = ["--from", "2026-11-25", "--to", "2026-11-25"];
    const day =
      "actions/runs?created=2026-11-24T00:00:00Z..2026-11-24T23:59:59Z&per_page=100&page=1";
    const second = `actions/runs/${wide.id}/jobs?filter=all&per_page=100&page=2`;

    const unlisted = command(window, { pages, fail: { [day]: "gh: Server Error (HTTP 502)" } });
    const unread = command(window, { pages, fail: { [second]: "gh: Bad Gateway (HTTP 502)" } });

    expect(unlisted).toEqual({
      status: 1,
      lines: ["Couldn't read CI's runs: gh: Server Error (HTTP 502)"],
    });
    expect(unread).toEqual({
      status: 1,
      lines: ["Couldn't read CI's runs: gh: Bad Gateway (HTTP 502)"],
    });
  });

  // #837's eighth review: one failed call left a run's spend unread.
  it("asks once more for a day's runs or a page of a run's jobs that fails once", () => {
    const wide = fakeRun({
      event: "push",
      sha: "wide",
      branch: "main",
      created: 0,
      jobs: Array.from({ length: 101 }, () => ({ name: "Shard", start: 0, end: 60 })),
    });
    const pages = pagesOf([wide]);
    const window = ["--from", "2026-11-25", "--to", "2026-11-25", "--check"];
    const day =
      "actions/runs?created=2026-11-25T00:00:00Z..2026-11-25T23:59:59Z&per_page=100&page=1";
    const second = `actions/runs/${wide.id}/jobs?filter=all&per_page=100&page=2`;
    const failOnce = {
      [day]: "gh: Server Error (HTTP 502)",
      [second]: "gh: Bad Gateway (HTTP 502)",
    };

    const { status, lines: printed } = command(window, { pages, billed: 101, failOnce });

    expect(line(printed, "Pool minutes")).toBe("Pool minutes: 101 (billed jobs: 101)");
    expect(status).toBe(0);
  });

  it("reports the first line of gh's error", () => {
    const { status, lines: printed } = command(["--from", "2026-11-25", "--to", "2026-11-25"], {
      ghFails: true,
    });

    expect(status).toBe(1);
    expect(printed).toEqual(["Couldn't read CI's runs: gh: not found"]);
  });
});

// `gh api --include` prints the status line and headers before the body.
describe("GitHub's count of calls left", () => {
  const answer = (status: string, headers: string[]) =>
    [
      `HTTP/2.0 ${status}`,
      "Content-Type: application/json",
      ...headers,
      "",
      '{"message":"m"}',
    ].join("\r\n");

  // The budget guard stops its read while calls are still left, by this count.
  it("reads the calls left this hour from any answer", () => {
    const headers = ["X-Ratelimit-Remaining: 212", "X-Ratelimit-Reset: 1796112000"];
    expect(callsIn(answer("200 OK", headers))).toEqual({ remaining: 212, reset: 1796112000 });
    expect(callsIn(answer("200 OK", ["X-Ratelimit-Remaining: 212"]))).toBeNull();
    expect(callsIn("")).toBeNull();
  });
});

describe("a call to GitHub", () => {
  // gh as a process that never answers: it notes its process id, then waits. Returns the
  // file it notes its id in.
  const silentGh = () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-usage-"));
    folders.push(dir);
    const pidFile = join(dir, "pid");
    writeFileSync(join(dir, "gh"), `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 60\n`);
    chmodSync(join(dir, "gh"), 0o755);
    process.env.PATH = `${dir}${delimiter}${process.env.PATH}`;
    return pidFile;
  };
  const path = process.env.PATH;
  afterEach(() => {
    process.env.PATH = path;
    vi.useRealTimers();
  });

  // #837's sixth review: a caller's signal replaced the default limit, so a hook passing its
  // own deadline could hold one call until then.
  it("fails after CALL_SECONDS when the caller's own signal hasn't aborted", async () => {
    silentGh();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const never = new AbortController().signal;
    const answer = gh("actions/runs/1/jobs", undefined, {}, never);
    const failed = expect(answer).rejects.toThrow(
      `gh api actions/runs/1/jobs: GitHub didn't answer in ${CALL_SECONDS} s`,
    );
    await vi.advanceTimersByTimeAsync(CALL_SECONDS * 1000);
    await failed;
  });

  it("kills gh's process and fails once its signal aborts", async () => {
    const pidFile = silentGh();
    const started = Date.now();
    await expect(
      gh("actions/runs/1/jobs", undefined, {}, AbortSignal.timeout(500)),
    ).rejects.toThrow("gh api actions/runs/1/jobs: The operation was aborted due to timeout");
    expect(Date.now() - started).toBeLessThan(3_000);
    // Killed, it is gone once Node reaps it, a moment after.
    const pid = Number(readFileSync(pidFile, "utf8"));
    const alive = () => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    for (let wait = 0; alive() && wait < 20; wait++)
      await new Promise((done) => setTimeout(done, 50));
    expect(alive()).toBe(false);
  });
});

describe("calls in turns", () => {
  // A failed call stops a read, so a rate limit isn't met with more calls.
  it("starts none after one fails", async () => {
    const started: number[] = [];
    const items = Array.from({ length: 40 }, (_, index) => index);
    const found = inTurns(items, async (item) => {
      started.push(item);
      if (item === 0) throw new Error("gh: Server Error (HTTP 502)");
      await new Promise((done) => setTimeout(done, 5));
      return item;
    });
    await expect(found).rejects.toThrow("HTTP 502");
    await new Promise((done) => setTimeout(done, 50));
    expect(started).toEqual(items.slice(0, 16));
  });
});
