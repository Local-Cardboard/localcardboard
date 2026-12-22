import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TOOL = fileURLToPath(new URL("../src/tools/test-audit.ts", import.meta.url));
const FIXTURES = {
  one: `import { expect, it } from "vitest";\nit("one", () => expect(1).toBe(1));\n`,
  two:
    `import { expect, it } from "vitest";\n` +
    `it.each([2])("two", (n) => expect(n).toBe(2));\n`.repeat(6),
  files: `import { existsSync } from "node:fs";
import { expect, it } from "vitest";
it("checks all three paths", () => {
  expect(existsSync("one")).toBe(true);
  expect(existsSync("two")).toBe(true);
  expect(existsSync("three")).toBe(true);
});`,
  hook: `import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
it("refuses a push with a broken example", () => {
  expect(spawnSync("git", ["diff", "--exit-code"]).status).toBe(1);
  expect(spawnSync("git", ["status"]).status).toBe(0);
});
`,
  tool: `import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { HOOK } from "../src/tools/pre-push";
it("runs the hook", () => {
  expect(spawnSync(HOOK, ["origin"]).status).toBe(0);
  expect(spawnSync(HOOK, ["upstream"]).status).toBe(1);
});
`,
  waits: `import { expect, it } from "vitest";
it("answers after a second", async () => {
  await new Promise((done) => setTimeout(done, 1_000));
  expect(1).toBe(1);
});
it("placeholder", () => {});
it.skip("later", () => {});
`,
};

let checkout: string;
let reportPath: string;
let auditPath: string;

beforeAll(() => {
  checkout = realpathSync(mkdtempSync(join(tmpdir(), "lcb-test-audit-")));
  reportPath = join(checkout, "report.json");
  auditPath = join(checkout, "audit.json");
  mkdirSync(join(checkout, "test"));
  for (const [name, text] of Object.entries(FIXTURES)) {
    writeFileSync(join(checkout, `test/${name}.test.ts`), text);
  }
});

afterAll(() => rmSync(checkout, { recursive: true, force: true }));

const outcome = (title: string, status = "passed", duration = 1) => ({
  title,
  fullName: title,
  status,
  duration,
});

function fileResult(
  name: string,
  status: "passed" | "failed",
  message: string,
  assertionResults: ReturnType<typeof outcome>[],
  ms = 2,
) {
  return { name, status, message, startTime: 1_000, endTime: 1_000 + ms, assertionResults };
}

function vitestReport(testResults: ReturnType<typeof fileResult>[]) {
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
  return spawnSync(process.execPath, [TOOL, ...args], {
    cwd: checkout,
    encoding: "utf8",
    env: { ...process.env, NODE_COMPILE_CACHE: join(checkout, "cache") },
  });
}

function auditReport(report: string | object) {
  rmSync(auditPath, { force: true });
  writeFileSync(reportPath, typeof report === "string" ? report : JSON.stringify(report));
  return audit("--timings", reportPath, "--json", auditPath);
}

interface AuditJson {
  failures: string[];
  entries: {
    file: string;
    verdict: string;
    reasons: string[];
    static: { repoScanSignals: number };
    runtime: { timed: boolean; durationMs: number; testCount: number };
  }[];
}

