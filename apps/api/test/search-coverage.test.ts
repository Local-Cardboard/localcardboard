import { execFile } from "node:child_process";
import { cpSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { publishImports } from "@/db/publish-search";
import { answerSearch } from "@/db/search/search-endpoint";
import { loadShops } from "@/db/shops";
import { writeShopStock } from "@/db/stock";
import { importStockFile } from "@/lib/stock-import";
import { apiBin } from "@/tools/api-paths";
import { resetShops, type TestDatabase } from "./db";
import {
  closeDaemonDatabase,
  daemonTestGate,
  openDaemonDatabase,
  SOL_RING_STOCK,
  startSearchDaemon,
  verified,
  type RunningDaemon,
} from "./search-daemon-fixture";
import { loadStock, testShops } from "./search-fixtures";

const daemon = daemonTestGate("test/search-coverage.test.ts");
const solRing = "6ad8011d-3471-4369-9d68-b264cc027487";
const downtown = "place=36.154,-95.9928&miles=1";
const tenMiles = "place=36.154,-95.9928&miles=10";

describe.skipIf(daemon.skip)("search coverage", () => {
  let database: TestDatabase;
  let running: RunningDaemon;

  beforeAll(async () => {
    database = await openDaemonDatabase();
  });

  async function start() {
    await resetShops(database);
    await loadShops(database.db, testShops);
    await loadStock(database, [
      { shop: "test-oklahoma-city", ...SOL_RING_STOCK },
      { shop: "test-unlisted", ...SOL_RING_STOCK },
    ]);
    await writeShopStock(database.db, {
      shop: "test-midtown",
      source: "test",
      arrivedAt: new Date(),
      lines: [],
    });
    running = await startSearchDaemon(daemon.requireBinary(), "lcb-search-coverage-");
    await verified(database, running.checkedGeneration());
  }

  function useDaemon() {
    vi.stubEnv("LCB_SEARCH_SOCKET", running.socket);
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
  }

  afterEach(() => vi.unstubAllEnvs());

  afterAll(() => closeDaemonDatabase(database));

  async function search(area: string, query = "q=sol+ring") {
    const request = new Request(`http://localhost/api/search?${query}&${area}`);
    const { response } = await answerSearch(database.db, request);
    return response.json();
  }

  describe("read from one daemon", () => {
    beforeAll(start);
    beforeEach(useDaemon);
    afterAll(() => running?.stop());

    it.each([
      ["no-shops", "place=36.154,-95.9928&miles=0.1", 0, 0],
      ["unknown", downtown, 1, 0],
      ["partial", tenMiles, 2, 1],
      ["all-reported", "place=36.0742,-95.9839&miles=1", 1, 1],
      ["partial", "", 3, 2],
    ] as const)(
      "Postgres, daemon and card agree on %s for '%s'",
      async (status, area, countedShops, shopsWithArrivals) => {
        const request = new Request(`http://localhost/api/cards/${solRing}?${area}`);
        const { response } = await answerCard(database.db, request, { cardKey: solRing });
        const card = await response.json();
        const snapshot = await search(area);
        vi.stubEnv("LCB_SEARCH_SOCKET", "");
        const postgres = await search(area);
        const expected = { status, countedShops, shopsWithArrivals };
        expect({
          card: card.coverage,
          daemon: snapshot.coverage,
          postgres: postgres.coverage,
        }).toEqual({
          card: expected,
          daemon: expected,
          postgres: expected,
        });
      },
    );

    it("keeps coverage across filters, grouping, missing matches and pages", async () => {
      for (const socket of [running.socket, ""]) {
        vi.stubEnv("LCB_SEARCH_SOCKET", socket);
        for (const query of [
          "q=shop:test-midtown+sol+ring",
          "q=sol+ring+include:unstocked+unique:prints",
          "q=nonexistent",
          "q=sol+ring+include:unstocked&page=2",
        ]) {
          expect(await search(tenMiles, query), query).toMatchObject({
            ok: true,
            coverage: { status: "partial", countedShops: 2, shopsWithArrivals: 1 },
          });
        }
        const refusal = await search(tenMiles, "q=");
        expect(refusal).toMatchObject({ ok: false, refusal: "empty" });
        expect(refusal).not.toHaveProperty("coverage");
      }
    });
  });

  describe("after a delivery", () => {
    beforeEach(async () => {
      await start();
      useDaemon();
    });
    afterEach(() => running?.stop());

    it("publishes the stock command's delivery before the next search", async ({ signal }) => {
      expect(await search(tenMiles)).toMatchObject({ ok: true, total: 0 });
      const file = join(running.folder, "stock.json");
      const line = { ...SOL_RING_STOCK, finish: "nonfoil", condition: "near_mint", lang: "en" };
      writeFileSync(file, JSON.stringify([line]));

      // Run from the repository root. Only the API directory has a binary (CI builds debug).
      const api = join(running.folder, "apps/api");
      const release = join(api, "searchd/target/release");
      mkdirSync(release, { recursive: true });
      symlinkSync(resolve(running.binary), join(release, "lcb-search"));
      cpSync("src", join(api, "src"), { recursive: true });
      for (const path of ["data", "package.json", "tsconfig.json", "node_modules"]) {
        symlinkSync(resolve(path), join(api, path));
      }
      symlinkSync(resolve("../../node_modules"), join(running.folder, "node_modules"));
      vi.stubEnv("LCB_SEARCH_SNAPSHOT", running.snapshot);
      await promisify(execFile)(
        apiBin("tsx"),
        [
          "--tsconfig",
          "apps/api/tsconfig.json",
          "apps/api/src/imports/stock.ts",
          "test-midtown",
          file,
        ],
        { cwd: running.folder, signal },
      );

      const published = await search(tenMiles);
      expect(published).toMatchObject({
        ok: true,
        total: 1,
        cards: [{ shops: [{ slug: "test-midtown" }] }],
      });
      vi.stubEnv("LCB_SEARCH_SOCKET", "");
      expect(published).toEqual(await search(tenMiles));
    });

    it("publishes a first empty arrival with a stock-only refresh", async () => {
      expect(await search(downtown)).toMatchObject({ coverage: { status: "unknown" } });
      const file = join(running.folder, "empty.json");
      writeFileSync(file, "[]");
      expect(await importStockFile(database.db, "test-downtown", file)).toMatchObject({
        status: "succeeded",
      });
      await expect(search(downtown)).rejects.toThrow(/pending/);
      vi.stubEnv("LCB_SEARCH_SNAPSHOT", running.snapshot);
      expect(await publishImports(running.binary)).toMatchObject({ refresh: "stock" });
      expect(await search(downtown)).toMatchObject({
        coverage: { status: "all-reported", countedShops: 1, shopsWithArrivals: 1 },
        total: 0,
        leftOut: 1,
      });
    });
  });
});
