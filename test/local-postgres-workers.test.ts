import postgres from "postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasRealPostgres } from "./db";
import { countConnections, maxWorkersFor, workersFor } from "./local-postgres-workers";
import { createDatabase, dropDatabase, maintenanceUrl } from "./worker-databases";

// A cleanup drops a database, and DROP DATABASE waits for a checkpoint (LOC-128). In one
// full run beside a deep search text proof, this file's drop and another file's ran past
// the 60 s every hook has (LOC-195), so this hook has three times that.
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 180_000);

describe("workersFor", () => {
  // The development server's Postgres gives non-superusers 57 connections.
  it.for([
    ["nothing else open", 57, 6, 6],
    ["others holding 44", 13, 6, 4],
    ["others holding 46", 11, 6, 3],
    ["too few for 2 workers", 8, 6, 1],
    ["none free", 0, 6, 1],
    ["more held than the server gives", -2, 6, 1],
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

describe.runIf(hasRealPostgres)("maxWorkersFor", () => {
  // At its cap too, which it starts unless other sessions hold most of the connections.
  it("says how many workers a counted run starts", async () => {
    const said = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    cleanups.push(async () => said.mockRestore());
    const local = { kind: "local", url: process.env.DATABASE_URL! } as const;

    const workers = await maxWorkersFor(local, { VITEST: "true" });

    expect(said).toHaveBeenCalledOnce();
    expect(said.mock.calls[0]![0]).toMatch(new RegExp(`starts ${workers} of \\d workers`));
  });
});
