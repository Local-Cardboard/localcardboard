import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { stepScript } from "./properties/tools-deploy-a-selector";
import { temporaryFolder } from "./temporary-folder";

const script = stepScript("main-status");

const sha = "a".repeat(40);
const newer = "b".repeat(40);
const run = {
  id: 123,
  repository: { full_name: "example/api" },
  path: ".github/workflows/ci.yml",
  event: "push",
  head_branch: "main",
  head_sha: sha,
  status: "completed",
  conclusion: "success",
  html_url: "DO-NOT-PRINT",
};
const link = "https://github.com/example/api/actions/runs/123";
const ref = (revision: string) =>
  JSON.stringify({ ref: "refs/heads/main", object: { type: "commit", sha: revision } });

function report({
  first = ref(sha),
  last = ref(sha),
  runs = JSON.stringify({ workflow_runs: [run] }),
} = {}) {
  const cwd = temporaryFolder("lcb-main-status-");
  writeFileSync(
    join(cwd, "gh"),
    `#!/bin/bash
set -eu
[[ "$1" == api ]]
case "$2" in
  repos/example/api/git/ref/heads/main)
    if [[ -f seen ]]; then echo "$LAST"; else touch seen; echo "$FIRST"; fi ;;
  "repos/example/api/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${sha}&per_page=1")
    if [[ -z "$RUNS" ]]; then echo DO-NOT-PRINT >&2; exit 1; fi
    echo "$RUNS" ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o700 },
  );
  const result = spawnSync("bash", ["-eo", "pipefail", "-c", script], {
    cwd,
    encoding: "utf8",
    env: {
      HOME: cwd,
      NODE_ENV: "test",
      PATH: `${cwd}:/usr/bin:/bin`,
      GITHUB_REPOSITORY: "example/api",
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_STEP_SUMMARY: "summary",
      FIRST: first,
      LAST: last,
      RUNS: runs,
    },
  });
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("");
  const summary = readFileSync(join(cwd, "summary"), "utf8");
  expect(result.stdout + summary).not.toContain("DO-NOT-PRINT");
  return { annotation: result.stdout, summary };
}

it.each([
  ["completed", "success", "pass"],
  ["completed", "failure", "failure"],
  ["completed", "timed_out", "failure"],
  ["in_progress", null, "pending"],
  ["queued", null, "pending"],
  ["queued", "success", "unavailable"],
  ["completed", "cancelled", "unavailable"],
  ["completed", "success\nDO-NOT-PRINT", "unavailable"],
] as const)("reports the whole workflow for %s / %s", (status, conclusion, state) => {
  const runs = JSON.stringify({ workflow_runs: [{ ...run, status, conclusion }] });
  const { annotation, summary } = report({ runs });
  expect(annotation).toMatch(state === "pass" ? /^::notice / : /^::warning /);
  for (const output of [annotation, summary]) {
    expect(output).toContain(state);
    expect(output).toContain(sha);
    expect(output).toContain(link);
    expect(output).toContain("does not test changes that reach main");
  }
});

it.each([
  { repository: { full_name: "other/api" } },
  { head_sha: newer },
  { event: "pull_request" },
  { head_branch: "other" },
  { path: ".github/workflows/nightly.yml" },
  { id: "123\nDO-NOT-PRINT" },
])("rejects a mismatched run %j", (change) => {
  const runs = JSON.stringify({ workflow_runs: [{ ...run, ...change }] });
  expectUnavailable(report({ runs }));
});

function expectUnavailable({ annotation, summary }: ReturnType<typeof report>) {
  expect(annotation).toMatch(/^::warning /);
  for (const output of [annotation, summary]) {
    expect(output).toContain("unavailable");
    expect(output).not.toContain(link);
  }
}

it.each([
  { first: ref(sha + "\nDO-NOT-PRINT") },
  { last: "invalid" },
  { runs: "" },
  { runs: "invalid" },
  { runs: '{"workflow_runs":[]}' },
])("warns without failing PR CI for %j", (fixture) => {
  expectUnavailable(report(fixture));
});

it("drops the old pass and link when main moves during the lookup", () => {
  const result = report({ last: ref(newer) });
  expectUnavailable(result);
  for (const output of [result.annotation, result.summary]) {
    expect(output).toContain(newer);
    expect(output).not.toContain(sha);
  }
});
