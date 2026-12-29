import { readdirSync, readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LatLng } from "@/db/geography";
import { databaseFactsProblem, readDatabaseFacts, writeMadeUpStock } from "@/db/search/dev-stock";
import { search, type SearchRequest } from "@/db/search/engine";
import { type Db, rows } from "@/db/query";
import { listCountedShops, loadShops } from "@/db/shops";
import {
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
  watchDatabaseWrites,
  type WatchedDatabase,
} from "./db";
import { rolledBack } from "./properties/shops-stock-helpers";
import {
  testPoint,
  loadPrintings,
  loadStock,
  printingId,
  searchLines,
  testShops,
  testArea,
} from "./search-fixtures";

let database: TestDatabase;
let writes: WatchedDatabase;

const load = async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, searchLines);
};

beforeAll(async () => {
  database = await openTestDatabase();
  writes = await watchDatabaseWrites(database, {
    leftEmpty: ["stock_line", "dropped_stock_line", "stock_arrival"],
  });
});

beforeEach(() => writes.loadUnlessHeld(load));

afterAll(async () => {
  await database.close();
});

async function find(text: string, options: Omit<SearchRequest, "text"> = {}) {
  const result = await search(database.db, { text, ...options });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result;
}

const names = async (text: string, options: Omit<SearchRequest, "text"> = {}) =>
  (await find(text, options)).cards.map((card) => card.name);

// Which stock lines count (in stock, at a counted shop, on a shown printing) is the stock
// module's, tested in stock.test.ts; these check what search makes of them.

describe("include:unstocked", () => {
  it("is off when negated", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: printingId("Shock") }]);
    expect(await names("shock or firebolt -include:unstocked")).toEqual(["Shock"]);
  });

  it("on its own, is refused like an empty search", async () => {
    expect(await search(database.db, { text: "include:unstocked" })).toMatchObject({
      ok: false,
      refusal: "empty",
    });
  });
});

describe("the search area", () => {
  it("gives each shop as the counted shops give it, with its lowest shop price", async () => {
    await loadStock(database, [
      { shop: "test-midtown", scryfallId: printingId("Shock"), shopPrice: "0.40" },
      { shop: "test-downtown", scryfallId: printingId("Shock") },
    ]);
    for (const area of [undefined, testArea]) {
      const [shock] = (await find("shock", { area })).cards;
      const [downtown, midtown] = await listCountedShops(database.db, { area });
      expect(shock?.shops).toEqual([
        { ...downtown, lowestShopPrice: "1.00" },
        { ...midtown, lowestShopPrice: "0.40" },
      ]);
    }
  });

  it("is never written into the search text", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: printingId("Shock") }]);
    const result = await find("shock", { area: testArea });
    const shown = JSON.stringify(result);
    expect(shown).not.toContain(String(testPoint.lat));
    expect(shown).not.toContain(String(testPoint.lng));
  });

  it("is refused before any query when its place is off the earth or its distance isn't one", async () => {
    const offEarth = (place: LatLng) =>
      [
        { place, miles: 10 },
        `a search area around ${place.lat},${place.lng} isn't on the earth`,
      ] as const;
    const notDistance = (miles: number) =>
      [{ place: testPoint, miles }, `a search area of ${miles} miles isn't an area`] as const;
    const queries = [vi.spyOn(database.db, "transaction"), vi.spyOn(database.db, "execute")];
    try {
      for (const [area, message] of [
        // PostGIS would search at latitude -20 instead.
        offEarth({ ...testPoint, lat: 200 }),
        notDistance(0),
      ]) {
        await expect(search(database.db, { text: "shock", area })).rejects.toThrow(
          new RangeError(message),
        );
      }
      for (const spy of queries) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of queries) spy.mockRestore();
    }
  });

  it("may be anywhere on the earth, the poles and the antimeridian too", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: printingId("Shock") }]);
    const milesAway = async (place: LatLng, miles = 10_000) => {
      const [shock] = (await find("shock", { area: { place, miles } })).cards;
      return shock?.shops.map((shop) => shop.distanceMiles);
    };
    const [fromDowntown] = (await milesAway(testPoint, testArea.miles)) ?? [];
    expect(fromDowntown).toBeCloseTo(0.7, 1);
    // Every longitude at a pole is the pole, and 180 and -180 are one meridian.
    const [fromNorthPole] = (await milesAway({ lat: 90, lng: 180 })) ?? [];
    expect(fromNorthPole).toBeGreaterThan(3_000);
    expect((await milesAway({ lat: 90, lng: -180 }))?.[0]).toBeCloseTo(fromNorthPole!, 6);
    expect((await milesAway({ lat: 90, lng: 0 }))?.[0]).toBeCloseTo(fromNorthPole!, 6);
    const [fromSouthPole] = (await milesAway({ lat: -90, lng: -180 })) ?? [];
    expect(fromSouthPole).toBeGreaterThan(fromNorthPole!);
    const [fromEast] = (await milesAway({ lat: 0, lng: 180 })) ?? [];
    expect((await milesAway({ lat: 0, lng: -180 }))?.[0]).toBeCloseTo(fromEast!, 6);
  });
});

