import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { hasRealPostgres } from "./db";
import { countConnections, workersFor } from "./local-postgres-workers";
import { createDatabase, dropDatabase, maintenanceUrl } from "./worker-databases";

// A cleanup drops a database, and DROP DATABASE waits for a checkpoint (LOC-128). In one
// full run beside a deep search text proof, this file's drop and another file's ran past
// the 60 s every hook has (LOC-195), so this hook has three times that.
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 180_000);

describe("workersFor", () => {
  // A Postgres with max_connections 60 and 3 reserved gives non-superusers 57 connections.
  it.for([
    ["nothing else open", 57, 8, 8],
    ["others holding 44", 13, 8, 4],
    ["others holding 46", 11, 8, 3],
    ["too few for 2 workers", 8, 8, 1],
    ["none free", 0, 8, 1],
    ["more held than the server gives", -2, 8, 1],
    ["2 CPUs", 57, 2, 2],
  ] as const)("%s: %i free, at most %i: %i workers", ([, free, cap, workers]) => {
    expect(workersFor(free, cap)).toBe(workers);
  });
});

describe.runIf(hasRealPostgres)("countConnections", () => {
  const base = process.env.DATABASE_URL!;

  async function holdSessions(url: string, application: string, sessions: number) {
    const clients = Array.from({ length: sessions }, () =>
      postgres(url, { max: 1, onnotice: () => {}, connection: { application_name: application } }),
    );
    cleanups.push(() => Promise.all(clients.map((client) => client.end())));
    await Promise.all(clients.map((client) => client`SELECT 1`));
  }

  it("counts sessions in other databases, and none in test runs' databases", async () => {
    const testRunsDatabase = `lcb_test_count_${process.pid}`;
    const testRuns = new URL(base);
    testRuns.pathname = `/${testRunsDatabase}`;
    const admin = postgres(base, { max: 1, onnotice: () => {} });
    cleanups.push(() => admin.end());
    await createDatabase(base, testRuns.href);
    cleanups.push(() => dropDatabase(admin, testRunsDatabase));
    const elsewhere = `count-elsewhere-${process.pid}`;
    const inTestRuns = `count-test-runs-${process.pid}`;
    await holdSessions(maintenanceUrl(base), elsewhere, 3);
    await holdSessions(testRuns.href, inTestRuns, 2);

    const { holders } = await countConnections(base);

    const mine = holders.filter(({ application }) => [elsewhere, inTestRuns].includes(application));
    expect(mine).toEqual([{ database: "postgres", application: elsewhere, sessions: 3 }]);
    expect(holders.filter(({ database }) => database.startsWith("lcb_test_"))).toEqual([]);
  });
});
