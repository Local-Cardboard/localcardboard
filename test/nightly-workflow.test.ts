import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";

const WORKFLOWS = ".github/workflows";

type Step = { name?: string; uses?: string; with?: Record<string, unknown> };
type Job = { if?: string; needs?: string | string[]; steps?: Step[] };

function jobsOf(file: string): Record<string, Job> {
  return (parse(readFileSync(join(WORKFLOWS, file), "utf8")) as { jobs: Record<string, Job> }).jobs;
}

// A planted run names its own branch too: `|| github.ref == 'refs/heads/<branch>'`.
const ON_MAIN =
  /^github\.ref == 'refs\/heads\/main'( \|\| github\.ref == 'refs\/heads\/[\w./-]+')*$/;
// Runs only when a job it needs failed or was cancelled, which a skipped job wasn't.
const ON_FAILURE =
  "!cancelled() && (contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled'))";

// A run by hand can pick any branch or tag. From there no job may spend Blacksmith's minutes
// or save a dump or receipt for that branch's PRs to read.
it("runs no nightly job off main", () => {
  const jobs = jobsOf("nightly.yml");
  const onlyOnMain = (id: string): boolean => {
    const job = jobs[id];
    if (!job) return false;
    if (job.if !== undefined && ON_MAIN.test(job.if)) return true;
    const needs = [job.needs ?? []].flat();
    if (needs.length === 0 || !needs.every(onlyOnMain)) return false;
    return job.if === undefined || job.if === ON_FAILURE;
  };

  expect(Object.keys(jobs)).toEqual(
    expect.arrayContaining(["ci", "every-word", "deep", "receipt", "pglite", "alert"]),
  );
  expect(Object.keys(jobs).filter((id) => !onlyOnMain(id))).toEqual([]);
});

// actions/cache/save warns and passes when its upload fails. A lookup of the exact key right
// after, failing on a miss, makes that a failed job; it also passes when the entry was there
// already and the save skipped.
it("looks up every cache entry a workflow saves", () => {
  const saves: string[] = [];
  const unchecked: string[] = [];
  for (const file of readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name))) {
    for (const [id, { steps = [] }] of Object.entries(jobsOf(file))) {
      steps.forEach((save, index) => {
        if (!save.uses?.startsWith("actions/cache/save@")) return;
        saves.push(`${file}: ${id}`);
        const check = steps[index + 1];
        const looksUp =
          check?.uses === save.uses.replace("/save@", "/restore@") &&
          check.with?.path === save.with?.path &&
          check.with?.key === save.with?.key &&
          check.with?.["lookup-only"] === true &&
          check.with?.["fail-on-cache-miss"] === true;
        if (!looksUp) unchecked.push(`${file}: ${id}: ${save.name}`);
      });
    }
  }

  expect(saves).toEqual(
    expect.arrayContaining(["nightly.yml: every-word", "nightly.yml: receipt"]),
  );
  expect(unchecked).toEqual([]);
});
