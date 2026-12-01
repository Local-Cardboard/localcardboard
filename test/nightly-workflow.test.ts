import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";

const WORKFLOWS = ".github/workflows";

type Step = { name?: string; uses?: string; with?: Record<string, unknown> };
type Job = { steps?: Step[] };

function workflow(file: string): { on: Record<string, unknown>; jobs: Record<string, Job> } {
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
// already and the save skipped.
it("looks up every cache entry a workflow saves", () => {
  const saves: string[] = [];
  const unchecked: string[] = [];
  for (const file of readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name))) {
    for (const [id, { steps = [] }] of Object.entries(workflow(file).jobs)) {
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
