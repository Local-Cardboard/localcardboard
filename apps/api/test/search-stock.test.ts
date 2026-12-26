import { readdirSync, readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LatLng } from "@/db/geography";
import {
  databaseFactsProblem,
  developmentDatabaseProblem,
  readDatabaseFacts,
  writeMadeUpStock,
} from "@/db/search/dev-stock";
import { search, type SearchRequest } from "@/db/search/engine";
import { type Db, rows } from "@/db/query";
import { listCountedShops, loadShops } from "@/db/shops";
import { writeShopStock } from "@/db/stock";
import {
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
  watchDatabaseWrites,
  type WatchedDatabase,
} from "./db";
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

const BOLTS = [
  "Boltwing Marauder",
  "Emeritus of Conflict // Lightning Bolt",
  "Firebolt",
  "Lightning Bolt",
];

// Which stock lines count (in stock, at a counted shop, on a shown printing) is the stock
// module's, tested in stock.test.ts; these check what search makes of them.

describe("search, by default", () => {
  it("shows only cards with at least one copy at a listed shop", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: printingId("Shock"), quantity: 2 },
      { shop: "test-midtown", scryfallId: printingId("Boltwing Marauder"), quantity: null },
      { shop: "test-unlisted", scryfallId: printingId("Lightning Bolt", "lea") },
      { shop: "test-midtown", scryfallId: printingId("Firebolt"), quantity: 0 },
    ]);
    expect(await names("bolt or shock")).toEqual(["Boltwing Marauder", "Shock"]);
  });

  it("counts the matching cards it left out", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: printingId("Shock") }]);
    const result = await find("bolt or shock");
    expect(result).toMatchObject({ total: 1, leftOut: 4 });
    expect(await find("shock")).toMatchObject({ total: 1, leftOut: 0 });
  });
});

describe("coverage on Postgres alone", () => {
  const within = (miles: number) => ({ area: { place: testPoint, miles } });

  it("tells no shops, no reports, some reports and all reports apart", async () => {
    const none = { total: 0, leftOut: 1 };
    expect(await find("shock", within(0.1))).toMatchObject({
      ...none,
      coverage: { status: "no-shops", countedShops: 0, shopsWithArrivals: 0 },
    });
    expect(await find("shock", within(1))).toMatchObject({
      ...none,
      coverage: { status: "unknown", countedShops: 1, shopsWithArrivals: 0 },
    });
    await writeShopStock(database.db, {
      shop: "test-downtown",
      source: "test",
      arrivedAt: new Date(),
      lines: [],
    });
    expect(await find("shock", within(1))).toMatchObject({
      ...none,
      coverage: { status: "all-reported", countedShops: 1, shopsWithArrivals: 1 },
    });
    expect(await find("shock", within(10))).toMatchObject({
      ...none,
      coverage: { status: "partial", countedShops: 2, shopsWithArrivals: 1 },
    });
    expect(await find("shock")).toMatchObject({
      ...none,
      coverage: { status: "partial", countedShops: 3, shopsWithArrivals: 1 },
    });
  });
});

describe("include:unstocked", () => {
  it("shows cards with no matching copies reported and marks each one", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: printingId("Shock") }]);
    const result = await find("bolt or shock include:unstocked");
    expect(result).toMatchObject({ total: 5, leftOut: 0, warnings: [] });
    expect(result.cards.map((card) => [card.name, card.inStock, card.shops.length])).toEqual([
      ...BOLTS.map((name) => [name, false, 0]),
      ["Shock", true, 1],
    ]);
  });

  it("is off when negated", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: printingId("Shock") }]);
    expect(await names("shock or firebolt -include:unstocked")).toEqual(["Shock"]);
  });

  it("warns and ignores include=unstocked but accepts include:unstocked", async () => {
    await loadStock(database, [{ shop: "test-downtown", scryfallId: printingId("Shock") }]);
    expect(await find("shock or firebolt include=unstocked")).toMatchObject({
      total: 1,
      leftOut: 1,
      warnings: [{ text: "include=unstocked", kind: "unknown" }],
    });
    expect(await names("shock or firebolt include:unstocked")).toEqual(["Firebolt", "Shock"]);
  });

  it("on its own, is refused like an empty search", async () => {
    expect(await search(database.db, { text: "include:unstocked" })).toMatchObject({
      ok: false,
      refusal: "empty",
    });
  });
});