describe("made-up stock", () => {
  const appFiles = () =>
    readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"))
      .sort();

  it("can be written only through the stock module: nothing else in the app names the stock table", () => {
    const naming = appFiles().filter((file) =>
      /stockLine|stock_line/.test(readFileSync(`src/${file}`, "utf8")),
    );
    expect(naming).toEqual(["db/schema.ts", "db/stock.ts"]);
  });

  it("is written by nothing in the app but the development stock loader", () => {
    const naming = (source: RegExp) =>
      appFiles().filter((file) => source.test(readFileSync(`src/${file}`, "utf8")));
    // The partial index in schema.ts and the stock module name the source to filter and
    // mark lines read. Only the loader writes it.
    expect(naming(/["'`]made-up["'`]/)).toEqual(["db/schema.ts", "db/stock.ts"]);
    expect(naming(/MADE_UP_SOURCE/)).toEqual(["db/search/dev-stock.ts", "db/stock.ts"]);
  });

  describe("the development stock loader", () => {
    it("reads the database's label", async () => {
      const [current] = await database.rows<{ name: string }>(
        sql`SELECT current_database() AS name`,
      );
      const label = (comment: string | null) => {
        const text = comment === null ? "NULL" : `'${comment.replaceAll("'", "''")}'`;
        return database.db.execute(sql.raw(`COMMENT ON DATABASE "${current?.name}" IS ${text}`));
      };
      const before = (await readDatabaseFacts(database.db)).label;
      await label("development");
      try {
        expect((await readDatabaseFacts(database.db)).label).toBe("development");
      } finally {
        await label(before);
      }
    });

    it("tells the search daemon its stock is behind, without asking for a full build", async () => {
      const read = (db: Db) =>
        rows<{ revision: string; full: string; published: string }>(
          db,
          sql`SELECT revision::text, full_revision::text AS full,
            published_revision::text AS published FROM search_publication`,
        );
      await rolledBack(database.db, async (tx) => {
        await tx.execute(sql`DELETE FROM search_publication`);
        await tx.execute(
          sql`INSERT INTO search_publication VALUES (1, 7, 5, 7, ${"ab".repeat(32)})`,
        );
        await writeMadeUpStock(tx);
        expect(await read(tx)).toEqual([{ revision: "8", full: "5", published: "7" }]);
      });
    });

    it("takes only a database labelled as a development one, over the local socket", () => {
      expect(databaseFactsProblem({ localSocket: true, label: "development" })).toBeNull();
      expect(databaseFactsProblem({ localSocket: true, label: null })).toMatch(/labelled/);
      expect(databaseFactsProblem({ localSocket: true, label: "live" })).toMatch(/labelled/);
      expect(databaseFactsProblem({ localSocket: false, label: "development" })).toMatch(/TCP/);
    });
  });
});
