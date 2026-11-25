import { afterAll, beforeAll, inject } from "vitest";
import {
  captureEnvironment,
  type EnvironmentSnapshot,
  findEnvironmentLeaks,
} from "./test-isolation";
import { createDatabase, workerDatabaseUrl } from "./worker-databases";

// Runs in each worker before every test file: points DATABASE_URL at the worker's own
// database before any test reads it (test/worker-databases.ts), then verifies the file
// leaves shared worker state clean when it finishes (decision 93).
const testDatabase = inject("testDatabase");
if (testDatabase.kind !== "pglite") {
  const url = workerDatabaseUrl(testDatabase.url, process.env.VITEST_POOL_ID!);
  await createDatabase(testDatabase.url, url);
  process.env.DATABASE_URL = url;
}

let baseline: EnvironmentSnapshot | undefined;

beforeAll(() => {
  baseline = captureEnvironment();
});

afterAll(() => {
  if (!baseline) return;
  const leaks = findEnvironmentLeaks(baseline);
  if (leaks.length > 0) {
    const list = leaks.join("\n- ");
    throw new Error(
      `Test file leaked shared worker state (decision 93); restore in afterEach/afterAll:\n- ${list}`,
    );
  }
});
