import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { it, type TestContext } from "vitest";
import { onLinux } from "./linux-only";

const run = promisify(execFile);

const linux = onLinux("dev-sync-upgrade.test.ts", "the dev machine's updater");

const script =
  (part: string) =>
  async ({ signal }: TestContext) => {
    await run("../../deploy/dev/test-upgrade.sh", [part], { signal });
  };

it.runIf(linux).concurrent(
  "checks the upgrade source before pausing and preserves a pause through retries",
  script("updates"),
  30_000,
);

it.runIf(linux).concurrent(
  "keeps the installed updater when a replacement is invalid",
  script("sources"),
  30_000,
);

it.runIf(linux).concurrent(
  "keeps the installed updater when a replacement cannot install or start",
  script("startups"),
  30_000,
);
