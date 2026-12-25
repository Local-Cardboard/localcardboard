import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { refreshCardNames } from "@/db/card-names";
import { loadShops } from "@/db/shops";
import { hasRealPostgres, openTestDatabase, resetSharedPglite } from "./db";
import { workerBudgetFor } from "./local-postgres-workers";
import { loadPrintings, searchLines, testShops } from "./search-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
});

describe("PGlite worker budget", () => {
  it("caps PGlite workers at 4 and respects lower CPU counts", async () => {
    for (const [cpus, expected] of [
      [1, 1],
      [2, 2],
      [4, 4],
      [8, 4],
      [16, 4],
      [64, 4],
    ] as const) {
      vi.spyOn(os, "availableParallelism").mockReturnValue(cpus);
      syncBuiltinESMExports();
      const { limit } = await workerBudgetFor({ kind: "pglite" }, { VITEST: "true" });
      expect(limit, `${cpus} CPUs`).toBe(expected);
    }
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
});
