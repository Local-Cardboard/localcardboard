import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { writeMadeUpStock } from "@/db/search/dev-stock";
import { importShopFile } from "@/lib/shop-import";
import { importStockFile } from "@/lib/stock-import";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import { testShop } from "../fixtures";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { importSnapshot, setListLines, testPoint } from "../search-fixtures";
import { runs } from "./runs";

const MILES_APART = 5;
const shopAt = (n: number, listed = true) =>
  testShop(`test-shop-${n}`, {
    listed,
    // A degree of latitude is about 69 miles.
    location: {
      lat: testPoint.lat + (n * MILES_APART + 1) / 69,
      lng: testPoint.lng,
      source: "manual",
    },
  });
const PRINTINGS = Array.from({ length: 60 }, (_, n) => syntheticId(n + 1));

let database: TestDatabase;
let folder: string;

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "shops-stock-daemon-"));
  database = await openTestDatabase();
  await resetScryfall(database);
  await importSnapshot(database, {
    sets: setListLines,
    printings: PRINTINGS.map((_, n) => syntheticPrinting(n + 1)),
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await resetShops(database);
  await database.rows(sql`TRUNCATE import_run, search_publication`);
});

afterAll(async () => {
  await database.close();
  rmSync(folder, { recursive: true, force: true });
});

describe("a change to what a search reads about shops", () => {
  const SHOPS = [0, 1, 2];
  let fileNumber = 0;
  const file = (data: unknown, arrivedAt?: number) => {
    const path = join(folder, `${++fileNumber}.json`);
    writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data));
    if (arrivedAt !== undefined) utimesSync(path, new Date(arrivedAt), new Date(arrivedAt));
    return path;
  };

  type Step =
    | { kind: "stock file"; shop: number; minute: number; printings: number[]; broken: boolean }
    | { kind: "shop file"; listed: boolean[] }
    | { kind: "made-up stock"; undone: boolean };
  const step: fc.Arbitrary<Step> = fc.oneof(
    fc.record({
      kind: fc.constant("stock file" as const),
      shop: fc.constantFrom(...SHOPS),
      minute: fc.integer({ min: 0, max: 5 }),
      printings: fc.uniqueArray(fc.nat(PRINTINGS.length - 1), { maxLength: 4 }),
      broken: fc.boolean(),
    }),
    fc.record({
      kind: fc.constant("shop file" as const),
      listed: fc.array(fc.boolean(), { minLength: SHOPS.length, maxLength: SHOPS.length }),
    }),
    fc.record({ kind: fc.constant("made-up stock" as const), undone: fc.boolean() }),
  );

  async function take({ ...change }: Step): Promise<void> {
    if (change.kind === "shop file") {
      await importShopFile(database.db, file(change.listed.map((listed, n) => shopAt(n, listed))));
    } else if (change.kind === "stock file") {
      const lines = change.printings.map((n) => ({
        scryfallId: PRINTINGS[n]!,
        finish: "nonfoil",
        condition: "near_mint",
        lang: "en",
        quantity: change.minute,
        shopPrice: "1.00",
      }));
      const arrivedAt = Date.parse("2026-11-01") + change.minute * 60_000;
      const path = file(change.broken ? [...lines, "broken"] : lines, arrivedAt);
      await importStockFile(database.db, `test-shop-${change.shop}`, path);
    } else {
      const undo = new Error("rolls back the made-up stock");
      await database.db
        .transaction(async (tx) => {
          await writeMadeUpStock(tx);
          if (change.undone) throw undo;
        })
        .catch((error: unknown) => {
          if (error !== undo) throw error;
        });
    }
  }

  // (#1126) Made-up stock changed every line, and the daemon went on answering from the old
  // ones, as nothing said that it was behind.
  it("is saved with a new search revision, whichever command makes it, and one undone with none", async () => {
    const read = async () => {
      const [found] = await database.rows<{ seen: string; revision: string | null }>(sql`
        SELECT json_build_array(
            (SELECT json_agg(json_build_array(id, slug, name, location, listed, EXISTS (
                SELECT FROM stock_arrival WHERE shop_id = shop.id)) ORDER BY id) FROM shop),
            (SELECT json_agg(line ORDER BY line::text) FROM (SELECT shop_id, scryfall_id, finish,
              lang, shop_price FROM stock_line WHERE in_stock) line))::text AS seen,
          (SELECT revision::text FROM search_publication) AS revision`);
      return { seen: found!.seen, revision: Number(found!.revision ?? 0) };
    };
    let changes = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 4 }), async (steps) => {
        await resetShops(database);
        await database.rows(sql`TRUNCATE import_run`);
        await importShopFile(database.db, file(SHOPS.map((n) => shopAt(n))));
        for (const change of steps) {
          const before = await read();
          await take(change);
          const after = await read();
          if (after.seen !== before.seen) {
            changes += 1;
            expect(after.revision, change.kind).toBeGreaterThan(before.revision);
          } else if ("undone" in change && change.undone) {
            expect(after.revision).toBe(before.revision);
          }
        }
      }),
      { ...runs(8), examples: [[[{ kind: "made-up stock", undone: false }]]] },
    );
    expect(changes).toBeGreaterThan(0);
  });
});
