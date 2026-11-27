import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TestProject } from "vitest/node";
import { acquireMachineLock, isFlockAvailable } from "../src/tools/machine-lock";
import { hasRealPostgres } from "./db";
import setup, {
  createDatabase,
  dropDatabase,
  dropStaleTestDatabases,
  listedCheckouts,
} from "./worker-databases";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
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
    const name = `lcb_test_drop_${process.pid}`;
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
