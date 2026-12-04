import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";

const WORKFLOWS = ".github/workflows";

type Job = { needs?: string[]; strategy?: { matrix: { job: string[] } } };

function workflow(file: string): {
  on: Record<string, unknown>;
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
it("calls the failure alert for every nightly job, and for CI on main", () => {
  const { jobs } = workflow("nightly.yml");
  const others = Object.keys(jobs).filter((id) => id !== "alert");
  expect(jobs.alert!.needs).toEqual(others);
  expect(jobs.alert!.strategy!.matrix.job).toHaveLength(others.length);
  expect(workflow("ci.yml").jobs.alert).toMatchObject({ needs: "ci", with: { job: "CI" } });
});
