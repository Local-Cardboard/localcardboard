import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runs } from "./runs";

const HEAD = 'import { expect, it } from "vitest";\n';
const PASSES = 'it("passes", () => expect(1).toBe(1));\n';
// Six tables make the audit call a file bloated, a reason that can give its test count.
const TABLES = 'it.each([2])("two", (n) => expect(n).toBe(2));\n'.repeat(6);
const FILES = { one: PASSES, two: PASSES, three: TABLES, four: TABLES };
const NAMES = Object.keys(FILES).map((name) => `test/${name}.test.ts`);

interface TestResult {
  title: string;
  status: string;
  duration: number | null;
}
interface FileResult {
  name: string;
  status: string;
  message: string;
  startTime: number;
  endTime: number;
  assertionResults: TestResult[];
}
interface Entry {
  file: string;
  verdict: string;
  score: number;
  reasons: string[];
  static: Record<string, unknown>;
  runtime: { timed: boolean; durationMs: number; testCount: number };
}

let checkout: string;
let reportPath: string;
let auditPath: string;
let imports = 0;

const writeFiles = (files: Record<string, string>) => {
  rmSync(join(checkout, "test"), { recursive: true, force: true });
  mkdirSync(join(checkout, "test"));
  for (const [name, body] of Object.entries(files))
    writeFileSync(join(checkout, `test/${name}.test.ts`), HEAD + body);
};

beforeAll(async () => {
  checkout = realpathSync(mkdtempSync(join(tmpdir(), "lcb-audit-laws-")));
  reportPath = join(checkout, "report.json");
  auditPath = join(checkout, "audit.json");
  writeFiles(FILES);
  // The first run loads TypeScript, which can take seconds on a busy computer.
  await audit("--static-only");
});

beforeEach(() => writeFiles(FILES));

afterAll(() => rmSync(checkout, { recursive: true, force: true }));

/** Runs the audit as a command started in the checkout. An error it doesn't handle rejects. */
async function audit(...args: string[]) {
  const { argv, exitCode } = process;
  const cwd = process.cwd();
  const printed = { stdout: "", stderr: "" };
  const spies = [
    vi.spyOn(console, "log").mockImplementation((line) => void (printed.stdout += `${line}\n`)),
    vi.spyOn(console, "error").mockImplementation((line) => void (printed.stderr += `${line}\n`)),
  ];
  process.exitCode = undefined;
  process.argv = [argv[0]!, "test-audit.ts", ...args];
  process.chdir(checkout);
  try {
    // The audit runs as it is imported, so each run imports a copy of its own.
    const tool = new URL(`../../src/tools/test-audit.ts?run=${++imports}`, import.meta.url);
    await import(tool.href);
    return { ...printed, status: process.exitCode ?? 0 };
  } finally {
    process.chdir(cwd);
    process.argv = argv;
    process.exitCode = exitCode;
    for (const spy of spies) spy.mockRestore();
  }
}

async function auditReport(report: string | object) {
  rmSync(auditPath, { force: true });
  writeFileSync(reportPath, typeof report === "string" ? report : JSON.stringify(report));
  return audit("--timings", reportPath, "--json", auditPath);
}

const entries = () => (JSON.parse(readFileSync(auditPath, "utf8")) as { entries: Entry[] }).entries;

const passed = fc.record({
  title: fc.constantFrom("draws a card", "100% of prices"),
  status: fc.constantFrom("passed", "passed", "skipped", "todo", "pending"),
  duration: fc.oneof(fc.nat(3_000), fc.constant(null)),
});
const times = fc.record({ startTime: fc.nat(1_000), ms: fc.nat(9_000) });
const fileResult = (name: string) =>
  fc
    .record({ times, assertionResults: fc.array(passed, { maxLength: 3 }) })
    .map(({ times: { startTime, ms }, assertionResults }): FileResult => ({
      ...{ name: join(checkout, name), status: "passed", message: "" },
      ...{ startTime, endTime: startTime + ms, assertionResults },
    }));
/** What Vitest saves for a run of these files that passed. */
const reportOf = (testResults: FileResult[]) => ({
  numTotalTests: testResults.flatMap((file) => file.assertionResults).length,
  numFailedTests: 0,
  numFailedTestSuites: 0,
  success: true,
  testResults,
});
const someFiles = (minLength: number) =>
  fc
    .shuffledSubarray(NAMES, { minLength })
    .chain((names) => fc.tuple(...names.map((name) => fileResult(name))));

