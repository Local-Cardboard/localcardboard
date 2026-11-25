import { afterAll, beforeAll, inject } from "vitest";
import { captureEnvironment, findEnvironmentLeaks } from "./test-isolation";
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

// Captured before the test file is imported so top-level env, argv, spy and timer
// mutations are caught too; global keys are refreshed in beforeAll so one-time globals
// added by imported libraries don't blame whichever file imports them first.
const baseline = captureEnvironment();

beforeAll(() => {
  baseline.globalKeys = new Set(Object.getOwnPropertyNames(globalThis));
});

afterAll(() => {
  const leaks = findEnvironmentLeaks(baseline);
  if (leaks.length > 0) {
    const list = leaks.join("\n- ");
    throw new Error(
      `Test file leaked shared worker state (decision 93); restore in afterEach/afterAll:\n- ${list}`,
    );
  }
});
