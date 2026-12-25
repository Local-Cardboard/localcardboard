import { spawnSync } from "node:child_process";
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import * as ts from "typescript/ast";
import { API } from "typescript/sync";
import { z } from "zod";
import { apiBin } from "./api-paths.ts";

function defaultRoot(): string {
  return existsSync("apps/api/package.json") ? resolve("apps/api") : process.cwd();
}

const USAGE = `Usage: npm run audit:tests -- [options]

Audits test/**/*.test.{ts,tsx} for timing bottlenecks, flakiness risks, and static bloat signals.

Options:
  --static-only      Skip running Vitest; score static AST signals only.
  --timings <path>   Read a Vitest JSON report saved in this checkout instead of running Vitest.
                     Check Vitest's exit status too. Its report can omit global teardown errors.
  --json <path>      Write the full machine-readable audit report to <path>.
  -h, --help         Show this help text.
`;

type Verdict = "TRIM" | "REVIEW" | "KEEP";

interface SlowTest {
  file: string;
  title: string;
  durationMs: number;
}

interface StaticMetrics {
  lines: number;
  productImports: string[];
  usesDb: boolean;
  subprocessCalls: number;
  realWaitSignals: number;
  repoScanSignals: number;
  tableExpansions: number;
  emptyTestBodies: number;
  bareToThrowCalls: number;
  customTimeoutMaxMs: number;
}

interface RuntimeMetrics {
  timed: boolean;
  durationMs: number;
  testCount: number;
  passedCount: number;
  failedCount: number;
  skippedCount: number;
  slowestTestMs: number;
  slowTests: SlowTest[];
}

interface AuditEntry {
  file: string;
  verdict: Verdict;
  score: number;
  reasons: string[];
  static: StaticMetrics;
  runtime: RuntimeMetrics;
}

const testResult = z.object({
  fullName: z.string().optional(),
  title: z.string().optional(),
  status: z.enum(["passed", "failed", "skipped", "pending", "todo"]),
  duration: z.number().nonnegative().nullish(),
});

const fileResult = z
  .object({
    name: z.string().refine(isAbsolute, "expected an absolute test file path"),
    status: z.enum(["passed", "failed"]),
    message: z.string().optional(),
    startTime: z.number(),
    endTime: z.number(),
    assertionResults: z.array(testResult),
  })
  .refine((file) => file.endTime >= file.startTime, "file ended before it started");

const vitestReportShape = z
  .object({
    success: z.boolean(),
    numTotalTests: z.int().nonnegative(),
    numFailedTests: z.int().nonnegative(),
    numFailedTestSuites: z.int().nonnegative(),
    testResults: z.array(fileResult),
  })
  .refine(
    (run) =>
      run.numTotalTests ===
      run.testResults.reduce((total, file) => total + file.assertionResults.length, 0),
    "test count differs from the recorded results",
  );

type VitestReport = z.infer<typeof vitestReportShape>;

class AuditRefusal extends Error {}

const SUBPROCESS_CALLEES = new Set([
  "execFile",
  "execFileSync",
  "execSync",
  "spawn",
  "spawnSync",
  "fork",
  "runCommand",
  "runImportCommand",
  "runDamagedImport",
]);

const REPO_SCAN_CALLEES = new Set([
  "readFileSync",
  "readdirSync",
  "globSync",
  "existsSync",
  "readlinkSync",
  "readRepoFile",
]);

const DB_HELPERS = new Set(["./db", "./search-data", "./search-set-data", "./import-helpers"]);

const DB_IDENTIFIERS = new Set([
  "openTestDatabase",
  "withTestDatabase",
  "searchData",
  "searchSetData",
  "getDb",
  "resetScryfall",
  "resetShops",
  "resetTags",
  "hasRealPostgres",
]);

