import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { it, type TestContext } from "vitest";
import { onLinux } from "./linux-only";

const run = promisify(execFile);

const linux = onLinux("dev-sync-holds.test.ts", "the dev machine's updater");

const script =
  (part: string) =>
  async ({ signal }: TestContext) => {
    await run("../../deploy/dev/test-sync.sh", [part], { signal });
  };

it.runIf(linux).concurrent(
  "updates across API layouts and uses up a contract check once",
  script("layouts"),
  60_000,
);

it.runIf(linux).concurrent(
  "holds a failed release until its inputs change, then refreshes search and queues upgrades",
  script("holds"),
  60_000,
);
