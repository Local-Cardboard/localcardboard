import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parse } from "yaml";

type Step = { id?: string; name?: string; run?: string };
const { jobs } = parse(readFileSync(".github/workflows/ci.yml", "utf8")) as {
  jobs: Record<string, { steps: Step[] }>;
};
const steps = jobs.ci?.steps ?? [];
const tripwire = steps.find((step) => step.id === "tripwire");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tripwire-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// Runs the step as CI does, on a Vitest JSON report of files that took these seconds.
function trip(seconds: Record<string, number>): string {
  const testResults = Object.entries(seconds).map(([file, s]) => ({
    name: join(dir, file),
    startTime: 1_000_000,
    endTime: 1_000_000 + s * 1000,
  }));
  writeFileSync(join(dir, "vitest.json"), JSON.stringify({ testResults }));
  return execFileSync("bash", ["-e", "-c", tripwire?.run ?? "exit 1"], {
    cwd: dir,
    env: { ...process.env, RUNNER_TEMP: dir },
    encoding: "utf8",
  });
}

it("reads the report the Test step writes", () => {
  const test = steps.findIndex((step) => step.name === "Test");
  expect(steps[test]?.run).toContain('--outputFile.json="$RUNNER_TEMP/vitest.json"');
  expect(steps[test + 1]).toBe(tripwire);
});

it("warns for each test file over 60 s, and names the slowest", () => {
  expect(trip({ "test/a.test.ts": 50, "test/b.test.ts": 75.04, "test/c.test.ts": 61 })).toBe(
    [
      "Slowest test file: test/b.test.ts, 75.0 s; the limit is 60 s.",
      "::warning file=test/b.test.ts,title=Test file tripwire::test/b.test.ts took 75.0 s, over the 60 s limit.",
      "::warning file=test/c.test.ts,title=Test file tripwire::test/c.test.ts took 61.0 s, over the 60 s limit.",
      "",
    ].join("\n"),
  );
});

it("warns for nothing when every file takes 60 s or less", () => {
  expect(trip({ "test/a.test.ts": 60, "test/b.test.ts": 12.5 })).toBe(
    "Slowest test file: test/a.test.ts, 60.0 s; the limit is 60 s.\n",
  );
});
