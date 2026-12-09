import { spawnSync } from "node:child_process";
import {
  existsSync,
  globSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import ts from "typescript";

const ROOT = process.cwd();

type TargetKind =
  | "meta-lint"
  | "meta-ci"
  | "meta-docs"
  | "meta-test-self"
  | "dev-tool"
  | "unshipped"
  | "product";

type Verdict = "PURGE" | "TRIM" | "REVIEW" | "KEEP";

interface SlowTest {
  file: string;
  title: string;
  durationMs: number;
}

interface StaticMetrics {
  lines: number;
  imports: string[];
  productImports: string[];
  toolImports: string[];
  testHelperImports: string[];
  targetKind: TargetKind;
  subprocessCalls: number;
  realWaitSignals: number;
  networkServers: number;
  repoScanSignals: number;
  mockCalls: number;
  tableExpansions: number;
  emptyTestBodies: number;
  usesFastCheck: boolean;
  usesDb: boolean;
  customTimeoutMaxMs: number;
}

interface RuntimeMetrics {
  durationMs: number;
  testCount: number;
  passedCount: number;
  skippedCount: number;
  slowestTestMs: number;
  slowTests: SlowTest[];
}

interface CoverageMetrics {
  productBlocks: number;
  uniqueProductBlocks: number;
  toolBlocks: number;
  productFilesHit: string[];
  uniqueProductFilesHit: string[];
}

interface AuditEntry {
  file: string;
  verdict: Verdict;
  score: number;
  reasons: string[];
  static: StaticMetrics;
  runtime: RuntimeMetrics;
  coverage: CoverageMetrics;
}

interface VitestAssertion {
  fullName?: string;
  title?: string;
  status?: string;
  duration?: number | null;
}

interface VitestFileResult {
  name: string;
  startTime: number;
  endTime: number;
  assertionResults: VitestAssertion[];
}

interface VitestReport {
  numTotalTests: number;
  numPassedTests: number;
  numFailedTests: number;
  numPendingTests: number;
  testResults: VitestFileResult[];
}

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

const UNSHIPPED_IMPORTS = new Set([
  "@/lib/http-client/moxfield",
  "@/lib/moxfield/deck",
  "@/lib/moxfield/gate",
  "@/lib/moxfield/pace",
  "@/lib/search/writer",
  "@/tools/machine-lock",
]);

const DB_IDENTIFIERS = new Set([
  "openTestDatabase",
  "searchSetData",
  "getDb",
  "resetScryfall",
  "resetShops",
  "hasRealPostgres",
]);

function classifyTarget(file: string, productImports: string[], toolImports: string[]): TargetKind {
  const name = basename(file);
  if (name.startsWith("lint-")) return "meta-lint";
  if (
    name.startsWith("ci-") ||
    name === "nightly-workflow.test.ts" ||
    name === "workflow-timeouts.test.ts" ||
    name === "pre-push.test.ts" ||
    name === "version-bump.test.ts" ||
    name === "typecheck-dev-types.test.ts"
  ) {
    return "meta-ci";
  }
  if (
    name === "doc-names.test.ts" ||
    name === "decision-references.test.ts" ||
    name === "agent-instructions.test.ts" ||
    name === "glossary.test.ts"
  ) {
    return "meta-docs";
  }
  if (
    name === "test-database.test.ts" ||
    name === "lcb-verify.test.ts" ||
    name === "verify-search-fallback.test.ts" ||
    name === "search-word-groups.test.ts" ||
    name === "scryfall-fences.test.ts"
  ) {
    return "meta-test-self";
  }
  if (
    name === "command-flags.test.ts" ||
    name === "scryfall-get.test.ts" ||
    name === "scryfall-search.test.ts" ||
    name === "scryfall-saved-answers.test.ts" ||
    name === "side-by-side.test.ts" ||
    name === "suggest-bench.test.ts" ||
    name === "suggest-eval.test.ts"
  ) {
    return "dev-tool";
  }
  if (
    name === "moxfield-gate.test.ts" ||
    name === "moxfield-transport.test.ts" ||
    name === "moxfield-fences.test.ts"
  ) {
    return "unshipped";
  }
  if (
    productImports.length > 0 &&
    productImports.every((spec) => UNSHIPPED_IMPORTS.has(spec)) &&
    toolImports.length === 0
  ) {
    return "unshipped";
  }
  if (productImports.length === 0 && toolImports.length > 0) {
    return "dev-tool";
  }
  return "product";
}

function analyzeStatic(file: string): StaticMetrics {
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n").length;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

  const imports: string[] = [];
  let subprocessCalls = 0;
  let realWaitSignals = 0;
  let networkServers = 0;
  let repoScanSignals = 0;
  let mockCalls = 0;
  let tableExpansions = 0;
  let emptyTestBodies = 0;
  let usesFastCheck = false;
  let usesDb = false;
  let customTimeoutMaxMs = 0;
  let importsChildProcess = false;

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
      if (spec === "fast-check") usesFastCheck = true;
      if (spec === "node:child_process" || spec === "child_process") importsChildProcess = true;
    }

    if (ts.isIdentifier(node)) {
      if (DB_IDENTIFIERS.has(node.text)) usesDb = true;
    }

    if (ts.isCallExpression(node)) {
      const name = calleeName(node.expression);
      if (
        SUBPROCESS_CALLEES.has(name) ||
        (name === "exec" && ts.isIdentifier(node.expression) && importsChildProcess)
      ) {
        subprocessCalls++;
      }
      if (name === "setTimeout" || name === "setInterval") realWaitSignals++;
      if (name === "createServer" || name === "startMoxfieldStandIn") networkServers++;
      if (REPO_SCAN_CALLEES.has(name)) repoScanSignals++;

      // Detect empty `it("...", () => {})` or `test("...", () => {})` blocks.
      if (
        (name === "it" || name === "test") &&
        node.arguments.length >= 2 &&
        node.arguments.some((arg) => isTestCallbackEmpty(arg))
      ) {
        emptyTestBodies++;
      }

      if (ts.isPropertyAccessExpression(node.expression)) {
        const obj = calleeName(node.expression.expression);
        if (obj === "vi") {
          if (name === "waitFor") realWaitSignals++;
          if (name === "mock" || name === "spyOn" || name === "stubGlobal" || name === "stubEnv") {
            mockCalls++;
          }
        }
        if ((obj === "performance" || obj === "Date") && name === "now") {
          realWaitSignals++;
        }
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
  if (testHelperImports.includes("./search-set-data") || testHelperImports.includes("./db")) {
    usesDb = true;
  }

  return {
    lines,
    imports,
    productImports,
    toolImports,
    testHelperImports,
    targetKind: classifyTarget(file, productImports, toolImports),
    subprocessCalls,
    realWaitSignals,
    networkServers,
    repoScanSignals,
    mockCalls,
    tableExpansions,
    emptyTestBodies,
    usesFastCheck,
    usesDb,
    customTimeoutMaxMs,
  };
}

function loadCoverage(covDir: string): Map<string, Set<string>> {
  const byFile = new Map<string, Set<string>>();
  if (!existsSync(covDir)) return byFile;
  for (const name of readdirSync(covDir)) {
    if (!name.endsWith(".jsonl")) continue;
    const lines = readFileSync(join(covDir, name), "utf8").trim().split("\n");
    for (const line of lines) {
      if (!line) continue;
      const parsed = JSON.parse(line) as { file: string; blocks: string[] };
      let set = byFile.get(parsed.file);
      if (!set) {
        set = new Set();
        byFile.set(parsed.file, set);
      }
      for (const block of parsed.blocks) set.add(block);
    }
  }
  return byFile;
}

function computeCoverageMetrics(
  files: string[],
  rawCoverage: Map<string, Set<string>>,
): Map<string, CoverageMetrics> {
  const blockOwners = new Map<string, number>();
  const fileOwners = new Map<string, number>();

  const perFileProductBlocks = new Map<string, Set<string>>();
  const perFileProductSrcFiles = new Map<string, Set<string>>();
  const perFileToolBlocks = new Map<string, Set<string>>();

  for (const file of files) {
    const blocks = rawCoverage.get(file) ?? new Set<string>();
    const prodBlocks = new Set<string>();
    const prodFiles = new Set<string>();
    const toolBlocks = new Set<string>();
    for (const block of blocks) {
      const srcFile = block.slice(0, block.indexOf(":"));
      if (srcFile.startsWith("src/tools/")) {
        toolBlocks.add(block);
      } else if (srcFile.startsWith("src/")) {
        prodBlocks.add(block);
        prodFiles.add(srcFile);
      }
    }
    perFileProductBlocks.set(file, prodBlocks);
    perFileProductSrcFiles.set(file, prodFiles);
    perFileToolBlocks.set(file, toolBlocks);

    for (const b of prodBlocks) blockOwners.set(b, (blockOwners.get(b) ?? 0) + 1);
    for (const sf of prodFiles) fileOwners.set(sf, (fileOwners.get(sf) ?? 0) + 1);
  }

  const metrics = new Map<string, CoverageMetrics>();
  for (const file of files) {
    const prodBlocks = perFileProductBlocks.get(file) ?? new Set<string>();
    const prodFiles = perFileProductSrcFiles.get(file) ?? new Set<string>();
    const toolBlocks = perFileToolBlocks.get(file) ?? new Set<string>();

    let uniqueProductBlocks = 0;
    for (const b of prodBlocks) {
      if (blockOwners.get(b) === 1) uniqueProductBlocks++;
    }
    const uniqueProductFilesHit: string[] = [];
    for (const sf of prodFiles) {
      if (fileOwners.get(sf) === 1) uniqueProductFilesHit.push(sf);
    }

    metrics.set(file, {
      productBlocks: prodBlocks.size,
      uniqueProductBlocks,
      toolBlocks: toolBlocks.size,
      productFilesHit: [...prodFiles].sort(),
      uniqueProductFilesHit: uniqueProductFilesHit.sort(),
    });
  }
  return metrics;
}

function scoreEntry(
  file: string,
  stat: StaticMetrics,
  runtime: RuntimeMetrics,
  cov: CoverageMetrics,
  hasCoverage: boolean,
): AuditEntry {
  let score = 0;
  const reasons: string[] = [];

  if (stat.targetKind !== "product") {
    score += 55;
    reasons.push(`non-product:${stat.targetKind}`);
  }

  if (hasCoverage) {
    if (cov.productBlocks === 0 && stat.subprocessCalls === 0) {
      score += 30;
      reasons.push("zero-product-coverage");
    } else if (cov.productBlocks === 0 && stat.subprocessCalls > 0) {
      score += 20;
      reasons.push("subprocess-only-no-inproc-coverage");
    } else if (cov.uniqueProductBlocks === 0) {
      score += 25;
      reasons.push(`zero-unique-product-blocks(${cov.productBlocks} shared)`);
    } else if (cov.productBlocks > 0 && cov.uniqueProductBlocks / cov.productBlocks < 0.05) {
      score += 12;
      reasons.push(
        `low-unique-ratio(${cov.uniqueProductBlocks}/${cov.productBlocks} unique blocks)`,
      );
    }
  }

  if (stat.realWaitSignals > 0 && runtime.durationMs >= 2_000) {
    score += 22;
    reasons.push(`real-clock-wait(${stat.realWaitSignals} signals, ${runtime.durationMs}ms)`);
  } else if (stat.realWaitSignals > 0 && runtime.slowestTestMs >= 1_000) {
    score += 15;
    reasons.push(`real-clock-wait(max ${runtime.slowestTestMs}ms)`);
  }

  if (stat.subprocessCalls >= 2 && runtime.durationMs >= 1_000) {
    score += 18;
    reasons.push(`subprocess-heavy(${stat.subprocessCalls} calls, ${runtime.durationMs}ms)`);
  }

  if (stat.repoScanSignals >= 3 && stat.productImports.length === 0) {
    score += 15;
    reasons.push(`repo-scan-fence(${stat.repoScanSignals} fs reads)`);
  }

  if (runtime.durationMs >= 5_000 && cov.uniqueProductBlocks < 15 && hasCoverage) {
    score += 20;
    reasons.push(
      `high-cost-low-signal(${runtime.durationMs}ms for ${cov.uniqueProductBlocks} unique blocks)`,
    );
  } else if (runtime.durationMs >= 10_000) {
    score += 12;
    reasons.push(`very-slow(${(runtime.durationMs / 1000).toFixed(1)}s)`);
  }

  if (runtime.testCount >= 80 || stat.lines >= 700) {
    score += 12;
    reasons.push(`bloat(${runtime.testCount} tests, ${stat.lines} lines)`);
  }

  if (
    stat.usesDb &&
    runtime.testCount > 0 &&
    runtime.testCount <= 12 &&
    stat.targetKind === "product"
  ) {
    score += 8;
    reasons.push(`fragmented-db-file(${runtime.testCount} tests, ${runtime.durationMs}ms)`);
  }

  if (stat.emptyTestBodies > 0) {
    score += 15;
    reasons.push(`empty-test-body(${stat.emptyTestBodies})`);
  }

  if (runtime.skippedCount > 0) {
    reasons.push(`skipped(${runtime.skippedCount}/${runtime.testCount})`);
  }

  // Strong protection for files that are the sole coverage of shipped product files.
  if (
    stat.targetKind === "product" &&
    cov.uniqueProductFilesHit.length > 0 &&
    runtime.durationMs < 5_000
  ) {
    score = Math.max(0, score - 15);
  }

  const clamped = Math.min(100, score);
  let verdict: Verdict;
  if (clamped >= 60) verdict = "PURGE";
  else if (clamped >= 30) verdict = "TRIM";
  else if (clamped >= 15) verdict = "REVIEW";
  else verdict = "KEEP";

  return { file, verdict, score: clamped, reasons, static: stat, runtime, coverage: cov };
}

function runVitestWithAudit(): { report: VitestReport; coverageDir: string; cleanup: () => void } {
  const workDir = mkdtempSync(join(tmpdir(), "lcb-test-audit-"));
  const jsonPath = join(workDir, "vitest.json");
  const coverageDir = join(workDir, "cov");
  console.error("Running Vitest with per-file V8 coverage and timing capture...");
  const result = spawnSync(
    resolve("node_modules/.bin/vitest"),
    ["run", "--reporter=json", `--outputFile=${jsonPath}`],
    {
      cwd: ROOT,
      env: { ...process.env, LCB_TEST_AUDIT_COV_DIR: coverageDir },
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  if (!existsSync(jsonPath)) {
    rmSync(workDir, { recursive: true, force: true });
    throw new Error(`Vitest did not produce a JSON report (exit ${String(result.status)}).`);
  }
  const report = JSON.parse(readFileSync(jsonPath, "utf8")) as VitestReport;
  return {
    report,
    coverageDir,
    cleanup: () => rmSync(workDir, { recursive: true, force: true }),
  };
}

function printReport(entries: AuditEntry[], hasCoverage: boolean, totalTests: number): void {
  const totalLines = entries.reduce((sum, entry) => sum + entry.static.lines, 0);
  const totalMs = entries.reduce((sum, entry) => sum + entry.runtime.durationMs, 0);
  const byVerdict = {
    PURGE: entries.filter((entry) => entry.verdict === "PURGE"),
    TRIM: entries.filter((entry) => entry.verdict === "TRIM"),
    REVIEW: entries.filter((entry) => entry.verdict === "REVIEW"),
    KEEP: entries.filter((entry) => entry.verdict === "KEEP"),
  };

  console.log("=== LOCAL CARDBOARD LOW-VALUE TEST AUDIT ===");
  console.log(
    `Files: ${entries.length} | Tests: ${totalTests} | Lines: ${totalLines} | Sum worker time: ${(totalMs / 1000).toFixed(1)}s`,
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
    "\nSCORE VERDICT  TIME   TESTS LINES  UNIQ/TOT  FILE                                    REASONS",
  );
  for (const entry of entries) {
    const covCol = hasCoverage
      ? `${String(entry.coverage.uniqueProductBlocks).padStart(4)}/${String(entry.coverage.productBlocks).padEnd(4)}`
      : "   n/a   ";
    console.log(
      `${String(entry.score).padStart(5)} ${entry.verdict.padEnd(6)} ${String(entry.runtime.durationMs).padStart(6)}ms ${String(entry.runtime.testCount).padStart(5)} ${String(entry.static.lines).padStart(5)}  ${covCol} ${entry.file.padEnd(39)} ${entry.reasons.join("; ")}`,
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
    coverage: { type: "string" },
    "static-only": { type: "boolean", default: false },
    json: { type: "string" },
  },
  strict: true,
});

const testFiles = globSync("test/**/*.test.{ts,tsx}").sort();
let vitestReport: VitestReport | undefined;
let coverageDir: string | undefined = values.coverage;
let cleanup: (() => void) | undefined;

try {
  if (values.timings) {
    vitestReport = JSON.parse(readFileSync(values.timings, "utf8")) as VitestReport;
  } else if (!values["static-only"]) {
    const run = runVitestWithAudit();
    vitestReport = run.report;
    coverageDir = run.coverageDir;
    cleanup = run.cleanup;
  }

  const runtimeByFile = new Map<string, RuntimeMetrics>();
  if (vitestReport) {
    for (const result of vitestReport.testResults) {
      const rel = relative(ROOT, result.name).replaceAll("\\", "/");
      const durationMs = Math.max(0, Math.round(result.endTime - result.startTime));
      const assertions = result.assertionResults;
      let passedCount = 0;
      let skippedCount = 0;
      let slowestTestMs = 0;
      const slowTests: SlowTest[] = [];
      for (const assertion of assertions) {
        if (assertion.status === "passed") passedCount++;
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
        skippedCount,
        slowestTestMs,
        slowTests,
      });
    }
  }

  const hasCoverage = Boolean(coverageDir && existsSync(coverageDir));
  const rawCoverage = coverageDir ? loadCoverage(coverageDir) : new Map<string, Set<string>>();
  const coverageByFile = computeCoverageMetrics(testFiles, rawCoverage);

  const emptyRuntime: RuntimeMetrics = {
    durationMs: 0,
    testCount: 0,
    passedCount: 0,
    skippedCount: 0,
    slowestTestMs: 0,
    slowTests: [],
  };

  const entries = testFiles
    .map((file) => {
      const stat = analyzeStatic(file);
      const runtime = runtimeByFile.get(file) ?? emptyRuntime;
      const cov = coverageByFile.get(file) ?? {
        productBlocks: 0,
        uniqueProductBlocks: 0,
        toolBlocks: 0,
        productFilesHit: [],
        uniqueProductFilesHit: [],
      };
      return scoreEntry(file, stat, runtime, cov, hasCoverage);
    })
    .sort((a, b) => b.score - a.score || b.runtime.durationMs - a.runtime.durationMs);

  const totalTests = vitestReport?.numTotalTests ?? 0;
  if (values.json) {
    writeFileSync(
      values.json,
      JSON.stringify({ totalFiles: entries.length, totalTests, hasCoverage, entries }, null, 2),
    );
  }
  printReport(entries, hasCoverage, totalTests);
} finally {
  cleanup?.();
}
