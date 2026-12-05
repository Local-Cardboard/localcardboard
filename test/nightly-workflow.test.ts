import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";

const WORKFLOWS = ".github/workflows";

type Permissions = Record<string, string>;
type Job = {
  name?: string;
  needs?: string[];
  with?: Record<string, string>;
  permissions?: Permissions;
  strategy?: { matrix: { job: string[] } };
};

function workflow(file: string): {
  on: Record<string, unknown>;
  permissions?: Permissions;
  jobs: Record<string, Job>;
} {
  return parse(readFileSync(join(WORKFLOWS, file), "utf8"));
}

// GitHub runs a scheduled workflow on the default branch, so every run is main's.
// Any other trigger could start it on a branch, and a guard on github.ref can't stop that:
// GitHub compares strings ignoring case, so a branch named Main passes.
it("starts the nightly only from its schedule", () => {
  expect(Object.keys(workflow("nightly.yml").on)).toEqual(["schedule"]);
});

// The alert files nothing for a job it doesn't wait on, and needs a name for each job it does.
// On main Tree check picks one of two jobs to run, the full CI or the audit alone.
it("calls the failure alert for every nightly job, and for CI or the audit on main", () => {
  const { jobs } = workflow("nightly.yml");
  const others = Object.keys(jobs).filter((id) => id !== "alert");
  expect(jobs.alert!.needs).toEqual(others);
  expect(jobs.alert!.strategy!.matrix.job).toHaveLength(others.length);
  const ci = workflow("ci.yml").jobs;
  expect(ci.alert!.needs).toEqual(["ci", "audit"]);
  expect([ci.ci!.name, ci.audit!.name]).toEqual(["CI", "Audit"]);
  expect(ci.alert!.with!.job).toBe(
    "${{ (needs.audit.result == 'failure' || needs.audit.result == 'cancelled') && 'Audit' || 'CI' }}",
  );
});

// GitHub refuses a run whose called workflow has a job asking for more than the caller
// grants. A PR can't run the nightly, so nothing else sees that before the night's run.
it("grants its call of CI every permission CI's jobs ask for", () => {
  const granted = workflow("nightly.yml").jobs.ci!.permissions ?? {};
  const ci = workflow("ci.yml");
  const levels = ["none", "read", "write"];
  const short = Object.entries(ci.jobs).flatMap(([id, job]) =>
    Object.entries(job.permissions ?? ci.permissions ?? {})
      .filter(([scope, level]) => levels.indexOf(level) > levels.indexOf(granted[scope] ?? "none"))
      .map(([scope, level]) => `${id} asks for ${scope}: ${level}`),
  );
  expect(short).toEqual([]);
});
