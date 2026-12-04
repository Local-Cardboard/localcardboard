import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";

const WORKFLOWS = ".github/workflows";

type Job = { name?: string; uses?: string; "timeout-minutes"?: unknown };
type Workflow = { on: Record<string, Record<string, unknown> | null>; jobs: Record<string, Job> };

const workflows = new Map(
  readdirSync(WORKFLOWS)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((file) => [file, parse(readFileSync(join(WORKFLOWS, file), "utf8")) as Workflow]),
);

// Decision 152: every job has timeout-minutes. GitHub refuses the key on a job that calls a
// reusable workflow, whose own jobs carry it instead.
it("gives every workflow job a timeout", () => {
  const checked: string[] = [];
  const missing: string[] = [];
  for (const [file, { jobs }] of workflows) {
    for (const [id, job] of Object.entries(jobs)) {
      if (job.uses) continue;
      checked.push(`${file}: ${id}`);
      if (typeof job["timeout-minutes"] !== "number") missing.push(`${file}: ${id}`);
    }
  }

  expect(checked).toContain("ci.yml: ci");
  expect(missing).toEqual([]);
});

// Main requires the check named CI alone (decision 152), so it runs on every PR and push:
// a path filter would leave a PR waiting on a check that never starts.
it("runs the required CI check on every PR and push to main", () => {
  const ci = workflows.get("ci.yml")!;
  expect(ci.jobs.ci?.name).toBe("CI");
  for (const event of ["pull_request", "push"]) {
    expect(Object.keys(ci.on[event] ?? {}), event).not.toContain("paths");
    expect(Object.keys(ci.on[event] ?? {}), event).not.toContain("paths-ignore");
  }
});

// A PR waits on its checks, so a job a PR or push starts, or a reusable workflow it calls,
// stops within 5 minutes; the two named here check every word or the whole suite.
const LONGER_ON_PRS = ["ci.yml: ci", "every-word.yml: every-word"];

it("keeps each job a PR or push starts within 5 minutes", () => {
  const queue = [...workflows].filter(([, { on }]) => "pull_request" in on || "push" in on);
  const tooLong: string[] = [];
  const seen = new Set<string>();
  for (const [file, { jobs }] of queue) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [id, job] of Object.entries(jobs)) {
      const called = /^\.\/\.github\/workflows\/(.+)$/.exec(job.uses ?? "")?.[1];
      if (called) queue.push([called, workflows.get(called)!]);
      const minutes = job["timeout-minutes"];
      const where = `${file}: ${id}`;
      if (typeof minutes === "number" && minutes > 5 && !LONGER_ON_PRS.includes(where))
        tooLong.push(`${where} (${minutes})`);
    }
  }

  expect(seen).toContain("ci-failure-alert.yml");
  expect(tooLong).toEqual([]);
});