describe("the test audit's reading of a saved report", { timeout: 60_000 }, () => {
  // Bug: a file that failed to load, or in afterAll, has no failed test, and passed (LCB-322).
  it("fails if the report marks a failure anywhere, and names a failed file and its reason", async () => {
    const MARKS = ["success", "tests", "files", "file", "test"] as const;
    const everySet = Array.from({ length: 2 ** MARKS.length }, (_, bits) =>
      MARKS.filter((_, n) => bits & (1 << n)),
    );
    await fc.assert(
      fc.asyncProperty(someFiles(1), fc.nat(), async (results, at) => {
        for (const marks of everySet) {
          const report = reportOf(structuredClone(results));
          const file = report.testResults[at % results.length]!;
          if (marks.includes("success")) report.success = false;
          if (marks.includes("tests")) report.numFailedTests = 1;
          if (marks.includes("files")) report.numFailedTestSuites = 1;
          if (marks.includes("file")) {
            file.status = "failed";
            file.message = "Could not clean up\n    at afterAll";
          }
          if (marks.includes("test")) {
            file.assertionResults.push({ title: "breaks", status: "failed", duration: 1 });
            report.numTotalTests++;
          }
          const run = await auditReport(report);
          expect(run.status, marks.join()).toBe(marks.length === 0 ? 0 : 1);
          if (marks.length === 0) expect(run.stderr).toBe("");
          const name = file.name.slice(checkout.length + 1);
          if (marks.includes("file")) expect(run.stderr).toContain(`${name}: Could not clean up`);
          if (marks.includes("test"))
            expect(run.stderr).toMatch(new RegExp(`${name}: .*1 failed test`));
        }
      }),
      { ...runs(1), endOnFailure: true },
    );
  });

  // Bug: another checkout's report showed every file at 0 ms and passed (LCB-322).
  it("uses the time of every file in it, or refuses it and names one it can't place", async () => {
    const strays = {
      gone: () => join(checkout, "test/gone.test.ts"),
      sibling: () => join(`${checkout}-sibling`, NAMES[0]!),
      outside: () => join(checkout, "one.test.ts"),
      repeated: undefined,
    };
    const kinds = Object.keys(strays) as (keyof typeof strays)[];
    const stray = fc.option(fc.constantFrom(...kinds), { freq: 2 });
    await fc.assert(
      fc.asyncProperty(someFiles(1), stray, fc.nat(), async (results, kind, at) => {
        const files = [...results];
        const one = files[at % files.length]!;
        const name = kind === null ? undefined : (strays[kind]?.() ?? one.name);
        if (name) files.splice(at % (files.length + 1), 0, { ...one, name });
        const run = await auditReport(reportOf(files));
        if (name) {
          expect(run).toMatchObject({ status: 1, stdout: "" });
          expect(run.stderr).toContain(
            kind === "repeated" ? name.slice(checkout.length + 1) : name,
          );
          return;
        }
        expect(run.status, run.stderr).toBe(0);
        const timed = entries().filter(({ runtime }) => runtime.timed);
        expect(
          timed.map(({ file, runtime }) => [file, runtime.durationMs, runtime.testCount]).sort(),
        ).toEqual(
          results
            .map((file) => [
              file.name.slice(checkout.length + 1),
              file.endTime - file.startTime,
              file.assertionResults.length,
            ])
            .sort(),
        );
      }),
      runs(16),
    );
  });

  // Bug: a cut-off file or a missing time printed NaN or a stack trace (LCB-322).
  it("prints only real numbers, or refuses a damaged report in one line that names it", async () => {
    type Json = Record<string, unknown> | unknown[];
    /** Every place in the report, as the object that holds it and its key there. */
    const placesIn = (value: unknown): [Json, string][] =>
      typeof value === "object" && value !== null
        ? Object.keys(value).flatMap((key) => {
            const holder = value as Json;
            return [[holder, key], ...placesIn((holder as Record<string, unknown>)[key])] as [
              Json,
              string,
            ][];
          })
        : [];
    const damage = fc.oneof(
      fc.record({
        kind: fc.constant("value" as const),
        at: fc.nat(),
        value: fc.constantFrom<unknown>(undefined, null, "text", "", -1, 1.5, true, [], {}, 1e308),
      }),
      fc.record({ kind: fc.constant("cut" as const), at: fc.nat() }),
      fc.record({ kind: fc.constantFrom("backwards" as const, "count" as const), at: fc.nat() }),
    );
    await fc.assert(
      fc.asyncProperty(someFiles(1), damage, async (results, harm) => {
        const report = reportOf(structuredClone(results));
        let text: string | undefined;
        if (harm.kind === "value") {
          const places = placesIn(report);
          const [holder, key] = places[harm.at % places.length]!;
          (holder as Record<string, unknown>)[key] = harm.value;
        } else if (harm.kind === "cut") {
          const whole = JSON.stringify(report);
          text = whole.slice(0, harm.at % whole.length);
        } else if (harm.kind === "backwards") {
          const file = report.testResults[harm.at % results.length]!;
          file.endTime = file.startTime - 1;
        } else report.numTotalTests += 1 + (harm.at % 3);

        const run = await auditReport(text ?? report);
        const refused = run.stdout === "";
        if (harm.kind !== "value") expect(refused, JSON.stringify(harm)).toBe(true);
        if (refused) {
          expect(run.status).toBe(1);
          expect(run.stderr).toMatch(/^[^\n]+\n$/);
          expect(run.stderr).toContain(reportPath);
          return;
        }
        expect(run.stdout).not.toMatch(/NaN|Infinity|undefined|null|-\d/);
        for (const { runtime } of entries())
          for (const value of Object.values(runtime).filter((one) => typeof one !== "boolean"))
            if (!Array.isArray(value)) expect(value).toBeGreaterThanOrEqual(0);
      }),
      runs(60),
    );
  });

  // Bug: a file the report leaves out showed as 0 tests in 0 ms (LCB-323).
  it("calls a file untimed exactly when the report leaves it out, and gives it no test count", async () => {
    await fc.assert(
      fc.asyncProperty(fc.option(someFiles(0), { freq: 6 }), async (results) => {
        const run = results ? await auditReport(reportOf(results)) : await audit("--static-only");
        expect(run.status, run.stderr).toBe(0);
        for (const name of NAMES) {
          const row = run.stdout.split("\n").find((line) => line.includes(` ${name} `))!;
          const result = results?.find((file) => file.name === join(checkout, name));
          const [, , time, tests] = row.trim().split(/\s+/);
          expect([time, tests], row).toEqual(
            result
              ? [`${result.endTime - result.startTime}ms`, `${result.assertionResults.length}`]
              : ["untimed", "-"],
          );
          const counted = result ? [`${result.assertionResults.length} tests`] : [];
          expect(row.match(/\d+ tests/g) ?? [], row).toEqual(
            name === NAMES[2] || name === NAMES[3] ? counted : [],
          );
        }
      }),
      runs(12),
    );
  });
});

