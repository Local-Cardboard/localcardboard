import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// npm run audit:tests, run on a checkout of two test files and reports shaped like Vitest
// 5's JSON reporter's. The tool only reads the files; no test here starts Vitest.
const TOOL = fileURLToPath(new URL("../src/tools/test-audit.ts", import.meta.url));

let checkout: string;
let reportPath: string;
let auditPath: string;

beforeAll(() => {
  checkout = mkdtempSync(join(tmpdir(), "lcb-test-audit-"));
  reportPath = join(checkout, "report.json");
  auditPath = join(checkout, "audit.json");
  mkdirSync(join(checkout, "test"));
  for (const name of ["one", "two"]) {
    writeFileSync(
      join(checkout, `test/${name}.test.ts`),
      `import { expect, it } from "vitest";\nit("${name}", () => expect(1).toBe(1));\n`,
    );
  }
});

afterAll(() => rmSync(checkout, { recursive: true, force: true }));

interface Outcome {
  title: string;
  fullName: string;
  status: string;
  duration?: number;
}

interface FileResult {
  name: string;
  status: "passed" | "failed";
  message: string;
  startTime: number;
  endTime: number;
  assertionResults: Outcome[];
}

const outcome = (title: string, status = "passed", duration = 1): Outcome => ({
  title,
  fullName: title,
  status,
  duration,
});

function fileResult(
  name: string,
  status: FileResult["status"],
  message: string,
  assertionResults: Outcome[],
  ms = 2,
): FileResult {
  return { name, status, message, startTime: 1_000, endTime: 1_000 + ms, assertionResults };
}

// The counts and success flag as Vitest works them out: each file is a suite.
function vitestReport(testResults: FileResult[]) {
  const tests = testResults.flatMap((result) => result.assertionResults);
  const numFailedTests = tests.filter((test) => test.status === "failed").length;
  const numFailedTestSuites = testResults.filter((result) => result.status === "failed").length;
  return {
    numTotalTests: tests.length,
    numFailedTests,
    numFailedTestSuites,
    success: testResults.length > 0 && numFailedTests === 0 && numFailedTestSuites === 0,
    testResults,
  };
}

function audit(...args: string[]) {
  const run = spawnSync(process.execPath, [TOOL, ...args], { cwd: checkout, encoding: "utf8" });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

function auditReport(report: string | object) {
  rmSync(auditPath, { force: true });
  writeFileSync(reportPath, typeof report === "string" ? report : JSON.stringify(report));
  return audit("--timings", reportPath, "--json", auditPath);
}

describe("a saved Vitest report", () => {
  it.each([
    ["fails to load", "Collection failed before the tests could run", []],
    ["throws in afterAll after its test passed", "Could not clean up the test", [outcome("one")]],
    ["has a failed test", "", [outcome("one", "failed")]],
  ])("fails the audit and names the file when a file %s", (_, message, tests) => {
    const one = join(checkout, "test/one.test.ts");
    const run = auditReport(vitestReport([fileResult(one, "failed", message, tests)]));

    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`test/one.test.ts: ${message}`);
    expect(JSON.parse(readFileSync(auditPath, "utf8")).failures).toHaveLength(1);
  });

  it("fails the audit when Vitest marked the run failed with no test file", () => {
    const run = auditReport(vitestReport([]));

    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/failed/);
  });

  it.each([
    ["another checkout", () => join(`${checkout}-sibling`, "test/one.test.ts")],
    ["a test file this checkout lacks", () => join(checkout, "test/gone.test.ts")],
  ])("refuses timings from %s instead of dropping them", (_, name) => {
    const run = auditReport(vitestReport([fileResult(name(), "passed", "", [outcome("one")])]));

    expect(run.status).toBe(1);
    expect(run.stderr).toContain(name());
    expect(run.stderr).toContain("without --timings");
    expect(run.stdout).toBe("");
  });

  it.each([
    ["cut short", () => '{"numTotalTests":1,"testResults":['],
    [
      "with a file that has no end time",
      () => {
        const one = fileResult(join(checkout, "test/one.test.ts"), "passed", "", [outcome("one")]);
        return JSON.stringify(vitestReport([{ ...one, endTime: Number.NaN }]));
      },
    ],
  ])("refuses a report %s and says which file it read", (_, text) => {
    const run = auditReport(text());

    expect(run.status).toBe(1);
    expect(run.stderr).toContain(reportPath);
    expect(run.stderr).not.toMatch(/^\s+at /m);
    expect(run.stdout).toBe("");
  });

  it("reads a passing report that times some of the files", () => {
    const one = join(checkout, "test/one.test.ts");
    const run = auditReport(
      vitestReport([fileResult(one, "passed", "", [outcome("one", "passed", 1_200)], 1_500)]),
    );

    expect(run.status).toBe(0);
    expect(run.stderr).toBe("");
    const { entries, failures } = JSON.parse(readFileSync(auditPath, "utf8")) as {
      entries: { file: string; runtime: { durationMs: number; testCount: number } }[];
      failures: string[];
    };
    expect(failures).toEqual([]);
    const runtime = (file: string) => entries.find((entry) => entry.file === file)?.runtime;
    expect(runtime("test/one.test.ts")).toMatchObject({ durationMs: 1_500, testCount: 1 });
    expect(runtime("test/two.test.ts")).toMatchObject({ durationMs: 0, testCount: 0 });
  });
});

it("scores the test files without timings", () => {
  const run = audit("--static-only");

  expect(run.status).toBe(0);
  expect(run.stdout).toContain("test/one.test.ts");
  expect(run.stdout).toContain("test/two.test.ts");
});
