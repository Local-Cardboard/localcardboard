import { existsSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { refreshCardNames } from "@/db/card-names";
import { loadShops } from "@/db/shops";
import { hasRealPostgres, openTestDatabase, resetSharedPglite } from "./db";
import {
  cgroupMemoryLimitBytes,
  pgliteWorkersForMemory,
  workerBudgetFor,
} from "./local-postgres-workers";
import { pgliteSnapshotPath, prunePgliteSnapshots } from "./pglite-snapshot";
import { loadPrintings, searchLines, testShops } from "./search-fixtures";
import { temporaryFolder } from "./temporary-folder";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  syncBuiltinESMExports();
});

const GIB = 1024 ** 3;

describe("PGlite worker budget", () => {
  it("caps PGlite workers at 4 and respects lower CPU counts", async () => {
    for (const [cpus, expected] of [
      [1, 1],
      [2, 2],
      [4, 4],
      [8, 4],
    ] as const) {
      vi.spyOn(os, "availableParallelism").mockReturnValue(cpus);
      syncBuiltinESMExports();
      const { limit } = await workerBudgetFor({ kind: "pglite" }, { VITEST: "true" });
      expect(limit, `${cpus} CPUs`).toBe(expected);
    }
  });

  it("caps PGlite workers by available memory and cgroup v2 hierarchy limits", async () => {
    expect(pgliteWorkersForMemory(2 * GIB, 4)).toBe(1);
    expect(pgliteWorkersForMemory(4 * GIB, 4)).toBe(1);
    expect(pgliteWorkersForMemory(5 * GIB, 4)).toBe(2);
    expect(pgliteWorkersForMemory(8 * GIB, 4)).toBe(4);
    expect(pgliteWorkersForMemory(16 * GIB, 4)).toBe(4);

    const files: Record<string, string> = {
      "/proc/self/cgroup": "0::/user.slice/localcardboardevals.slice/run-r1.scope\n",
      "/sys/fs/cgroup/user.slice/localcardboardevals.slice/run-r1.scope/memory.max": String(
        5 * GIB,
      ),
      "/sys/fs/cgroup/user.slice/localcardboardevals.slice/memory.max": String(21 * GIB),
      "/sys/fs/cgroup/user.slice/memory.max": "max\n",
      "/sys/fs/cgroup/memory.max": "max\n",
    };
    const read = (path: string) => {
      if (!(path in files)) throw new Error("ENOENT");
      return files[path]!;
    };
    expect(cgroupMemoryLimitBytes(read)).toBe(5 * GIB);
    // Tighter parent limit wins over a looser child limit.
    files["/sys/fs/cgroup/user.slice/localcardboardevals.slice/memory.max"] = String(4 * GIB);
    expect(cgroupMemoryLimitBytes(read)).toBe(4 * GIB);
    expect(cgroupMemoryLimitBytes(() => "0::/\n")).toBeUndefined();

    // LCB_PGLITE_WORKERS overrides the memory heuristic within CPU and MAX_WORKERS bounds.
    vi.spyOn(os, "availableParallelism").mockReturnValue(8);
    vi.spyOn(os, "totalmem").mockReturnValue(5 * GIB);
    syncBuiltinESMExports();
    expect((await workerBudgetFor({ kind: "pglite" }, { VITEST: "true" })).limit).toBe(2);
    expect(
      (await workerBudgetFor({ kind: "pglite" }, { VITEST: "true", LCB_PGLITE_WORKERS: "3" }))
        .limit,
    ).toBe(3);
  });
});

describe("PGlite snapshot cache", () => {
  it("prunes older snapshot tarballs while ignoring in-flight temp files", () => {
    const dir = temporaryFolder("lcb-pglite-prune-");
    const oldest = join(dir, `pglite-${"a".repeat(24)}.tar`);
    const middle = join(dir, `pglite-${"b".repeat(24)}.tar`);
    const newest = join(dir, `pglite-${"c".repeat(24)}.tar`);
    const inFlight = `${newest}.tmp.99999.1`;
    for (const file of [oldest, middle, newest, inFlight]) writeFileSync(file, "x");
    utimesSync(oldest, new Date(1_000), new Date(1_000));
    utimesSync(middle, new Date(2_000), new Date(2_000));
    utimesSync(newest, new Date(3_000), new Date(3_000));

    prunePgliteSnapshots(dir, newest);
    expect(readdirSync(dir).sort()).toEqual([
      `pglite-${"b".repeat(24)}.tar`,
      `pglite-${"c".repeat(24)}.tar`,
      `pglite-${"c".repeat(24)}.tar.tmp.99999.1`,
    ]);
  });

  it("can be disabled with LCB_PGLITE_SNAPSHOT=0", () => {
    expect(pgliteSnapshotPath("./drizzle", { LCB_PGLITE_SNAPSHOT: "0" })).toBeUndefined();
    expect(pgliteSnapshotPath("./drizzle", { LCB_PGLITE_SNAPSHOT_DIR: "/tmp/custom" })).toMatch(
      /^\/tmp\/custom\/pglite-[0-9a-f]{24}\.tar$/,
    );
  });
});

