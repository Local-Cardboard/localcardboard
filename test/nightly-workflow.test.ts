import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";

const WORKFLOWS = ".github/workflows";

type Step = {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
};
type Job = {
  name?: string;
  uses?: string;
  "runs-on"?: string;
  "timeout-minutes"?: number;
  permissions?: Record<string, string>;
  needs?: string[];
  strategy?: { matrix: { job: string[] } };
  steps?: (Step & { env?: Record<string, string> })[];
};

function workflow(file: string): {
  on: Record<string, unknown>;
  jobs: Record<string, Job>;
} {
  return parse(readFileSync(join(WORKFLOWS, file), "utf8"));
}

// GitHub runs a scheduled workflow on the default branch, so its dump and receipt are main's.
// Any other trigger could start it on a branch, and a guard on github.ref can't stop that:
// GitHub compares strings ignoring case, so a branch named Main passes.
it("starts the nightly only from its schedule", () => {
  expect(Object.keys(workflow("nightly.yml").on)).toEqual(["schedule"]);
});

// actions/cache/save warns and passes when its upload fails. A lookup of the exact key right
// after, failing on a miss, makes that a failed job; it also passes when the entry was there
// already and the save skipped. The lookup also takes a longer key that starts with the one
// it was given, and passes then with cache-hit false, so the step after it fails unless the
// lookup found that key itself.
it("looks up every cache entry a workflow saves, and fails unless it finds that exact key", () => {
  const saves: string[] = [];
  const unchecked: string[] = [];
  for (const file of readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name))) {
    for (const [id, { steps = [] }] of Object.entries(workflow(file).jobs)) {
      steps.forEach((save, index) => {
        if (!save.uses?.startsWith("actions/cache/save@")) return;
        saves.push(`${file}: ${id}`);
        const [check, exact] = [steps[index + 1], steps[index + 2]];
        const looksUp =
          check?.uses === save.uses.replace("/save@", "/restore@") &&
          check.if === save.if &&
          check.with?.path === save.with?.path &&
          check.with?.key === save.with?.key &&
          check.with?.["lookup-only"] === true &&
          check.with?.["fail-on-cache-miss"] === true;
        const lookup = `steps.${check?.id}`;
        const failsOnAnotherKey =
          check?.id !== undefined &&
          exact?.if === `${lookup}.outcome == 'success' && ${lookup}.outputs.cache-hit != 'true'` &&
          /\bexit 1\s*$/.test(exact.run ?? "");
        if (!looksUp || !failsOnAnotherKey) unchecked.push(`${file}: ${id}: ${save.name}`);
      });
    }
  }

  expect(saves).toEqual(
    expect.arrayContaining([
      "nightly.yml: every-word",
      "nightly.yml: receipt",
      "budget-guard.yml: guard",
    ]),
  );
  expect(unchecked).toEqual([]);
});

// Plan item 9: GitHub can stop the budget guard's schedule with no guard job that fails, so the
// nightly checks the guard's newest snapshot, and the failure alert files it when it's stale.
it("checks that the budget guard still runs, on GitHub's runner, and files a failure", () => {
  const { jobs } = workflow("nightly.yml");
  expect(jobs.guard).toMatchObject({
    name: "Budget guard snapshot",
    "runs-on": "ubuntu-24.04",
    permissions: { actions: "read", contents: "read" },
  });
  expect(jobs.guard!["timeout-minutes"]).toBeLessThanOrEqual(5);
  expect(jobs.guard!.steps!.at(-1)).toMatchObject({
    run: "npx tsx src/tools/budget-guard.ts age",
    env: { GH_TOKEN: "${{ github.token }}" },
  });
  expect(jobs.alert!.strategy!.matrix.job).toContain("Budget guard snapshot");
});

// The alert files nothing for a job it doesn't wait on, and needs a name for each job it does.
it("calls the failure alert for every nightly job except the wake, which reports its own failure", () => {
  const { jobs } = workflow("nightly.yml");
  const others = Object.keys(jobs).filter((id) => id !== "alert" && id !== "wake-guard");
  expect(jobs.alert!.needs).toEqual(others);
  expect(jobs.alert!.strategy!.matrix.job).toHaveLength(others.length);
});

it("checks the snapshot after billed jobs finish and reports a failed dispatch by its job name", () => {
  const { jobs } = workflow("nightly.yml");
  const wake = {
    uses: "./.github/workflows/wake-budget-guard.yml",
    permissions: { actions: "read", checks: "read", contents: "write" },
    secrets: { LINEAR_API_KEY: "${{ secrets.LINEAR_API_KEY }}" },
  };
  expect(jobs.guard).toMatchObject({
    needs: ["ci", "every-word", "deep", "receipt", "pglite"],
    if: "!cancelled()",
    outputs: { "snapshot-age": "${{ steps.age.outputs.age }}" },
  });
  expect(jobs["wake-guard"]).toMatchObject({
    ...wake,
    needs: "guard",
    if: "!cancelled()",
    with: { "snapshot-age": "${{ fromJSON(needs.guard.outputs.snapshot-age || '-1') }}" },
  });
  const main = workflow("ci.yml").jobs;
  expect(main["wake-guard"]).toMatchObject(wake);
  expect(jobs.ci!.permissions?.contents).toBe("write");
  expect(main.alert).toMatchObject({ needs: "ci", with: { job: "CI" } });
  const sender = workflow("wake-budget-guard.yml").jobs;
  expect(sender.alert).toMatchObject({
    needs: "dispatch",
    if: "!cancelled() && (needs.dispatch.result == 'failure' || needs.dispatch.result == 'cancelled')",
    uses: "./.github/workflows/ci-failure-alert.yml",
    with: { job: `${main["wake-guard"]!.name} / ${sender.dispatch!.name}` },
  });
  expect(jobs["wake-guard"]!.name).toBe(main["wake-guard"]!.name);
});
