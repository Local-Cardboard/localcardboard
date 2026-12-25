import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { snapshotPlan, stockPlan } from "@/db/search/closed-sql";
import { getDatabaseUrl } from "@/lib/env";

const TARGET = join(import.meta.dirname, "../../searchd/target");
export const BINARY = join(TARGET, "release/lcb-search");
const SNAPSHOT = join(TARGET, "search.lcb-snap.bin");

export function runSnapshot(argv: string[]): number {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: "string", default: SNAPSHOT },
      socket: { type: "string" },
      "stock-only": { type: "boolean", default: false },
      binary: { type: "string", default: BINARY },
    },
  });
  const run = buildSnapshot(values);
  return run.status ?? 1;
}

function snapshotJobs(socket: string | undefined): string[] {
  const configured = process.env.LCB_SNAPSHOT_JOBS;
  if (configured !== undefined && configured !== "") {
    if (!/^[1-9]\d*$/.test(configured)) {
      throw new Error(`LCB_SNAPSHOT_JOBS must be a positive integer, not ${configured}`);
    }
    return ["--jobs", configured];
  }
  // An online rebuild shares the CPUs with searches and deck checks. We chose one
  // reader on the older 2-CPU, 4 GB rehearsal box.
  return socket === undefined ? [] : ["--jobs", "1"];
}

export function buildSnapshot(
  values: { out: string; socket?: string; binary: string; "stock-only": boolean },
  lock?: number,
) {
  const databaseUrl = getDatabaseUrl();
  const socket = values.socket === undefined ? [] : ["--socket", values.socket];
  const readers = snapshotJobs(values.socket);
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
