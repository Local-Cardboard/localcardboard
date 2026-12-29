import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { onLinux } from "./linux-only";

const run = promisify(execFile);

const linux = onLinux("dev-sync-cases.test.ts", "the dev machine's updater");

const CASES = [
  [
    "holds a database change if a branch migrates the database while the updater asks about CI",
    "moved-history",
  ],
  ["releases a database change only from the build that was tried on it", "another-build"],
  ["migrates only to what main has once it holds the lock", "migrate-after-wait"],
  ["runs none of the rollout steps while an update is unfinished", "unfinished-update"],
  ["records no check if an update starts while an operator waits for the IDs", "record-after-wait"],
  [
    "refuses a running timer, changed checkout or wrong build before rotating links",
    "unsafe-rollback",
  ],
  ["lets no manual rollback start during an update", "rollback-beside-run"],
  ["keeps a checked release live when a folder is in a record's place", "folder-as-record"],
  ["releases the fix for a running release that a killed update left on hold", "broken-on-hold"],
] as const;

// The rollout scripts in deploy/dev beside the updater.
// Run all cases in one invocation so the shared sandbox snapshot is built once and restored per case.
describe.runIf(linux)("operator cases beside the updater", () => {
  const outcomes = new Map<string, string>();
  let output = "";
  let exitError: Error | undefined;

  beforeAll(async () => {
    try {
      const { stdout, stderr } = await run(
        "test/updater-cases.sh",
        CASES.map(([, name]) => name),
        { timeout: 55_000 },
      );
      output = stdout + stderr;
    } catch (error) {
      const failed = error as Error & { stdout?: string; stderr?: string };
      output = `${failed.stdout ?? ""}${failed.stderr ?? ""}`;
      exitError = failed;
    }
    for (const line of output.split("\n")) {
      const match = /^([a-z-]+) (kept|broken): (.*)$/.exec(line);
      if (match) outcomes.set(match[1]!, `${match[2]}: ${match[3]}`);
    }
  }, 60_000);

  it.for(CASES)("%s", ([, name]) => {
    const outcome = outcomes.get(name);
    expect(outcome, output || exitError?.message).toMatch(/^kept: /);
    if (outcomes.size === CASES.length) expect(exitError, output).toBeUndefined();
  });
});
