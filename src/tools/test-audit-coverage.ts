import { appendFileSync, mkdirSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect } from "vitest";

const ROOT = process.cwd();
const SRC_ROOT = join(ROOT, "src");
const SELF_FILES = new Set(["src/tools/test-audit-coverage.ts", "src/tools/test-audit.ts"]);

interface CoverageState {
  session: Session;
}

const STATE_KEY = Symbol.for("localcardboard.testAuditCoverage");
const globals = globalThis as Record<symbol, CoverageState | undefined>;

function toRepoPath(url: string): string | undefined {
  if (!url.startsWith("file://")) return undefined;
  let filePath: string;
  try {
    filePath = fileURLToPath(url);
  } catch {
    return undefined;
  }
  if (!filePath.startsWith(`${SRC_ROOT}/`) && !filePath.startsWith(`${SRC_ROOT}\\`)) {
    return undefined;
  }
  const rel = relative(ROOT, filePath).replaceAll("\\", "/");
  return SELF_FILES.has(rel) ? undefined : rel;
}

async function ensureState(): Promise<CoverageState> {
  const existing = globals[STATE_KEY];
  if (existing) return existing;
  const session = new Session();
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  const state: CoverageState = { session };
  globals[STATE_KEY] = state;
  return state;
}

async function snapshotCounts(session: Session): Promise<Map<string, number>> {
  const { result } = await session.post("Profiler.takePreciseCoverage");
  const next = new Map<string, number>();
  for (const script of result) {
    const repoPath = toRepoPath(script.url);
    if (!repoPath) continue;
    for (const fn of script.functions) {
      for (const range of fn.ranges) {
        if (range.count <= 0) continue;
        // Skip the top-level module wrapper, which runs once per worker on first import.
        if (fn.functionName === "" && range.startOffset === 0) continue;
        const key = `${repoPath}:${range.startOffset}-${range.endOffset}`;
        next.set(key, (next.get(key) ?? 0) + range.count);
      }
    }
  }
  return next;
}

const outputDir = process.env.LCB_TEST_AUDIT_COV_DIR;
if (outputDir) {
  const state = await ensureState();
  const before = await snapshotCounts(state.session);

  afterAll(async () => {
    const testPath = expect.getState().testPath;
    if (!testPath) return;
    const after = await snapshotCounts(state.session);
    const hitBlocks: string[] = [];
    for (const [key, count] of after) {
      if (count > (before.get(key) ?? 0)) {
        hitBlocks.push(key);
      }
    }
    mkdirSync(outputDir, { recursive: true });
    const workerFile = join(outputDir, `worker-${process.pid}.jsonl`);
    const record = {
      file: relative(ROOT, testPath).replaceAll("\\", "/"),
      blocks: hitBlocks,
    };
    appendFileSync(workerFile, `${JSON.stringify(record)}\n`);
  });
}
