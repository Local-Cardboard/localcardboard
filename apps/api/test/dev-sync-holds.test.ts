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
  "uses up each recorded check once and rolls back an unhealthy release",
  script("records"),
  60_000,
);

it.runIf(linux).concurrent(
  "holds a failed release until its inputs change, then refreshes search and queues upgrades",
  script("holds"),
  60_000,
);
