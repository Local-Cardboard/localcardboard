import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TestModule } from "vitest/node";
import { parse } from "yaml";
import TestFileTripwire from "./test-file-tripwire.js";

let printed: string[];
beforeEach(() => {
  printed = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => void printed.push(line));
});
afterEach(() => vi.restoreAllMocks());

// A test file as Vitest reports it at the end of a run: its own time, which the default
// reporter prints, and the time its tests alone took.
function testFile(file: string, seconds: number, testSeconds = seconds): TestModule {
  const test = { diagnostic: () => ({ duration: testSeconds * 1000 }) };
  return {
    relativeModuleId: file,
    diagnostic: () => ({ duration: seconds * 1000 }),
    children: { allTests: () => [test].values() },
  } as unknown as TestModule;
}

it("runs in CI's Test step beside Vitest's two default reporters", () => {
  type Step = { name?: string; run?: string };
  const { jobs } = parse(readFileSync(".github/workflows/ci.yml", "utf8")) as {
    jobs: Record<string, { steps: Step[] }>;
  };
  expect(jobs.ci?.steps.find((step) => step.name === "Test")?.run).toBe(
    "npm test -- --reporter=default --reporter=github-actions --reporter=./test/test-file-tripwire.ts",
  );
});

it("warns for each test file over 60 s, and names the slowest", () => {
  new TestFileTripwire().onTestRunEnd([
    testFile("test/a.test.ts", 50),
    testFile("test/b.test.ts", 75.04),
    testFile("test/c.test.ts", 61),
  ]);
  expect(printed).toEqual([
    "Slowest test file: test/b.test.ts, 75040 ms; the limit is 60000 ms.",
    "::warning file=test/b.test.ts,title=Test file tripwire::test/b.test.ts took 75040 ms, over the 60000 ms limit.",
    "::warning file=test/c.test.ts,title=Test file tripwire::test/c.test.ts took 61000 ms, over the 60000 ms limit.",
  ]);
});

it("warns for nothing when every file takes 60 s or less", () => {
  new TestFileTripwire().onTestRunEnd([
    testFile("test/a.test.ts", 60),
    testFile("test/b.test.ts", 12.5),
  ]);
  expect(printed).toEqual(["Slowest test file: test/a.test.ts, 60000 ms; the limit is 60000 ms."]);
});

it("rounds a file's time as Vitest's default reporter prints it", () => {
  // Vitest prints 60000.4 ms as 60000ms and 60000.5 ms as 60001ms.
  new TestFileTripwire().onTestRunEnd([
    testFile("test/a.test.ts", 60.0004),
    testFile("test/b.test.ts", 60.0005),
  ]);
  expect(printed).toEqual([
    "Slowest test file: test/b.test.ts, 60001 ms; the limit is 60000 ms.",
    "::warning file=test/b.test.ts,title=Test file tripwire::test/b.test.ts took 60001 ms, over the 60000 ms limit.",
  ]);
});

it("counts a file's beforeAll and afterAll hooks", () => {
  // 31 s in each hook around a 5.8 ms test, as the review's repro took.
  new TestFileTripwire().onTestRunEnd([testFile("test/hooks.test.ts", 62.022, 0.0058)]);
  expect(printed).toContain(
    "::warning file=test/hooks.test.ts,title=Test file tripwire::test/hooks.test.ts took 62022 ms, over the 60000 ms limit.",
  );
});

it("prints a notice instead of throwing when it can't measure a file", () => {
  const broken = {
    relativeModuleId: "test/a.test.ts",
    diagnostic: () => {
      throw new Error("no diagnostic");
    },
  } as unknown as TestModule;
  const exitCode = process.exitCode;
  expect(() => new TestFileTripwire().onTestRunEnd([broken])).not.toThrow();
  expect(printed).toEqual([
    "::notice title=Test file tripwire::Could not measure test files: Error: no diagnostic",
  ]);
  expect(process.exitCode).toBe(exitCode);
});

it("throws nothing when even its notice fails", () => {
  const unprintable = {
    toString() {
      throw new Error("no string");
    },
  };
  const broken = {
    relativeModuleId: "test/a.test.ts",
    diagnostic: () => {
      throw unprintable;
    },
  } as unknown as TestModule;
  expect(() => new TestFileTripwire().onTestRunEnd([broken])).not.toThrow();
  expect(printed).toEqual([]);
});
