import { inject } from "vitest";
import { createDatabase, workerDatabaseUrl } from "./worker-databases";

// Runs in each worker before every test file: points DATABASE_URL at the worker's own
// database before any test reads it (test/worker-databases.ts).
const testDatabase = inject("testDatabase");
if (testDatabase.kind !== "pglite") {
  const url = workerDatabaseUrl(testDatabase.url, process.env.VITEST_POOL_ID!);
  await createDatabase(testDatabase.url, url);
  process.env.DATABASE_URL = url;
}