describe.skipIf(hasRealPostgres)("PGlite worker reuse", { timeout: 90_000 }, () => {
  it("reserves the shared slot synchronously during simultaneous first opens", async () => {
    await resetSharedPglite();
    const [first, second] = await Promise.all([openTestDatabase(), openTestDatabase()]);
    try {
      expect(second.db).not.toBe(first.db);
      await loadShops(first.db, testShops.slice(0, 1));
      expect(await second.rows(sql`SELECT slug FROM shop`)).toEqual([]);
    } finally {
      await second.close();
      await first.close();
    }

    // Only the first call claimed the shared slot; the second was closed as dedicated.
    const third = await openTestDatabase();
    try {
      expect(third.db).toBe(first.db);
      expect(await third.rows(sql`SELECT slug FROM shop`)).toEqual([]);
    } finally {
      await third.close();
    }
  });

  it("resets rows, identity sequences, extra tables and card_name between sequential handles", async () => {
    const first = await openTestDatabase();
    try {
      await loadShops(first.db, testShops.slice(0, 1));
      const [firstShop] = await first.rows<{ id: number }>(sql`SELECT id FROM shop`);
      expect(firstShop?.id).toBe(1);
      await loadPrintings(first, searchLines.slice(0, 2));
      await refreshCardNames(first.db);
      expect(await first.rows(sql`SELECT name FROM card_name`)).not.toEqual([]);
      await first.rows(sql`CREATE TABLE stray_reuse_check (v int)`);
      await first.rows(sql`INSERT INTO stray_reuse_check VALUES (42)`);
    } finally {
      await first.close();
    }

    const second = await openTestDatabase();
    try {
      expect(second.db).toBe(first.db);
      expect(await second.rows(sql`SELECT slug FROM shop`)).toEqual([]);
      expect(await second.rows(sql`SELECT name FROM card_name`)).toEqual([]);
      expect(
        await second.rows(
          sql`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = 'stray_reuse_check'`,
        ),
      ).toEqual([]);
      await loadShops(second.db, testShops.slice(0, 1));
      const [secondShop] = await second.rows<{ id: number }>(sql`SELECT id FROM shop`);
      expect(secondShop?.id).toBe(1);
    } finally {
      await second.close();
    }
  });

  it("keeps reusing the shared instance across vi.resetModules()", async () => {
    const first = await openTestDatabase();
    await first.close();

    vi.resetModules();
    const reloaded = await import("./db");
    const second = await reloaded.openTestDatabase();
    try {
      expect(second.db).toBe(first.db);
    } finally {
      await second.close();
    }
  });

  it("keeps Postgres's timeouts off a test's fake clock, even one that runs out during it", async () => {
    const database = await openTestDatabase();
    const limit = (ms: number) =>
      database.rows(sql`SELECT set_config('statement_timeout', ${String(ms)}, false)`);
    try {
      await limit(100);
      const { promise: ranOut, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 200);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await limit(60_000);
      await database.rows(sql`SELECT 1`);
      expect(vi.getTimerCount()).toBe(0);
      await ranOut;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      await database.close();
    }
  });

  it("saves a migrated snapshot, boots subsequent instances from it, and recovers from a corrupt file", async () => {
    const snapshotDir = temporaryFolder("lcb-pglite-snap-");
    vi.stubEnv("LCB_PGLITE_SNAPSHOT_DIR", snapshotDir);
    const expectedPath = pgliteSnapshotPath("./drizzle", {
      LCB_PGLITE_SNAPSHOT_DIR: snapshotDir,
    })!;

    // Cold boot creates and saves the migrated snapshot.
    await resetSharedPglite();
    const cold = await openTestDatabase();
    try {
      expect(existsSync(expectedPath)).toBe(true);
    } finally {
      await cold.close();
    }

    // Warm boot loads directly from the saved snapshot with PostGIS, pg_trgm and schema intact.
    await resetSharedPglite();
    const warm = await openTestDatabase();
    try {
      await loadShops(warm.db, testShops.slice(0, 1));
      const [row] = await warm.rows<{ slug: string; sim: number; hasPostgis: boolean }>(sql`
        SELECT slug, similarity(slug, slug) AS sim, PostGIS_Version() IS NOT NULL AS "hasPostgis"
        FROM shop
      `);
      expect(row).toEqual({ slug: testShops[0]!.slug, sim: 1, hasPostgis: true });
    } finally {
      await warm.close();
    }

    // Corrupt snapshot is deleted and transparently replaced with a fresh migrated boot.
    writeFileSync(expectedPath, "not-a-valid-tar-archive");
    await resetSharedPglite();
    const recovered = await openTestDatabase();
    try {
      const [row] = await recovered.rows<{ count: number }>(
        sql`SELECT count(*)::int AS count FROM shop`,
      );
      expect(row?.count).toBe(0);
      expect(existsSync(expectedPath)).toBe(true);
    } finally {
      await recovered.close();
    }
  });
});
