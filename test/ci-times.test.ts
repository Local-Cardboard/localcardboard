import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// One CI run as GitHub lists it, and how long its Test step took: a number of
// seconds, or "skipped" for a run that skipped it, as docs-only runs did until Nov 21, 2026.
type FakeRun = { branch: string; test: number | "skipped" };

// Runs `npm run ci:times` against a stand-in `gh` that answers from `runs`, newest first.
function run(runs: FakeRun[], args: string[] = [], ghFails = false) {
  const dir = mkdtempSync(join(tmpdir(), "ci-times-"));
  folders.push(dir);
  const list = runs.map((fake, index) => ({
    id: index + 1,
    head_branch: fake.branch,
    head_sha: `${index + 1}`.padStart(7, "0") + "abcdef",
    created_at: new Date(Date.parse("2026-11-14T10:50:14Z") - index * 86_400_000).toISOString(),
  }));
  const steps = runs.map(({ test }) => [
    { name: "Lint", conclusion: "success", started_at: null, completed_at: null },
    test === "skipped"
      ? { name: "Test", conclusion: "skipped", started_at: null, completed_at: null }
      : {
          name: "Test",
          conclusion: "success",
          started_at: "2026-11-14T10:00:00Z",
          completed_at: new Date(Date.parse("2026-11-14T10:00:00Z") + test * 1000).toISOString(),
        },
  ]);
  // A shell script that prints the answer written for each path: ci:times starts it
  // once a run, and a Node script took about 40 ms a start, which beside a full test
  // run pushed the hundred-run case past five seconds.
  steps.forEach((runSteps, index) => {
    writeFileSync(
      join(dir, `jobs-${index + 1}.json`),
      JSON.stringify({ jobs: [{ steps: runSteps }] }),
    );
  });
  for (let page = 1; page <= Math.floor(list.length / 100) + 1; page++) {
    const runsOnPage = list.slice((page - 1) * 100, page * 100);
    writeFileSync(join(dir, `page-${page}.json`), JSON.stringify({ workflow_runs: runsOnPage }));
  }
  const file = join(dir, "gh");
  writeFileSync(
    file,
    `#!/bin/sh
${ghFails ? 'printf "gh: not found\\nmore\\n" >&2; exit 1' : ""}
case "$2" in
  */runs/*/jobs) run=\${2%/jobs}; answer=jobs-\${run##*/} ;;
  */workflows/ci.yml/runs\\?status=success\\&per_page=100\\&page=*) answer=page-\${2##*=} ;;
  *) exit 1 ;;
esac
exec cat '${dir}'/"$answer".json
`,
  );
  chmodSync(file, 0o755);
  const result = spawnSync(
    resolve("node_modules/.bin/tsx"),
    [resolve("src/tools/ci-times.ts"), ...args],
    { encoding: "utf8", env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` } },
  );
  return { status: result.status, lines: result.stdout.trim().split("\n") };
}

describe("npm run ci:times", () => {
  it("lists each run's test time, newest first, then the median and the range", () => {
    const { status, lines } = run([
      { branch: "m17-import-deepening", test: 139 },
      { branch: "main", test: 78 },
      { branch: "main", test: 100 },
    ]);

    expect(status).toBe(0);
    expect(lines).toEqual([
      "2026-11-14 10:50 UTC  0000001  139 s  m17-import-deepening",
      "2026-11-13 10:50 UTC  0000002  78 s  main",
      "2026-11-12 10:50 UTC  0000003  100 s  main",
      "Median of 3: 100 s (78 to 139 s)",
    ]);
  });

  it("leaves out a run that skipped the tests", () => {
    const { lines } = run([
      { branch: "main", test: "skipped" },
      { branch: "main", test: 80 },
      { branch: "main", test: 90 },
    ]);

    expect(lines).toHaveLength(3);
    expect(lines.at(-1)).toBe("Median of 2: 85 s (80 to 90 s)");
  });

  it("stops at the number of runs asked for", () => {
    const { lines } = run(
      [
        { branch: "main", test: 80 },
        { branch: "main", test: 90 },
        { branch: "main", test: 70 },
      ],
      ["2"],
    );

    expect(lines.at(-1)).toBe("Median of 2: 85 s (80 to 90 s)");
  });

  it("reads on past GitHub's first page of 100 runs when runs that skipped the tests thinned it out", () => {
    const { lines } = run(
      [{ branch: "main", test: "skipped" }, ...Array(100).fill({ branch: "main", test: 80 })],
      ["100"],
    );

    expect(lines).toHaveLength(101);
    expect(lines.at(-1)).toBe("Median of 100: 80 s (80 to 80 s)");
  });

  it("says so when no run ran the tests", () => {
    const { status, lines } = run([{ branch: "main", test: "skipped" }]);

    expect(status).toBe(1);
    expect(lines).toEqual(["No recent successful CI run ran the tests."]);
  });

  it("refuses a count that isn't a whole number from 1 to 100", () => {
    for (const args of [["0"], ["many"], ["101"], ["5", "6"]]) {
      const { status, lines } = run([{ branch: "main", test: 80 }], args);

      expect(status).toBe(2);
      expect(lines).toEqual(["Usage: npm run ci:times [-- <how many runs, 1 to 100>]"]);
    }
  });

  it("reports the first line of gh's error", () => {
    const { status, lines } = run([], [], true);

    expect(status).toBe(1);
    expect(lines).toEqual(["Couldn't read CI's runs: gh: not found"]);
  });
});
