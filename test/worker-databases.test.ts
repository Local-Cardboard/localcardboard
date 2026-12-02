import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import postgres from "postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveConfig, type TestProject } from "vitest/node";
import { acquireMachineLock, isFlockAvailable } from "../src/tools/machine-lock";
import { hasRealPostgres } from "./db";
import * as localPostgresLock from "./local-postgres-lock";
import type { TestDatabaseChoice } from "./test-database";
import setup, {
  createDatabase,
  dropDatabase,
  dropStaleTestDatabases,
  listedCheckouts,
  maintenanceUrl,
  refuseWorkersOverLimit,
  workerDatabaseUrl,
} from "./worker-databases";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("workerDatabaseUrl", () => {
  it("names each worker for the last database query value", () => {
    const base =
      "postgresql:///other?host=/var/run/postgresql&database=first&database=run%2Bcards&application_name=tests";

    for (const poolId of ["1", "2"]) {
      const url = new URL(workerDatabaseUrl(base, poolId));
      expect(decodeURIComponent(url.pathname)).toBe(`/run+cards_w${poolId}`);
      expect(new Client({ connectionString: url.href }).database).toBe(`run+cards_w${poolId}`);
      expect([...url.searchParams]).toEqual([
        ["host", "/var/run/postgresql"],
        ["application_name", "tests"],
      ]);
    }
  });

  it.for(["", "&database=base&%64atabase=base"])(
    "preserves URL-encoded connection options when removing %s",
    (override) => {
      const options = "application_name=review%20%2B%20tag&options=-c%20search_path%3Dpublic";
      const url = new URL(workerDatabaseUrl(`postgresql:///base?${options}${override}`, "1"));

      expect(url.search).toBe(`?${options}`);
    },
  );

  it("refuses a worker name that pg cannot read from the URL path", () => {
    expect(() => workerDatabaseUrl("postgresql:///?database=run%23cards", "1")).toThrow(
      "Both PostgreSQL clients must be able to read the worker database name",
    );
  });

  it("allows a worker name that fits in PostgreSQL's 63 bytes", () => {
    const name = "é".repeat(30);
    const url = new URL(workerDatabaseUrl(`postgresql:///?database=${name}`, "1"));

    expect(decodeURIComponent(url.pathname)).toBe(`/${name}_w1`);
  });

  it("refuses a worker name that PostgreSQL would truncate", () => {
    const name = "é".repeat(31);

    expect(() => workerDatabaseUrl(`postgresql:///?database=${name}`, "1")).toThrow(
      "worker database name exceeds PostgreSQL's 63-byte limit",
    );
  });
});

describe("maintenanceUrl", () => {
  it("connects to postgres even when the base has a database query override", () => {
    const base = "postgresql:///other?host=/var/run/postgresql&database=base";
    const url = new URL(maintenanceUrl(base));
    expect(url.pathname).toBe("/postgres");
    expect([...url.searchParams]).toEqual([["host", "/var/run/postgresql"]]);
  });
});

function connect(url: string) {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  cleanups.push(() => sql.end());
  return sql;
}

function folder(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "worker-databases-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Autovacuum, which WITH (FORCE) can't end for a non-superuser (LOC-112), starts on its own
// schedule, so no test can bring it into a database. This checks the sessions FORCE ended.
// DROP DATABASE waits for a checkpoint, which waits behind everything else the machine is
// writing to disk. On the home server that took 14 s with 3 GB queued (LOC-128).
describe.runIf(hasRealPostgres)("dropDatabase", { timeout: 60_000 }, () => {
  it("ends this role's sessions in the database and drops it", async () => {
    const base = process.env.DATABASE_URL!;
    const sql = connect(base);
    const name = `lcb_test_drop_${process.pid}.worker`;
    const url = new URL(base);
    url.pathname = `/${name}`;
    await createDatabase(base, url.href);
    cleanups.push(() => dropDatabase(sql, name));
    const left = connect(url.href);
    await left`SELECT 1`;

    await dropDatabase(sql, name);

    expect(await sql`SELECT datname FROM pg_database WHERE datname = ${name}`).toEqual([]);
  });
});

describe("listedCheckouts", () => {
  it("lists every worktree of the repository, and not one that was removed", () => {
    const home = folder();
    const main = join(home, "main");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", main, ...args], { stdio: "pipe" });
    execFileSync("git", ["init", "-q", "-b", "main", main]);
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "test");
    git("commit", "-q", "--allow-empty", "-m", "first");
    git("worktree", "add", "-q", "-b", "kept", join(home, "kept"));
    git("worktree", "add", "-q", "-b", "gone", join(home, "gone"));
    git("worktree", "remove", join(home, "gone"));

    expect(listedCheckouts(join(home, "kept"))).toEqual([main, join(home, "kept")]);
  });

  it("is undefined outside a repository", () => {
    expect(listedCheckouts(folder())).toBeUndefined();
  });
});

describe("dropStaleTestDatabases", () => {
  // Its base names a socket folder no server listens in, so any database the call tried
  // to drop would fail it. A database of the test's own needed a DROP DATABASE to clean
  // up, which ran past 60 s on a busy server (LOC-195).
  it("drops nothing, and says why, when git can't list the checkouts", async () => {
    const said = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    cleanups.push(() => said.mockRestore());
    const root = folder();
    const base = `postgresql:///lcb_test_gone?host=${encodeURIComponent(folder())}`;

    await dropStaleTestDatabases(base, root);

    expect(said).toHaveBeenCalledWith(
      `git worktree list failed in ${root}, so this run drops no removed checkout's test databases\n`,
    );
  });
});

