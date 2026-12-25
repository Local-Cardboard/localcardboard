import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { it, type TestContext } from "vitest";
import { onLinux } from "./linux-only";

const run = promisify(execFile);

const linux = onLinux("dev-sync-sync.test.ts", "the dev machine's updater");

const script =
  (part: string) =>
  async ({ signal }: TestContext) => {
    await run("../../deploy/dev/test-sync.sh", [part], { signal });
  };

it.runIf(linux).concurrent(
  "keeps the last good release through failed and interrupted updates",
  script("recovery"),
  60_000,
);

it.runIf(linux).concurrent(
  "skips web and documentation changes and deploys every other change",
  script("skips"),
  60_000,
);
