import { afterAll, beforeAll, inject } from "vitest";
import { captureEnvironment, findEnvironmentLeaks } from "./test-isolation";
import { createDatabase, templateDatabaseName, workerDatabaseUrl } from "./worker-databases";

const testDatabase = inject("testDatabase");
if (testDatabase.kind !== "pglite") {
  const url = workerDatabaseUrl(testDatabase.url, process.env.VITEST_POOL_ID!);
  await createDatabase(testDatabase.url, url, templateDatabaseName(testDatabase.url));
  process.env.DATABASE_URL = url;
}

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

// Loaded here, before the test file: a file that mocks a module test/db.ts imports would
// otherwise be the one to load it, and every later file in the worker would get the mocked
// helper (LCB-299). An import statement would load it before DATABASE_URL is set above.
const { closeOpenTestDatabases } = await import("./db");

// A beforeAll's cleanup runs once every afterAll and later cleanup in the file has run, so a
// database the file closes in one of those counts as closed.
beforeAll(() => async () => {
  const open = await closeOpenTestDatabases();
  if (open.length > 0) {
    throw new Error(
      `Test file left ${open.length} test database(s) open; close each in its afterAll:\n${open.join("\n\n")}`,
    );
  }
});