describe.skipIf(!isFlockAvailable())("the global setup on PGlite", { timeout: 30_000 }, () => {
  it("waits for a heavy run that holds the heavy-run lock, then holds it until its teardown", async () => {
    // A lock file of the test's own, never the one real runs share.
    const lockFile = join(folder(), "heavy-run.lock");
    vi.stubEnv("HEAVY_RUN_LOCK_FILE", lockFile);
    cleanups.push(() => vi.unstubAllEnvs());
    const said = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    cleanups.push(() => said.mockRestore());
    const deepProof = await acquireMachineLock({ lockPath: lockFile, onWait: () => {} });
    cleanups.push(() => deepProof.release());
    const project = {
      getProvidedContext: () => ({ testDatabase: { kind: "pglite" } }),
    } as unknown as TestProject;

    let teardown: (() => Promise<void>) | undefined;
    const settingUp = setup(project).then((done) => (teardown = done));
    await expect
      .poll(() => said.mock.calls.join(""), { timeout: 10_000 })
      .toMatch(/^a test run on PGlite waits for another heavy run on this machine to finish/);
    expect(teardown).toBeUndefined();

    await deepProof.release();
    await settingUp;
    let nextWaited = false;
    const next = acquireMachineLock({
      lockPath: lockFile,
      notifyAfterMs: 100,
      onWait: () => (nextWaited = true),
    });
    await expect.poll(() => nextWaited, { timeout: 10_000 }).toBe(true);
    await teardown!();
    await (await next).release();
  });
});

function refusal(requested: number, allowed: number): string {
  return `--maxWorkers=${requested} exceeds the safe local Postgres limit (${allowed} workers right now). Omit --maxWorkers so vitest.config.ts sizes the run, or pass --maxWorkers=${allowed} or lower.`;
}

describe("refuseWorkersOverLimit", () => {
  it.for([
    ["a bare run, sized by vitest.config.ts", 6, 6],
    ["fewer workers", 2, 6],
    ["exactly the limit", 3, 3],
  ] as const)("lets through %s: %i of %i", ([, requested, allowed]) => {
    expect(() => refuseWorkersOverLimit(requested, allowed)).not.toThrow();
  });

  it.for([
    ["more workers", 8, 6],
    ["the limit other sessions' 46 connections leave", 6, 3],
  ] as const)("refuses %s: %i of %i", ([, requested, allowed]) => {
    expect(() => refuseWorkersOverLimit(requested, allowed)).toThrow(refusal(requested, allowed));
  });
});

describe("the global setup's worker limit", () => {
  function project(
    testDatabase: TestDatabaseChoice,
    allowedLocalWorkers: number,
    maxWorkers: number,
  ) {
    return {
      config: { maxWorkers },
      getProvidedContext: () => ({
        testDatabase,
        allowedLocalWorkers,
        localWorkerCapacity: {
          cap: 6,
          summary: "Other sessions hold 0 of the 57 Postgres connections",
        },
      }),
    } as unknown as TestProject;
  }

  // No server listens in the socket folder, so a setup that went past the check would fail
  // on another error, or, in a run on this machine's Postgres, which holds the lock, wait
  // out the timeout.
  function local(): TestDatabaseChoice {
    return {
      kind: "local",
      url: `postgresql:///lcb_test_refused?host=${encodeURIComponent(folder())}`,
    };
  }

  it("refuses a run on this machine's Postgres in one line, before it waits for the lock", async () => {
    await expect(setup(project(local(), 6, 8))).rejects.toMatchObject({
      message: refusal(8, 6),
      stack: refusal(8, 6),
    });
  });

  it("reports Vitest's resolved worker count before waiting for the lock", async () => {
    vi.stubEnv("VITEST_MAX_WORKERS", undefined);
    cleanups.push(() => vi.unstubAllEnvs());
    const { test } = await resolveConfig({ config: false, maxWorkers: 2 });
    const stop = new Error("Stop before database setup");
    const acquire = vi.spyOn(localPostgresLock, "acquireLocalPostgresLock").mockRejectedValue(stop);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    cleanups.push(
      () => acquire.mockRestore(),
      () => stderr.mockRestore(),
    );

    await expect(setup(project(local(), 6, test!.maxWorkers))).rejects.toBe(stop);
    expect(stderr).toHaveBeenCalledWith(
      "This run can start up to 2 of 6 workers. Other sessions hold 0 of the 57 Postgres connections\n",
    );
  });

  it.runIf(availableParallelism() > 1)("refuses a percent once Vitest counts it", async () => {
    // Vitest takes this over any --maxWorkers.
    vi.stubEnv("VITEST_MAX_WORKERS", undefined);
    cleanups.push(() => vi.unstubAllEnvs());
    const { test } = await resolveConfig({ config: false, maxWorkers: "100%" });

    await expect(setup(project(local(), 1, test!.maxWorkers))).rejects.toThrow(
      refusal(availableParallelism(), 1),
    );
  });

  // CI reaches its Postgres over TCP, and no other session shares it.
  it("goes on to the databases of a run over TCP", async () => {
    const ci = { kind: "given", url: "postgresql://127.0.0.1:1/ci" } as const;

    await expect(setup(project(ci, 2, 8))).rejects.toThrow("ECONNREFUSED");
  });
});