function analyzeStatic(parser: API, root: string, file: string): StaticMetrics {
  const text = readFileSync(join(root, file), "utf8");
  const lines = text.split("\n").length;
  using parsed = parser.createSourceFile(file, text);

  const imports: string[] = [];
  let usesDb = false;
  let subprocessCalls = 0;
  let realWaitSignals = 0;
  let repoScanSignals = 0;
  let tableExpansions = 0;
  let emptyTestBodies = 0;
  let bareToThrowCalls = 0;
  let customTimeoutMaxMs = 0;
  let importsChildProcess = false;
  let importsTimersDelay = false;

  function calleeName(expr: ts.Expression): string {
    if (ts.isIdentifier(expr)) return expr.text;
    if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
    return "";
  }

  function isTestCallbackEmpty(fn: ts.Expression): boolean {
    if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return false;
    if (!ts.isBlock(fn.body)) return false;
    return fn.body.statements.length === 0;
  }

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      imports.push(spec);
      if (spec === "node:child_process" || spec === "child_process") importsChildProcess = true;
      if (spec === "node:timers/promises") importsTimersDelay = true;
    }

    if (ts.isIdentifier(node) && DB_IDENTIFIERS.has(node.text)) {
      usesDb = true;
    }

    if (
      (ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node)) &&
      node.text.includes("pg_sleep")
    ) {
      realWaitSignals++;
    }

    if (ts.isCallExpression(node)) {
      if (
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments.length >= 1 &&
        ts.isStringLiteral(node.arguments[0]!)
      ) {
        imports.push(node.arguments[0]!.text);
      }
      const name = calleeName(node.expression);
      if (
        SUBPROCESS_CALLEES.has(name) ||
        (name === "exec" && ts.isIdentifier(node.expression) && importsChildProcess)
      ) {
        subprocessCalls++;
      }
      if (
        name === "setTimeout" ||
        name === "setInterval" ||
        (name === "delay" && importsTimersDelay)
      ) {
        realWaitSignals++;
      }
      if (REPO_SCAN_CALLEES.has(name)) repoScanSignals++;

      if (
        (name === "it" || name === "test") &&
        node.arguments.length >= 2 &&
        node.arguments.some((arg) => isTestCallbackEmpty(arg))
      ) {
        emptyTestBodies++;
      }

      if (
        name === "toThrow" &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.arguments.length === 0
      ) {
        // Ignore `.not.toThrow()`, which legitimately takes no argument.
        const target = node.expression.expression;
        const negated = ts.isPropertyAccessExpression(target) && target.name.text === "not";
        if (!negated) bareToThrowCalls++;
      }

      if (ts.isPropertyAccessExpression(node.expression)) {
        const obj = calleeName(node.expression.expression);
        if (obj === "vi" && name === "waitFor") realWaitSignals++;
        if ((obj === "performance" || obj === "Date") && name === "now") realWaitSignals++;
        if (name === "each" && (obj === "it" || obj === "test" || obj === "describe")) {
          tableExpansions++;
        }
      }
    }

    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "timeout" &&
      ts.isNumericLiteral(node.initializer)
    ) {
      const value = Number(node.initializer.text);
      if (value > customTimeoutMaxMs) customTimeoutMaxMs = value;
    }

    node.forEachChild(visit);
  }

  visit(parsed.sourceFile);

  const productImports = imports.filter(
    (spec) =>
      (spec.startsWith("@/") && !spec.startsWith("@/tools/")) ||
      (spec.includes("/src/") && !spec.includes("/src/tools/")),
  );
  if (imports.some((spec) => DB_HELPERS.has(spec))) usesDb = true;

  return {
    lines,
    productImports,
    usesDb,
    subprocessCalls,
    realWaitSignals,
    repoScanSignals,
    tableExpansions,
    emptyTestBodies,
    bareToThrowCalls,
    customTimeoutMaxMs,
  };
}

