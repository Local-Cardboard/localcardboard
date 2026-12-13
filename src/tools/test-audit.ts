import { spawnSync } from "node:child_process";
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import ts from "typescript";

const ROOT = process.cwd();

const USAGE = `Usage: npm run audit:tests -- [options]

Audits test/**/*.test.{ts,tsx} for timing bottlenecks, flakiness risks, and static bloat signals.

Options:
  --static-only      Skip running Vitest; score static AST signals only.
  --timings <path>   Read a Vitest JSON report saved in this checkout instead of running Vitest.
  --json <path>      Write the full machine-readable audit report to <path>.
  -h, --help         Show this help text.
`;

type TargetKind = "product" | "dev-tool" | "meta-no-product";
type Verdict = "PURGE" | "TRIM" | "REVIEW" | "KEEP";

interface SlowTest {
  file: string;
  title: string;
  durationMs: number;
}

interface StaticMetrics {
  lines: number;
  productImports: string[];
  toolImports: string[];
  targetKind: TargetKind;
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

interface VitestAssertion {
  fullName?: string;
  title?: string;
  status?: string;
  duration?: number | null;
}

interface VitestFileResult {
  name: string;
  status: string;
  message?: string;
  startTime: number;
  endTime: number;
  assertionResults: VitestAssertion[];
}

interface VitestReport {
  success: boolean;
  numTotalTests: number;
  testResults: VitestFileResult[];
}

// A report the audit can't trust: it says why and how to get one it can.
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

const PRODUCT_TEST_HELPERS = new Set([
  "./search-data",
  "./search-set-data",
  "./search-fixtures",
  "./scryfall-fixtures",
  "./tag-fixtures",
  "./mtgjson-fixtures",
  "./import-helpers",
]);

function classifyTarget(
  productImports: string[],
  toolImports: string[],
  testHelperImports: string[],
): TargetKind {
  if (productImports.length > 0) return "product";
  if (testHelperImports.some((spec) => PRODUCT_TEST_HELPERS.has(spec))) return "product";
  if (toolImports.length > 0) return "dev-tool";
  return "meta-no-product";
}

function analyzeStatic(file: string): StaticMetrics {
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n").length;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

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

    ts.forEachChild(node, visit);
  }

  visit(source);

  const productImports = imports.filter(
    (spec) =>
      (spec.startsWith("@/") && !spec.startsWith("@/tools/")) ||
      (spec.includes("/src/") && !spec.includes("/src/tools/")),
  );
  const toolImports = imports.filter(
    (spec) =>
      spec.startsWith("@/tools/") || spec.includes("/src/tools/") || spec.includes("../.github/"),
  );
  const testHelperImports = imports.filter((spec) => spec.startsWith("./"));
  if (testHelperImports.some((spec) => DB_HELPERS.has(spec))) usesDb = true;

