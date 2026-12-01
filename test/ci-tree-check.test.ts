import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parse } from "yaml";

type Step = { id?: string; run?: string };
const { jobs } = parse(readFileSync(".github/workflows/ci.yml", "utf8")) as {
  jobs: Record<string, { steps: Step[] }>;
};
const script = jobs["tree-check"]?.steps.find((step) => step.id === "receipt")?.run;

// Stands in for gh: answers `gh api <path> --jq <query>` from $ANSWERS, and fails like a
// GitHub error for a path with no answer.
const FAKE_GH = `#!/bin/bash
answer=$(jq -ce --arg path "$2" '.[$path]' "$ANSWERS") || exit 1
jq -r "$4" <<< "$answer"
`;

const pulls = "repos/o/r/commits/merge/pulls";
const headCommit = "repos/o/r/git/commits/head";
const checkRuns = "repos/o/r/commits/head/check-runs?check_name=CI";
const green = {
  [pulls]: [{ number: 7, head: { sha: "head" } }],
  [headCommit]: { tree: { sha: "tree" } },
  [checkRuns]: { check_runs: [{ name: "CI", conclusion: "success" }] },
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lcb-tree-check-"));
  writeFileSync(join(dir, "gh"), FAKE_GH, { mode: 0o755 });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it.each([
  {
    answers: green,
    receipt: "hit",
    says: "hit: same tree and green CI, PR #7 head head",
  },
  { answers: { ...green, [pulls]: [] }, receipt: "miss", says: "miss: no PR" },
  {
    answers: {
      ...green,
      [pulls]: [...green[pulls], { number: 8, head: { sha: "other" } }],
    },
    receipt: "miss",
    says: "miss: more than one PR",
  },
  {
    answers: { ...green, [headCommit]: { tree: { sha: "older" } } },
    receipt: "miss",
    says: "miss: trees differ, PR #7 head head",
  },
  {
    // A draft's run skips the job.
    answers: {
      ...green,
      [checkRuns]: { check_runs: [{ name: "CI", conclusion: "skipped" }] },
    },
    receipt: "miss",
    says: "miss: no green CI on the head, PR #7 head head",
  },
  {
    answers: { [pulls]: green[pulls] },
    receipt: "miss",
    says: "miss: lookup failed, PR #7 head head",
  },
])("records $says without failing", ({ answers, receipt, says }) => {
  if (!script) throw new Error("Read the tree-check job's receipt step from ci.yml");
  writeFileSync(join(dir, "answers.json"), JSON.stringify(answers));
  const output = join(dir, "output");
  const stdout = execFileSync("bash", ["-e", "-c", script], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      ANSWERS: join(dir, "answers.json"),
      GITHUB_OUTPUT: output,
      GITHUB_REPOSITORY: "o/r",
      SHA: "merge",
      TREE: "tree",
    },
  });
  expect(stdout).toBe(`::notice title=Tree check::${says}\n`);
  expect(readFileSync(output, "utf8")).toBe(`receipt=${receipt}\n`);
});
