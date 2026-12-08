import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { snapshotPlan } from "@/db/search/closed-sql";
import { getDatabaseUrl } from "@/lib/env";

const BINARY = "searchd/target/release/lcb-search";
const SNAPSHOT = "searchd/target/search.lcb-snap.bin";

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
  const databaseUrl = getDatabaseUrl();
  const socket = values.socket === undefined ? [] : ["--socket", values.socket];
  const [args, plan] = values["stock-only"]
    ? [["update-stock", "--snapshot", values.out, ...socket], undefined]
    : [["build", "--closed-sql", "-", "--out", values.out, ...socket], snapshotPlan()];
  const run = spawnSync(values.binary, args, {
    env: { ...process.env, DATABASE_URL: databaseUrl },
    input: plan && JSON.stringify(plan),
    stdio: [plan ? "pipe" : "ignore", "inherit", "inherit"],
  });
  if (run.error && "code" in run.error && run.error.code === "ENOENT") {
    throw new Error(`${values.binary} isn't built: npm run searchd:build builds it`);
  }
  if (run.error) throw run.error;
  return run.status ?? 1;
}

if (import.meta.main) process.exitCode = runSnapshot(process.argv.slice(2));