  return {
    lines,
    productImports,
    toolImports,
    targetKind: classifyTarget(productImports, toolImports, testHelperImports),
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

  if (stat.targetKind !== "product") {
    score += 45;
    reasons.push(`non-product:${stat.targetKind}`);
  }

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

  if (stat.repoScanSignals >= 3 && stat.productImports.length === 0) {
    score += 15;
    reasons.push(`repo-scan-fence(${stat.repoScanSignals} fs reads)`);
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
    reasons.push(
      `bloat(${runtime.testCount} tests, ${stat.lines} lines, ${stat.tableExpansions} tables)`,
    );
  }

  if (runtime.skippedCount > 0) {
    reasons.push(`skipped(${runtime.skippedCount}/${runtime.testCount})`);
  }

  // A file exercising shipped product code is at most a TRIM candidate unless it has
  // empty test bodies; timing/bloat flags mean optimize, not delete wholesale.
  const cap = stat.targetKind === "product" && stat.emptyTestBodies === 0 ? 55 : 100;
  const clamped = Math.min(cap, score);
  let verdict: Verdict;
  if (clamped >= 60) verdict = "PURGE";
  else if (clamped >= 30) verdict = "TRIM";
  else if (clamped >= 15) verdict = "REVIEW";
  else verdict = "KEEP";

  return { file, verdict, score: clamped, reasons, static: stat, runtime };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

// Checks only the fields the audit reads, so a report cut short or from another tool is
// refused instead of read as zero tests.
function reportProblem(report: unknown): string | undefined {
  if (!isRecord(report)) return "it is not a JSON object";
  if (typeof report.success !== "boolean") return "success is not true or false";
  if (!isNumber(report.numTotalTests)) return "numTotalTests is not a number";
  if (!Array.isArray(report.testResults)) return "testResults is not a list";
  for (const [index, file] of report.testResults.entries()) {
    const where = `testResults[${index}]`;
    if (!isRecord(file)) return `${where} is not an object`;
    if (typeof file.name !== "string" || !isAbsolute(file.name)) {
      return `${where}.name is not an absolute path`;
    }
    if (!isNumber(file.startTime) || !isNumber(file.endTime) || file.endTime < file.startTime) {
      return `${file.name} has no start and end time`;
    }
    if (typeof file.status !== "string") return `${file.name} has no status`;
    if (file.message !== undefined && typeof file.message !== "string") {
      return `${file.name} has a message that is not text`;
    }
    if (!Array.isArray(file.assertionResults)) return `${file.name} has no list of tests`;
    for (const test of file.assertionResults) {
      if (!isRecord(test) || typeof test.status !== "string") {
        return `${file.name} has a test with no status`;
      }
      const duration = test.duration ?? 0;
      if (!isNumber(duration) || duration < 0) return `${file.name} has a test with a bad duration`;
    }
  }
  return undefined;
}

function readReport(path: string): VitestReport {
  let report: unknown;
  let problem: string | undefined;
  try {
    report = JSON.parse(readFileSync(path, "utf8"));
    problem = reportProblem(report);
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error);
  }
  if (problem !== undefined) {
    throw new AuditRefusal(
      `${path} is not a Vitest JSON report: ${problem}. Save one with vitest run --reporter=json --outputFile=<path>, or run the audit without --timings.`,
    );
  }
  return report as VitestReport;
}

function fileFailure(file: string, message: string, failedTests: number): string {
  const parts = [message.split("\n")[0]!.trim()].filter(Boolean);
  if (failedTests > 0) parts.push(`${failedTests} failed test${failedTests === 1 ? "" : "s"}`);
  return `${file}: ${parts.length > 0 ? parts.join("; ") : "failed"}`;
}

function runVitestTimings(): {
  report: VitestReport;
  exitStatus: number;
  cleanup: () => void;
} {
  const workDir = mkdtempSync(join(tmpdir(), "lcb-test-audit-"));
  const jsonPath = join(workDir, "vitest.json");
  console.error("Running Vitest to capture per-test timings...");
  const result = spawnSync(
    resolve("node_modules/.bin/vitest"),
    ["run", "--reporter=json", `--outputFile=${jsonPath}`],
    {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  if (!existsSync(jsonPath)) {
    rmSync(workDir, { recursive: true, force: true });
    throw new AuditRefusal(`Vitest did not produce a JSON report (exit ${String(result.status)}).`);
  }
  return {
    report: readReport(jsonPath),
    exitStatus: result.status ?? 1,
    cleanup: () => rmSync(workDir, { recursive: true, force: true }),
  };
}

function printReport(entries: AuditEntry[], totalTests: number): void {
  const totalLines = entries.reduce((sum, entry) => sum + entry.static.lines, 0);
  const totalMs = entries.reduce((sum, entry) => sum + entry.runtime.durationMs, 0);
  const dbFiles = entries.filter((entry) => entry.static.usesDb).length;
  const byVerdict = {
    PURGE: entries.filter((entry) => entry.verdict === "PURGE"),
    TRIM: entries.filter((entry) => entry.verdict === "TRIM"),
    REVIEW: entries.filter((entry) => entry.verdict === "REVIEW"),
    KEEP: entries.filter((entry) => entry.verdict === "KEEP"),
  };

  console.log("=== LOCAL CARDBOARD TEST AUDIT (TIMING + STATIC SIGNALS) ===");
  console.log(
    `Files: ${entries.length} (${dbFiles} DB) | Tests: ${totalTests} | Lines: ${totalLines} | Sum worker time: ${(totalMs / 1000).toFixed(1)}s`,
  );
  for (const [verdict, list] of Object.entries(byVerdict)) {
    const tests = list.reduce((sum, entry) => sum + entry.runtime.testCount, 0);
    const lines = list.reduce((sum, entry) => sum + entry.static.lines, 0);
    const ms = list.reduce((sum, entry) => sum + entry.runtime.durationMs, 0);
    console.log(
      `  ${verdict.padEnd(6)}: ${String(list.length).padStart(3)} files | ${String(tests).padStart(4)} tests | ${String(lines).padStart(5)} lines | ${(ms / 1000).toFixed(1).padStart(5)}s`,
    );
  }

  console.log(
    "\nSCORE VERDICT  TIME   TESTS LINES DB  FILE                                    REASONS",
  );
  for (const entry of entries) {
    const dbCol = entry.static.usesDb ? "yes" : "no ";
    console.log(
      `${String(entry.score).padStart(5)} ${entry.verdict.padEnd(6)} ${String(entry.runtime.durationMs).padStart(6)}ms ${String(entry.runtime.testCount).padStart(5)} ${String(entry.static.lines).padStart(5)} ${dbCol} ${entry.file.padEnd(39)} ${entry.reasons.join("; ")}`,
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

const { values } = parseArgs({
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
  process.exit(0);
}

const testFiles = globSync("test/**/*.test.{ts,tsx}").sort();
let vitestReport: VitestReport | undefined;
let vitestExitStatus = 0;
let cleanup: (() => void) | undefined;

try {
  if (values.timings) {
    vitestReport = readReport(values.timings);
  } else if (!values["static-only"]) {
    const run = runVitestTimings();
    vitestReport = run.report;
    vitestExitStatus = run.exitStatus;
    cleanup = run.cleanup;
  }

  const runtimeByFile = new Map<string, RuntimeMetrics>();
  const failures: string[] = [];
  if (vitestReport) {
    const knownFiles = new Set(testFiles);
    const unknownFiles: string[] = [];
    for (const result of vitestReport.testResults) {
      const rel = relative(ROOT, result.name).replaceAll("\\", "/");
      if (!knownFiles.has(rel)) {
        unknownFiles.push(result.name);
        continue;
      }
      const durationMs = Math.max(0, Math.round(result.endTime - result.startTime));
      const assertions = result.assertionResults;
      let passedCount = 0;
      let failedCount = 0;
      let skippedCount = 0;
      let slowestTestMs = 0;
      const slowTests: SlowTest[] = [];
      for (const assertion of assertions) {
        if (assertion.status === "passed") passedCount++;
        if (assertion.status === "failed") failedCount++;
        if (assertion.status === "pending" || assertion.status === "skipped") skippedCount++;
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
        durationMs,
        testCount: assertions.length,
        passedCount,
        failedCount,
        skippedCount,
        slowestTestMs,
        slowTests,
      });
      if (result.status === "failed") {
        failures.push(fileFailure(rel, result.message ?? "", failedCount));
      }
    }
    if (unknownFiles.length > 0) {
      throw new AuditRefusal(
        `${values.timings ?? "Vitest's report"} times ${unknownFiles.length} test file(s) this checkout does not have, such as ${unknownFiles[0]}. It may come from another checkout, or the files moved since it was saved. Run the audit in the checkout that saved it, or run it without --timings to time this checkout.`,
      );
    }
    if (failures.length === 0 && !vitestReport.success) {
      failures.push("Vitest marked the run failed without naming a failed test file.");
    }
  }
  if (failures.length === 0 && vitestExitStatus !== 0) {
    failures.push(`Vitest exited with status ${vitestExitStatus}.`);
  }

  const emptyRuntime: RuntimeMetrics = {
    durationMs: 0,
    testCount: 0,
    passedCount: 0,
    failedCount: 0,
    skippedCount: 0,
    slowestTestMs: 0,
    slowTests: [],
  };

  const entries = testFiles
    .map((file) => scoreEntry(file, analyzeStatic(file), runtimeByFile.get(file) ?? emptyRuntime))
    .sort((a, b) => b.score - a.score || b.runtime.durationMs - a.runtime.durationMs);

  const totalTests = vitestReport?.numTotalTests ?? 0;
  if (values.json) {
    writeFileSync(
      values.json,
      JSON.stringify({ totalFiles: entries.length, totalTests, failures, entries }, null, 2),
    );
  }
  printReport(entries, totalTests);

  if (failures.length > 0) {
    const lines = failures.map((failure) => `  ${failure}`);
    console.error(
      `\nVitest reported a failed run. Fix it and audit again before trusting these timings:\n${lines.join("\n")}`,
    );
    process.exitCode = 1;
  }
} catch (error) {
  if (!(error instanceof AuditRefusal)) throw error;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  cleanup?.();
}