function scoreEntry(file: string, stat: StaticMetrics, runtime: RuntimeMetrics): AuditEntry {
  let score = 0;
  const reasons: string[] = [];

  if (stat.emptyTestBodies > 0) {
    score += 25;
    reasons.push(`empty-test-body(${stat.emptyTestBodies})`);
  }

  if (stat.bareToThrowCalls >= 2) {
    score += 10;
    reasons.push(`bare-toThrow(${stat.bareToThrowCalls})`);
  }

  if (stat.realWaitSignals > 0 && runtime.durationMs >= 2_000) {
    score += 25;
    reasons.push(`real-clock-wait(${stat.realWaitSignals} signals, ${runtime.durationMs}ms)`);
  } else if (stat.realWaitSignals > 0 && runtime.slowestTestMs >= 1_000) {
    score += 15;
    reasons.push(`real-clock-wait(max ${runtime.slowestTestMs}ms)`);
  }

  if (stat.subprocessCalls >= 2 && runtime.durationMs >= 1_000) {
    score += 20;
    reasons.push(`subprocess-heavy(${stat.subprocessCalls} calls, ${runtime.durationMs}ms)`);
  }

  if (runtime.durationMs >= 8_000) {
    score += 18;
    reasons.push(`very-slow(${(runtime.durationMs / 1000).toFixed(1)}s)`);
  } else if (runtime.durationMs >= 4_000) {
    score += 10;
    reasons.push(`slow(${(runtime.durationMs / 1000).toFixed(1)}s)`);
  }

  if (stat.customTimeoutMaxMs >= 30_000) {
    score += 8;
    reasons.push(`high-timeout(${stat.customTimeoutMaxMs}ms)`);
  }

  if (runtime.testCount >= 80 || stat.lines >= 900 || stat.tableExpansions >= 6) {
    score += 12;
    const tests = runtime.timed ? `${runtime.testCount} tests, ` : "";
    reasons.push(`bloat(${tests}${stat.lines} lines, ${stat.tableExpansions} tables)`);
  }

  if (runtime.skippedCount > 0) {
    reasons.push(`skipped(${runtime.skippedCount}/${runtime.testCount})`);
  }

  let verdict: Verdict;
  if (score >= 30) verdict = "TRIM";
  else if (score >= 15) verdict = "REVIEW";
  else verdict = "KEEP";

  return { file, verdict, score, reasons, static: stat, runtime };
}

function readReport(path: string): VitestReport {
  function refuse(reason: string): never {
    throw new AuditRefusal(
      `Cannot use the Vitest report at ${path}. ${reason}. Save a new report with vitest run --reporter=json --outputFile=<path>, or run the audit without --timings.`,
    );
  }

  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return refuse("Could not read the file as JSON");
  }
  const parsed = vitestReportShape.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return refuse(`${issue.path.join(".") || "report"}: ${issue.message}`);
  }
  return parsed.data;
}

function fileFailure(file: string, message: string, failedTests: number): string {
  const parts = [message.split("\n")[0]!.trim()].filter(Boolean);
  if (failedTests > 0) parts.push(`${failedTests} failed test${failedTests === 1 ? "" : "s"}`);
  return `${file}: ${parts.length > 0 ? parts.join("; ") : "failed"}`;
}

