import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { snapshotPlan } from "@/db/search/closed-sql";
import { getDatabaseUrl } from "@/lib/env";

// npm run searchd:snapshot: builds the search daemon's snapshot from the Postgres
// DATABASE_URL names (decision 159), the plan closed-sql.ts makes going to
// `lcb-search build` on its stdin. --stock-only rewrites only the snapshot's shops and
// stock, which takes a fraction of a second. With --socket, the daemon there maps the new
// snapshot at once, without a restart. Build lcb-search first: npm run searchd:build.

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
  // lcb-search reads DATABASE_URL itself; this says what is wrong with it first.
  getDatabaseUrl();
  const socket = values.socket === undefined ? [] : ["--socket", values.socket];
  const [args, plan] = values["stock-only"]
    ? [["update-stock", "--snapshot", values.out, ...socket], undefined]
    : [["build", "--closed-sql", "-", "--out", values.out, ...socket], snapshotPlan()];
  const run = spawnSync(values.binary, args, {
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
