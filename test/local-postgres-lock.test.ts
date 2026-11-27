import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isFlockAvailable } from "../src/tools/machine-lock";
import { acquireLocalPostgresLock, needsLocalPostgresLock } from "./local-postgres-lock";
import type { TestDatabaseChoice } from "./test-database";

const hasFlock = isFlockAvailable();

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// A lock file of the test's own, never the one real runs share.
function lockPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "local-postgres-lock-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "tests.lock");
}

async function acquire(options: Parameters<typeof acquireLocalPostgresLock>[0]) {
  const lock = await acquireLocalPostgresLock(options);
  cleanups.push(() => lock.release());
  return lock;
}

describe("needsLocalPostgresLock", () => {
  const socket = "/var/run/postgresql";
  const cases: [string, TestDatabaseChoice, Record<string, string>, boolean][] = [
    [
      "a run's own database",
      { kind: "local", url: `postgresql:///lcb_test_x?host=${socket}` },
      {},
      true,
    ],
    [
      "a given database through the socket",
      { kind: "given", url: `postgresql:///mine?host=${socket}` },
      {},
      true,
    ],
    [
      "a given database with PGHOST at the socket",
      { kind: "given", url: "postgresql:///mine" },
      { PGHOST: socket },
      true,
    ],
    [
      "the socket as the URL's host",
      { kind: "given", url: "postgresql://%2Fvar%2Frun%2Fpostgresql/mine" },
      {},
      true,
    ],
    [
      "a given database with a trailing slash on the socket",
      { kind: "given", url: `postgresql:///mine?host=${socket}/` },
      {},
      true,
    ],
    [
      "a given database with repeated host query params",
      { kind: "given", url: `postgresql:///mine?host=/tmp&host=${socket}` },
      {},
      true,
    ],
    [
      "a given database with comma-separated hosts",
      { kind: "given", url: `postgresql:///mine?host=${socket},localhost` },
      {},
      true,
    ],
    [
      "a given database with empty host query param falling back to PGHOST",
      { kind: "given", url: "postgresql:///mine?host=" },
      { PGHOST: socket },
      true,
    ],
    [
      "a given database with no host, so localhost",
      { kind: "given", url: "postgresql:///mine" },
      {},
      false,
    ],
    [
      "CI's database over TCP",
      { kind: "given", url: "postgres://ci:ci@localhost:5432/ci" },
      { PGHOST: socket },
      false,
    ],
    ["PGlite", { kind: "pglite" }, {}, false],
  ];

  it.each(cases)("for %s is %s", (_, choice, env, expected) => {
    expect(needsLocalPostgresLock(choice, env)).toBe(expected);
  });

  it("matches the resolved symlink target of the local socket directory", () => {
    let resolved: string | undefined;
    try {
      resolved = realpathSync(socket);
    } catch {
      return;
    }
    expect(
      needsLocalPostgresLock({ kind: "given", url: `postgresql:///mine?host=${resolved}` }, {}),
    ).toBe(true);
    expect(
      needsLocalPostgresLock(
        { kind: "given", url: `postgresql://${encodeURIComponent(resolved)}/mine` },
        {},
      ),
    ).toBe(true);
  });
});

describe("acquireLocalPostgresLock", () => {
  it.skipIf(!hasFlock)(
    "makes a second run wait, and say so, until the first releases the lock",
    async () => {
      const path = lockPath();
      const firstWaited = vi.fn();
      const first = await acquire({ lockPath: path, notifyAfterMs: 200, onWait: firstWaited });
      expect(first.held).toBe(true);
      const order: string[] = [];
      const secondWaited = vi.fn();
      const second = acquire({ lockPath: path, notifyAfterMs: 200, onWait: secondWaited }).then(
        () => order.push("second taken"),
      );

      await vi.waitFor(() => expect(secondWaited).toHaveBeenCalledWith(path));
      expect(firstWaited).not.toHaveBeenCalled();
      order.push("first releasing");
      await first.release();
      await second;
      expect(order).toEqual(["first releasing", "second taken"]);
    },
  );

  it.skipIf(!hasFlock)("frees the lock as soon as the process holding it is killed", async () => {
    const path = lockPath();
    const lockModule = pathToFileURL(resolve("test/local-postgres-lock.ts")).href;
    const script = `
      const { acquireLocalPostgresLock } = await import(${JSON.stringify(lockModule)});
      await acquireLocalPostgresLock({ lockPath: ${JSON.stringify(path)} });
      console.log("acquired");`;
    const args = ["--import", "tsx", "--input-type=module", "-e", script];
    const holder = spawn(process.execPath, args, {
      detached: true,
      stdio: ["ignore", "pipe", "inherit"],
    });
    const ended = new Promise((resolve) =>
      holder.once("exit", (code, signal) => resolve(signal ?? code)),
    );
    cleanups.push(() => {
      holder.kill("SIGKILL");
      return ended;
    });
    await new Promise((resolve) => holder.stdout.once("data", resolve));

    const waited = vi.fn();
    let taken = false;
    const waiter = acquire({ lockPath: path, notifyAfterMs: 100, onWait: waited }).then(
      () => (taken = true),
    );
    await vi.waitFor(() => expect(waited).toHaveBeenCalled());
    expect(taken).toBe(false);

    holder.kill("SIGKILL");
    expect(await ended).toBe("SIGKILL");
    await waiter;
  });

  it("goes ahead without a lock where there is no flock", async () => {
    const lock = await acquireLocalPostgresLock({
      lockPath: lockPath(),
      flockBin: "definitely-missing-flock-binary",
    });
    expect(lock.held).toBe(false);
    await expect(lock.release()).resolves.toBeUndefined();
  });

  it("frees the lock once however many times it is released", async () => {
    const path = lockPath();
    const lock = await acquire({ lockPath: path });
    await Promise.all([lock.release(), lock.release()]);
    await lock.release();
    await expect(acquire({ lockPath: path })).resolves.toBeDefined();
  });

  it.skipIf(!hasFlock)("fails with flock's reason when it can't open the lock file", async () => {
    const path = join(lockPath(), "..", "missing", "tests.lock");
    await expect(acquireLocalPostgresLock({ lockPath: path })).rejects.toThrow(
      /cannot open lock file/,
    );
  });
});
