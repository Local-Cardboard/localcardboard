import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { TestContext } from "vitest";

const run = promisify(execFile);

// Runs one of the dev updater's own test scripts, or a part of it, and stops it with the test.
export const updaterScript =
  (name: string, ...part: string[]) =>
  async ({ signal }: TestContext) => {
    await run(`../../deploy/dev/test-${name}.sh`, part, { signal });
  };