function runVitestTimings(root: string): {
  report: VitestReport;
  exitStatus: number;
} {
  const workDir = mkdtempSync(join(tmpdir(), "lcb-test-audit-"));
  const jsonPath = join(workDir, "vitest.json");
  console.error("Running Vitest to capture per-test timings...");
  try {
    const result = spawnSync(
      apiBin("vitest"),
      ["run", "--reporter=json", `--outputFile=${jsonPath}`],
      { cwd: root, stdio: ["ignore", "ignore", "inherit"] },
    );
    if (!existsSync(jsonPath)) {
      throw new AuditRefusal(
        `Vitest did not produce a JSON report (exit ${String(result.status)}).`,
      );
    }
    return { report: readReport(jsonPath), exitStatus: result.status ?? 1 };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function printReport(entries: AuditEntry[], totalTests: number | undefined): void {
  const totalLines = entries.reduce((sum, entry) => sum + entry.static.lines, 0);
  const totalMs = entries.reduce((sum, entry) => sum + entry.runtime.durationMs, 0);
  const timed = entries.filter((entry) => entry.runtime.timed).length;
  const dbFiles = entries.filter((entry) => entry.static.usesDb).length;
  const byVerdict = {
    TRIM: entries.filter((entry) => entry.verdict === "TRIM"),
    REVIEW: entries.filter((entry) => entry.verdict === "REVIEW"),
    KEEP: entries.filter((entry) => entry.verdict === "KEEP"),
  };

  console.log("=== LOCAL CARDBOARD TEST AUDIT ===");
  console.log(`Files: ${entries.length} (${dbFiles} DB) | Lines: ${totalLines}`);
  if (totalTests === undefined) console.log("Static checks only");
  else
    console.log(
      `Timed ${timed} of ${entries.length} files | Tests: ${totalTests} | Sum worker time: ${(totalMs / 1000).toFixed(1)}s`,
    );
  for (const [verdict, list] of Object.entries(byVerdict)) {
    const tests = list.reduce((sum, entry) => sum + entry.runtime.testCount, 0);
    const lines = list.reduce((sum, entry) => sum + entry.static.lines, 0);
    const ms = list.reduce((sum, entry) => sum + entry.runtime.durationMs, 0);
    const timing =
      totalTests === undefined
        ? ""
        : ` | ${String(tests).padStart(4)} tests | ${(ms / 1000).toFixed(1).padStart(5)}s`;
    console.log(
      `  ${verdict.padEnd(6)}: ${String(list.length).padStart(3)} files | ${String(lines).padStart(5)} lines${timing}`,
    );
  }

  console.log(
    "\nSCORE VERDICT  TIME   TESTS LINES DB  FILE                                    REASONS",
  );
  for (const entry of entries) {
    const dbCol = entry.static.usesDb ? "yes" : "no ";
    const time = entry.runtime.timed ? `${entry.runtime.durationMs}ms` : "untimed";
    const tests = entry.runtime.timed ? String(entry.runtime.testCount) : "-";
    console.log(
      `${String(entry.score).padStart(5)} ${entry.verdict.padEnd(6)} ${time.padStart(8)} ${tests.padStart(5)} ${String(entry.static.lines).padStart(5)} ${dbCol} ${entry.file.padEnd(39)} ${entry.reasons.join("; ")}`,
    );
  }

  const allSlowTests = entries
    .flatMap((entry) => entry.runtime.slowTests)
    .sort((a, b) => b.durationMs - a.durationMs);
  if (allSlowTests.length > 0) {
    console.log(`\n=== SLOWEST INDIVIDUAL TESTS (>= 500ms, top 40 of ${allSlowTests.length}) ===`);
    for (const test of allSlowTests.slice(0, 40)) {
      console.log(
        `  ${String(test.durationMs).padStart(6)}ms  ${test.file} :: ${test.title.slice(0, 88)}`,
      );
    }
  }
}

export function runTestAudit(
  args: string[] = process.argv.slice(2),
  options: { root?: string; parser?: API } = {},
): number {
  const { values } = parseArgs({
    args,
    options: {
      timings: { type: "string" },
      "static-only": { type: "boolean", default: false },
      json: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
  });

  if (values.help) {
    console.log(USAGE);
    return 0;
  }

  const root = options.root ?? defaultRoot();
  const testFiles = globSync("test/**/*.test.{ts,tsx}", { cwd: root }).sort();
  let vitestReport: VitestReport | undefined;
  let vitestExitStatus = 0;

  try {
    if (values.timings) {
      vitestReport = readReport(values.timings);
    } else if (!values["static-only"]) {
      const run = runVitestTimings(root);
      vitestReport = run.report;
      vitestExitStatus = run.exitStatus;
    }

    const runtimeByFile = new Map<string, RuntimeMetrics>();
    const failures: string[] = [];
    if (vitestReport) {
      const knownFiles = new Set(testFiles);
      const unknownFiles: string[] = [];
      for (const result of vitestReport.testResults) {
        const rel = relative(root, result.name).replaceAll("\\", "/");
        if (!knownFiles.has(rel)) {
          unknownFiles.push(result.name);
          continue;
        }
        if (runtimeByFile.has(rel)) {
          throw new AuditRefusal(
            `${values.timings ?? "Vitest's report"} names ${rel} twice. Use a report that measures each file once.`,
          );
        }
        const durationMs = Math.round(result.endTime - result.startTime);
        const assertions = result.assertionResults;
        let passedCount = 0;
        let failedCount = 0;
        let skippedCount = 0;
        let slowestTestMs = 0;
        const slowTests: SlowTest[] = [];
        for (const assertion of assertions) {
          if (assertion.status === "passed") passedCount++;
          if (assertion.status === "failed") failedCount++;
          if (
            assertion.status === "pending" ||
            assertion.status === "skipped" ||
            assertion.status === "todo"
          )
            skippedCount++;
          const ms = Math.round(assertion.duration ?? 0);
          if (ms > slowestTestMs) slowestTestMs = ms;
          if (ms >= 500) {
            slowTests.push({
              file: rel,
              title: assertion.fullName ?? assertion.title ?? "",
              durationMs: ms,
            });
          }
        }
        runtimeByFile.set(rel, {
          timed: true,
          durationMs,
          testCount: assertions.length,
          passedCount,
          failedCount,
          skippedCount,
          slowestTestMs,
          slowTests,
        });
        if (result.status === "failed" || failedCount > 0) {
          failures.push(fileFailure(rel, result.message ?? "", failedCount));
        }
      }
      if (unknownFiles.length > 0) {
        throw new AuditRefusal(
          `${values.timings ?? "Vitest's report"} times ${unknownFiles.length} test file(s) this checkout does not have, such as ${unknownFiles[0]}. It may come from another checkout, or the files moved since it was saved. Run the audit in the checkout that saved it, or run it without --timings to time this checkout.`,
        );
      }
      if (
        failures.length === 0 &&
        (!vitestReport.success ||
          vitestReport.numFailedTests > 0 ||
          vitestReport.numFailedTestSuites > 0)
      ) {
        failures.push("Vitest marked the run failed without naming a failed test file.");
      }
    }
    if (failures.length === 0 && vitestExitStatus !== 0) {
      failures.push(`Vitest exited with status ${vitestExitStatus}.`);
    }

    const emptyRuntime: RuntimeMetrics = {
      timed: false,
      durationMs: 0,
      testCount: 0,
      passedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      slowestTestMs: 0,
      slowTests: [],
    };

    // Starts the compiler as a child process when the caller didn't provide one.
    let ownedParser: API | undefined;
    let entries: AuditEntry[];
    try {
      const parser = options.parser ?? (ownedParser = new API());
      entries = testFiles
        .map((file) =>
          scoreEntry(
            file,
            analyzeStatic(parser, root, file),
            runtimeByFile.get(file) ?? emptyRuntime,
          ),
        )
        .sort((a, b) => b.score - a.score || b.runtime.durationMs - a.runtime.durationMs);
    } finally {
      ownedParser?.[Symbol.dispose]();
    }

    const totalTests = vitestReport?.numTotalTests ?? 0;
    if (values.json) {
      writeFileSync(
        values.json,
        JSON.stringify({ totalFiles: entries.length, totalTests, failures, entries }, null, 2),
      );
    }
    printReport(entries, vitestReport?.numTotalTests);

    if (failures.length > 0) {
      const lines = failures.map((failure) => `  ${failure}`);
      console.error(
        `\nVitest reported a failed run. Fix it and audit again before trusting these timings:\n${lines.join("\n")}`,
      );
      return 1;
    }
    return 0;
  } catch (error) {
    if (!(error instanceof AuditRefusal)) throw error;
    console.error(error.message);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = runTestAudit(process.argv.slice(2));
}
