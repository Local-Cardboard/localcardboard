import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { snapshotPlan, stockPlan } from "@/db/search/closed-sql";
import { getDatabaseUrl } from "@/lib/env";

const TARGET = join(import.meta.dirname, "../../searchd/target");
export const BINARY = join(TARGET, "release/lcb-search");
const SNAPSHOT = join(TARGET, "search.lcb-snap.bin");
const MAX_BUILD_JOBS = 16;

function parseBuildJobs(raw: string | number, source: string): number {
  if (typeof raw === "number") {
    if (!Number.isInteger(raw) || raw < 1 || raw > MAX_BUILD_JOBS) {
      throw new Error(
        `${source} must be a whole integer between 1 and ${MAX_BUILD_JOBS}, got ${raw}`,
      );
    }
    return raw;
  }
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error(
      `${source} must be a whole integer between 1 and ${MAX_BUILD_JOBS}, got ${JSON.stringify(raw)}`,
    );
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_BUILD_JOBS) {
    throw new Error(
      `${source} must be a whole integer between 1 and ${MAX_BUILD_JOBS}, got ${JSON.stringify(raw)}`,
    );
  }
  return parsed;
}

/** @internal Exported for tests. */
export function resolveBuildJobs(
  options: { socket?: string; jobs?: string | number },
  env: Record<string, string | undefined> = process.env,
  cpus?: number,
): number | undefined {
  if (options.jobs !== undefined) {
    return parseBuildJobs(options.jobs, "--jobs");
  }
  const fromEnv = env.LCB_SEARCH_BUILD_JOBS;
  if (fromEnv !== undefined && fromEnv !== "") {
    return parseBuildJobs(fromEnv, "LCB_SEARCH_BUILD_JOBS");
  }
  if (options.socket === undefined) {
    return undefined;
  }
  // Leave one core free for live searches on multi-CPU hosts, capped at 3 build readers.
  return Math.max(1, Math.min(3, (cpus ?? availableParallelism()) - 1));
}

export function runSnapshot(argv: string[]): number {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: "string", default: SNAPSHOT },
      socket: { type: "string" },
      "stock-only": { type: "boolean", default: false },
      binary: { type: "string", default: BINARY },
      jobs: { type: "string" },
    },
  });
  const run = buildSnapshot(values);
  return run.status ?? 1;
}

export function buildSnapshot(
  values: {
    out: string;
    socket?: string;
    binary: string;
    "stock-only": boolean;
    jobs?: string | number;
  },
  lock?: number,
) {
  const databaseUrl = getDatabaseUrl();
  const socket = values.socket === undefined ? [] : ["--socket", values.socket];
  const jobs = values["stock-only"]
    ? undefined
    : resolveBuildJobs({ socket: values.socket, jobs: values.jobs });
  const readers = jobs === undefined ? [] : ["--jobs", String(jobs)];
  // Pass the plan through a temp file instead of stdin: if lcb-search exits early
  // (missing or damaged snapshot, bad flags) before reading stdin, spawnSync can hit EPIPE.
  const workDir = lock === undefined ? tmpdir() : dirname(values.out);
  const planDir = mkdtempSync(join(workDir, "lcb-snapshot-plan-"));
  const planPath = join(planDir, "plan.json");
  try {
    const [args, plan] = values["stock-only"]
      ? [
          ["update-stock", "--stock-sql", planPath, "--snapshot", values.out, ...socket],
          stockPlan(),
        ]
      : [
          ["build", "--closed-sql", planPath, "--out", values.out, ...socket, ...readers],
          snapshotPlan(),
        ];
    writeFileSync(planPath, JSON.stringify(plan));
    const run = spawnSync(values.binary, args, {
      env: { ...process.env, DATABASE_URL: databaseUrl },
      encoding: "utf8",
      stdio:
        lock === undefined ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "inherit", lock],
    });
    if (run.error && "code" in run.error && run.error.code === "ENOENT") {
      throw new Error(`${values.binary} isn't built: npm run searchd:build builds it`);
    }
    if (run.error) throw run.error;
    return run;
  } finally {
    rmSync(planDir, { recursive: true, force: true });
  }
}

if (import.meta.main) process.exitCode = runSnapshot(process.argv.slice(2));