describe("each in-stock card", () => {
  it("lists its shops, with slug, name and lowest shop price", async () => {
    await loadStock(database, [
      {
        shop: "test-downtown",
        scryfallId: printingId("Lightning Bolt", "lea"),
        shopPrice: "450.00",
      },
      { shop: "test-downtown", scryfallId: printingId("Lightning Bolt", "m11"), shopPrice: "1.50" },
      {
        shop: "test-downtown",
        scryfallId: printingId("Lightning Bolt", "m11"),
        finish: "foil",
        shopPrice: "12.00",
      },
      { shop: "test-midtown", scryfallId: printingId("Lightning Bolt", "m11"), shopPrice: null },
      { shop: "test-oklahoma-city", scryfallId: printingId("Lightning Bolt", "lea") },
      { shop: "test-unlisted", scryfallId: printingId("Lightning Bolt", "m11"), shopPrice: "0.25" },
      // No copies left, so its lower price doesn't count.
      {
        shop: "test-midtown",
        scryfallId: printingId("Lightning Bolt", "lea"),
        quantity: 0,
        shopPrice: "0.50",
      },
    ]);
    const [bolt] = (await find('!"lightning bolt" -emeritus')).cards;
    expect(bolt?.inStock).toBe(true);
    expect(bolt?.shops).toEqual([
      { slug: "test-downtown", name: "Test Downtown Games", lowestShopPrice: "1.50" },
      { slug: "test-midtown", name: "Test Midtown Cards", lowestShopPrice: null },
      { slug: "test-oklahoma-city", name: "Test OKC Collectibles", lowestShopPrice: "1.00" },
    ]);
  });
});

describe("the search area", () => {
  it("leaves out and counts a card stocked only outside it", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: printingId("Shock") },
      { shop: "test-oklahoma-city", scryfallId: printingId("Firebolt") },
    ]);
    expect(await find("shock or firebolt", { area: testArea })).toMatchObject({
      total: 1,
      leftOut: 1,
      cards: [{ name: "Shock" }],
    });
    const unstocked = await find("shock or firebolt include:unstocked", { area: testArea });
    expect(unstocked.cards.map((card) => [card.name, card.inStock])).toEqual([
      ["Firebolt", false],
      ["Shock", true],
    ]);
  });

  it("with none set, every listed shop counts, with no distances", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: printingId("Shock") },
      { shop: "test-oklahoma-city", scryfallId: printingId("Firebolt") },
    ]);
    const result = await find("shock or firebolt");
    expect(result.cards.map((card) => card.name)).toEqual(["Firebolt", "Shock"]);
    expect(result.cards.flatMap((card) => card.shops)).not.toContainEqual(
      expect.objectContaining({ distanceMiles: expect.anything() }),
    );
  });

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
        offEarth({ ...testPoint, lat: -90.5 }),
        offEarth({ ...testPoint, lng: 180.5 }),
        offEarth({ ...testPoint, lat: Number.POSITIVE_INFINITY }),
        // PostGIS would find no shop in it.
        offEarth({ ...testPoint, lng: Number.NaN }),
        // @ts-expect-error JavaScript callers can supply numeric strings.
        offEarth({ ...testPoint, lat: "36" }),
        // @ts-expect-error A boolean longitude would coerce to zero.
        offEarth({ ...testPoint, lng: false }),
        // @ts-expect-error JavaScript callers can supply numeric strings.
        notDistance("10"),
        // @ts-expect-error A boolean distance would coerce to one mile.
        notDistance(true),
        notDistance(0),
        notDistance(-1),
        notDistance(Number.NaN),
        notDistance(Number.POSITIVE_INFINITY),
        // Its metres overflow to Infinity, which PostGIS would read as everywhere.
        notDistance(Number.MAX_VALUE),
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
    // The table, and the stock module. M4's importer writes through the module.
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
    const url = "postgresql:///stock_dev";
    const socket = "/var/run/postgresql";

    afterEach(() => vi.unstubAllEnvs());

    it.each([
      { url, host: socket, local: true },
      { url: url + "?application_name=stock", host: socket, local: true },
      { url: url + "?host=%2Fvar%2Frun%2Fpostgresql&port=5433", host: undefined, local: true },
      { url: url + "?host=localhost", host: socket, local: false },
      { url: "postgresql://localhost/stock_dev", host: socket, local: false },
      { url, host: undefined, local: false },
      { url, host: "localhost", local: false },
    ])("checks the transport for $url with PGHOST=$host", async ({ url, host, local }) => {
      vi.stubEnv("PGHOST", host);
      const client = postgres(url);
      try {
        const problem = developmentDatabaseProblem(client.options.path);
        if (local) expect(problem).toBeNull();
        else expect(problem).toMatch(/local socket/);
      } finally {
        await client.end();
      }
    });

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
      const undo = new Error("undo");
      const written = database.db.transaction(async (tx) => {
        await tx.execute(sql`DELETE FROM search_publication`);
        await tx.execute(
          sql`INSERT INTO search_publication VALUES (1, 7, 5, 7, ${"ab".repeat(32)})`,
        );
        await writeMadeUpStock(tx);
        expect(await read(tx)).toEqual([{ revision: "8", full: "5", published: "7" }]);
        throw undo;
      });
      await expect(written).rejects.toBe(undo);
    });

    it("takes only a database labelled as a development one, over the local socket", () => {
      expect(databaseFactsProblem({ localSocket: true, label: "development" })).toBeNull();
      expect(databaseFactsProblem({ localSocket: true, label: null })).toMatch(/labelled/);
      expect(databaseFactsProblem({ localSocket: true, label: "live" })).toMatch(/labelled/);
      expect(databaseFactsProblem({ localSocket: false, label: "development" })).toMatch(/TCP/);
    });
  });
});