const auditJson = () => JSON.parse(readFileSync(auditPath, "utf8")) as AuditJson;
const auditEntry = (file: string) => auditJson().entries.find((entry) => entry.file === file)!;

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
    expect(auditJson().failures).toHaveLength(1);
  });

  it("fails the audit when Vitest marked the run failed with no test file", () => {
    const run = auditReport(vitestReport([]));

    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/failed/);
  });

  it.each(["numFailedTests", "numFailedTestSuites"])(
    "checks %s even if the report claims success",
    (counter) => {
      const file = fileResult(join(checkout, "test/one.test.ts"), "passed", "", [outcome("one")]);
      const run = auditReport({ ...vitestReport([file]), [counter]: 1 });
      expect(run.status).toBe(1);
      expect(run.stderr).toMatch(/failed/i);
    },
  );

  it("names a failed test file even if the file summary claims success", () => {
    const file = fileResult(join(checkout, "test/one.test.ts"), "passed", "", [
      outcome("one", "failed"),
    ]);
    const run = auditReport(vitestReport([file]));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("test/one.test.ts: 1 failed test");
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
    ["missing its only result", () => ({ ...vitestReport([]), numTotalTests: 1, success: true })],
    [
      "counting the same file twice",
      () => {
        const file = fileResult(join(checkout, "test/one.test.ts"), "passed", "", [outcome("one")]);
        return vitestReport([file, file]);
      },
    ],
    [
      "with a number for a slow test's title",
      () => {
        const file = fileResult(join(checkout, "test/one.test.ts"), "passed", "", [
          outcome("one", "passed", 1_000),
        ]);
        const assertionResults = [{ ...file.assertionResults[0], fullName: 1 }];
        return { ...vitestReport([file]), testResults: [{ ...file, assertionResults }] };
      },
    ],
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
    expect(auditJson().failures).toEqual([]);
    const runtime = (file: string) => auditEntry(file).runtime;
    expect(runtime("test/one.test.ts")).toMatchObject({
      timed: true,
      durationMs: 1_500,
      testCount: 1,
    });
    expect(runtime("test/two.test.ts").timed).toBe(false);
    expect(run.stdout).toContain("Timed 1 of 6 files");
    expect(run.stdout).toMatch(/untimed\s+-\s+\d+\s+no\s+test\/two\.test\.ts/);
    expect(auditEntry("test/two.test.ts").reasons).toEqual([
      expect.stringMatching(/^bloat\(\d+ lines, 6 tables\)$/),
    ]);
  });
});

describe("the audit's advice", () => {
  let entries: AuditJson["entries"];

  beforeAll(() => {
    const slow = [outcome("runs", "passed", 1_400)];
    const waits = [
      outcome("answers after a second", "passed", 1_000),
      outcome("placeholder"),
      outcome("later", "skipped", 0),
    ];
    auditReport(
      vitestReport([
        fileResult(join(checkout, "test/hook.test.ts"), "passed", "", slow, 1_500),
        fileResult(join(checkout, "test/tool.test.ts"), "passed", "", slow, 1_500),
        fileResult(join(checkout, "test/waits.test.ts"), "passed", "", waits, 2_100),
      ]),
    );
    entries = auditJson().entries;
  });

  const entry = (file: string) => entries.find((candidate) => candidate.file === file)!;

  it("counts filesystem calls without assuming the test scans the repository", () => {
    const files = entry("test/files.test.ts");
    expect(files.static.repoScanSignals).toBe(3);
    expect(files.verdict).toBe("KEEP");
  });

  it.each([
    ["runs commands", "test/hook.test.ts"],
    ["tests a tool by running it", "test/tool.test.ts"],
  ])("flags the measured cost of a slow file that %s", (_, file) => {
    expect(entry(file).verdict).not.toBe("PURGE");
    expect(entry(file).reasons).toContain("subprocess-heavy(2 calls, 1500ms)");
  });

  it("still reports measured waits, skipped tests and empty tests", () => {
    expect(entry("test/waits.test.ts").verdict).not.toBe("PURGE");
    expect(entry("test/waits.test.ts").reasons).toEqual(
      expect.arrayContaining([
        "empty-test-body(1)",
        "real-clock-wait(1 signals, 2100ms)",
        "skipped(1/3)",
      ]),
    );
  });
});

it("scores the test files without timings", () => {
  const run = audit("--static-only");

  expect(run.status).toBe(0);
  expect(run.stdout).toContain("Static checks only");
  expect(run.stdout).toContain("test/one.test.ts");
  expect(run.stdout).toContain("test/two.test.ts");
  expect(run.stdout).not.toContain("bloat(0 tests");
});