describe("the test audit's advice about a file", { timeout: 60_000 }, () => {
  // Lines that change the score, and lines that only read files.
  const LINES = [
    'spawnSync("git", ["status"]);',
    'spawnSync("git", ["diff"]);',
    "await new Promise((done) => setTimeout(done, 1_000));",
    "expect(() => spawnSync()).toThrow();",
    'it("later", () => {});',
    "it.each([1])(String, (n) => expect(n).toBe(1));",
  ];
  const READS = ["readFileSync", "readdirSync", "globSync", "existsSync", "readlinkSync"];
  const IMPORTS = [
    'import { rows } from "@/db/query";',
    'import { HOOK } from "../src/tools/pre-push";',
    'import { search } from "../../src/db/search/engine";',
    'import { readFileSync } from "node:fs";',
    "// Imports nothing of ours.",
  ];
  const slow = (name: string, ms: number, slowest: number): FileResult => ({
    ...{ name: join(checkout, `test/${name}.test.ts`), status: "passed", message: "" },
    ...{ startTime: 0, endTime: ms },
    assertionResults: [{ title: "runs", status: "passed", duration: Math.min(ms, slowest) }],
  });
  const measured = fc.record({
    lines: fc.array(fc.constantFrom(...LINES), { maxLength: 10 }),
    ms: fc.constantFrom(5, 999, 1_000, 1_999, 2_000, 4_000, 8_000, 20_000),
    slowest: fc.constantFrom(5, 1_000, 5_000),
  });

  // Bugs: a slow test that runs commands was to be deleted because it imports no shipped code,
  // and one that reads three files scored as if it scanned the repository (LCB-323).
  it("depends on its cost and its text, but on no import and no number of files it reads", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(measured, { minLength: 1, maxLength: 4 }),
        fc.shuffledSubarray(IMPORTS, { minLength: 2, maxLength: 2 }),
        fc.array(fc.constantFrom(...READS), { minLength: 1, maxLength: 20 }),
        async (files, [first, second], reads) => {
          const variants = files.flatMap(({ lines, ms, slowest }, n) => {
            const body = (start: string, end: string) => [start, ...lines, end, ""].join("\n");
            const calls = reads.map((read) => `${read}(".");`).join(" ");
            return [
              { name: `plain-${n}`, text: body(first!, "//"), ms, slowest },
              { name: `imports-${n}`, text: body(second!, "//"), ms, slowest },
              { name: `reads-${n}`, text: body(first!, calls), ms, slowest },
            ];
          });
          writeFiles(Object.fromEntries(variants.map(({ name, text }) => [name, text])));
          const report = reportOf(variants.map(({ name, ms, slowest }) => slow(name, ms, slowest)));
          const run = await auditReport(report);
          expect(run.status, run.stderr).toBe(0);
          const byFile = new Map(entries().map((entry) => [entry.file, entry]));
          for (const n of files.keys()) {
            const [plain, others, reading] = ["plain", "imports", "reads"].map((kind) => {
              const {
                verdict,
                score,
                reasons,
                static: found,
              } = byFile.get(`test/${kind}-${n}.test.ts`)!;
              return { advice: { verdict, score, reasons }, reads: Number(found.repoScanSignals) };
            });
            expect(plain!.advice.verdict).toMatch(/^(?:TRIM|REVIEW|KEEP)$/);
            expect(others!.advice).toEqual(plain!.advice);
            expect(reading!.advice).toEqual(plain!.advice);
            expect(reading!.reads - plain!.reads).toBe(reads.length);
          }
        },
      ),
      {
        ...runs(12),
        examples: [
          [
            [{ lines: [], ms: 5, slowest: 5 }],
            [IMPORTS[4]!, IMPORTS[0]!],
            ["readFileSync", "readFileSync", "readFileSync"],
          ],
        ],
      },
    );
  });
});
