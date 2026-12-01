import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";

const WORKFLOWS = ".github/workflows";

type Job = { uses?: string; "timeout-minutes"?: unknown };

// Decision 152: every job has timeout-minutes. GitHub refuses the key on a job that calls a
// reusable workflow, whose own jobs carry it instead.
it("gives every workflow job a timeout", () => {
  const checked: string[] = [];
  const missing: string[] = [];
  for (const file of readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name))) {
    const { jobs } = parse(readFileSync(join(WORKFLOWS, file), "utf8")) as {
      jobs: Record<string, Job>;
    };
    for (const [id, job] of Object.entries(jobs)) {
      if (job.uses) continue;
      checked.push(`${file}: ${id}`);
      if (typeof job["timeout-minutes"] !== "number") missing.push(`${file}: ${id}`);
    }
  }

  expect(checked).toContain("ci.yml: ci");
  expect(missing).toEqual([]);
});
