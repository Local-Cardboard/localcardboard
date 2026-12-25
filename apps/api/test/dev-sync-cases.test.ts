import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { it } from "vitest";
import { onLinux } from "./linux-only";

const run = promisify(execFile);

const linux = onLinux("dev-sync-cases.test.ts", "the dev machine's updater");

// The guide's steps for an operator (docs/agents/local-dev.md) beside the updater.
it.runIf(linux).for([
  [
    "holds a database change if a branch migrates the database while the updater asks about CI",
    "moved-history",
  ],
  ["releases a database change only from the build that was tried on it", "another-build"],
  ["migrates only to what main has once it holds the lock", "migrate-after-wait"],
  ["runs none of the guide's steps while an update is unfinished", "unfinished-update"],
  ["records no check if an update starts while the guide waits for the IDs", "record-after-wait"],
  ["lets no manual rollback start during an update", "rollback-beside-run"],
  ["keeps a checked release live when a folder is in a record's place", "folder-as-record"],
  ["releases the fix for a running release that a killed update left on hold", "broken-on-hold"],
])("%s", { timeout: 30_000 }, async ([, name], { signal }) => {
  await run("test/updater-cases.sh", [name!], { signal });
});
