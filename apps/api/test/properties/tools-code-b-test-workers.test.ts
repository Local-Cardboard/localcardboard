import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasRealPostgres } from "../db";
import { workerBudgetFor, workersFor } from "../local-postgres-workers";
import type { TestDatabaseChoice } from "../test-database";

const MOST_CPUS = 128;
// No server is there, so a count of its connections fails at once.
const NOWHERE = "postgresql:///lcb_nowhere?host=/nonexistent";

type Config = () => Promise<{
  test: { maxWorkers?: number; provide: { allowedLocalWorkers: number } };
}>;

let imports = 0;

/** Vitest's settings for this environment, as vitest run reads them. */
async function loadConfig(env: Record<string, string>): Promise<Config> {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const config = new URL(`../../vitest.config.ts?run=${++imports}`, import.meta.url);
  return ((await import(config.href)) as { default: Config }).default;
}

function withCpus(count: number) {
  vi.spyOn(os, "availableParallelism").mockReturnValue(count);
  syncBuiltinESMExports();
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  syncBuiltinESMExports();
});

const inRange = (limit: unknown, cpus: number) =>
  Number.isInteger(limit) && Number(limit) >= 1 && Number(limit) <= Math.min(cpus, 8);

describe("how many workers a test run starts", () => {
  // Bug: with PGlite there was no limit, so 32 databases on a 32-core machine starved the
  // tests that start programs (#1109). Every number of CPUs up to 128.
  it.each([
    ["PGlite", { DATABASE_URL: "", TEST_DATABASE: "pglite" }],
    ["a database it is given", { DATABASE_URL: NOWHERE, TEST_DATABASE: "" }],
  ])("is from 1 to 8, and at most one for each CPU, with %s", async (_, env) => {
    const config = await loadConfig(env);
    for (let cpus = 1; cpus <= MOST_CPUS; cpus++) {
      withCpus(cpus);
      const { maxWorkers, provide } = (await config()).test;
      expect(maxWorkers, `${cpus} CPUs`).toSatisfy((limit) => inRange(limit, cpus));
      expect(provide.allowedLocalWorkers).toBe(maxWorkers);
    }
  });

  it("is the same with a local Postgres, whatever its other sessions leave free", async () => {
    for (let cap = 1; cap <= 8; cap++)
      for (let free = -20; free <= 100; free++)
        expect(workersFor(free, cap), `${free} free`).toSatisfy((limit) => inRange(limit, cap));

    const local = (url: string): TestDatabaseChoice => ({ kind: "local", url });
    for (const cpus of [1, 2, 8, 9, 32]) {
      withCpus(cpus);
      const urls = hasRealPostgres ? [NOWHERE, process.env.DATABASE_URL!] : [NOWHERE];
      for (const url of urls) {
        const { limit } = await workerBudgetFor(local(url), { VITEST: "true" });
        expect(limit, `${cpus} CPUs`).toSatisfy((one) => inRange(one, cpus));
      }
    }
  });
});
