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

// Captured before the test file is imported so top-level env, global, argv, spy and
// timer mutations are caught alongside test-body leaks.
const baseline = captureEnvironment();

afterAll(() => {
  const leaks = findEnvironmentLeaks(baseline);
  if (leaks.length > 0) {
    const list = leaks.join("\n- ");
    throw new Error(
      `Test file leaked shared worker state (decision 93); restore in afterEach/afterAll:\n- ${list}`,
    );
  }
});

// A beforeAll's cleanup runs once every afterAll and later cleanup in the file has run, so a
// database the file closes in one of those counts as closed. Imported here, not above: an
// import would load test/db.ts before DATABASE_URL is set.
beforeAll(() => async () => {
  const { closeOpenTestDatabases } = await import("./db");
  const open = await closeOpenTestDatabases();
  if (open.length > 0) {
    throw new Error(
      `Test file left ${open.length} test database(s) open; close each in its afterAll:\n${open.join("\n\n")}`,
    );
  }
});
