import { inject } from "vitest";
import { createWorkerDatabase, workerDatabaseUrl } from "./worker-databases";

// Runs in each worker before every test file: points DATABASE_URL at the worker's own
// database before any test reads it (test/worker-databases.ts).
const base = inject("baseDatabaseUrl");
if (base) {
  const url = workerDatabaseUrl(base, process.env.VITEST_POOL_ID!);
  await createWorkerDatabase(base, url);
  process.env.DATABASE_URL = url;
}
