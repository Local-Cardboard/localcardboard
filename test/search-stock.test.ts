import { readdirSync, readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  databaseFactsProblem,
  developmentDatabaseProblem,
  readDatabaseFacts,
} from "@/db/search/dev-stock";
import { search, type SearchRequest } from "@/db/search/engine";
import { listCountedShops, loadShops } from "@/db/shops";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import {
  downtownTulsa,
  loadPrintings,
  loadStock,
  markMissing,
  printingId,
  searchLines,
  testShops,
  tulsaArea,
} from "./search-fixtures";

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, searchLines);
});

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

const tulsa = tulsaArea;

const BOLTS = [
  "Boltwing Marauder",
  "Emeritus of Conflict // Lightning Bolt",
  "Firebolt",
  "Lightning Bolt",
];

describe("search, by default", () => {
  it("shows only cards with at least one copy at a listed shop (decision 60)", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: printingId("Shock"), quantity: 2 },
      { shop: "test-midtown", scryfallId: printingId("Boltwing Marauder"), quantity: null },
      // Not listed.
      { shop: "test-unlisted", scryfallId: printingId("Lightning Bolt", "lea") },
      // No copies left.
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

  it("leaves out stock at a missing printing, with the printing (decision 77)", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: printingId("Shock") },
      { shop: "test-downtown", scryfallId: printingId("Lightning Bolt", "lea") },
    ]);
    await markMissing(database, [printingId("Shock"), printingId("Lightning Bolt", "lea")]);
    // Lightning Bolt still matches by its m11 printing, which no shop has; Shock not at all.
    expect(await find("shock or lightning")).toMatchObject({ total: 0, leftOut: 2 });
    expect(await names("shock or lightning include:unstocked")).toEqual([
      "Emeritus of Conflict // Lightning Bolt",
      "Lightning Bolt",
    ]);
  });
});

describe("include:unstocked", () => {
  it("shows the cards no shop has, each marked as not in stock", async () => {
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

describe("the search area (decision 74)", () => {
  it("counts only listed shops within its distance, each with its distance, nearest first", async () => {
    await loadStock(database, [
      { shop: "test-oklahoma-city", scryfallId: printingId("Shock") },
      { shop: "test-midtown", scryfallId: printingId("Shock") },
      { shop: "test-downtown", scryfallId: printingId("Shock") },
      { shop: "test-unlisted", scryfallId: printingId("Shock") },
    ]);
    const [shock] = (await find("shock", { area: tulsa })).cards;
    expect(shock?.shops.map((shop) => shop.slug)).toEqual(["test-downtown", "test-midtown"]);
    expect(shock?.shops[0]?.distanceMiles).toBeCloseTo(0.7, 1);
    expect(shock?.shops[1]?.distanceMiles).toBeCloseTo(5.5, 1);
  });

  it("leaves out and counts a card stocked only outside it", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: printingId("Shock") },
      { shop: "test-oklahoma-city", scryfallId: printingId("Firebolt") },
    ]);
    expect(await find("shock or firebolt", { area: tulsa })).toMatchObject({
      total: 1,
      leftOut: 1,
      cards: [{ name: "Shock" }],
    });
    const unstocked = await find("shock or firebolt include:unstocked", { area: tulsa });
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
    for (const area of [undefined, tulsa]) {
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
    const result = await find("shock", { area: tulsa });
    const shown = JSON.stringify(result);
    expect(shown).not.toContain(String(downtownTulsa.lat));
    expect(shown).not.toContain(String(downtownTulsa.lng));
  });

  it("must have a distance above zero", async () => {
    for (const miles of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        search(database.db, { text: "shock", area: { place: downtownTulsa, miles } }),
      ).rejects.toThrow(RangeError);
    }
  });
});

describe("made-up stock (decision 66)", () => {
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
    const writing = appFiles().filter((file) =>
      /["'`]made-up["'`]/.test(readFileSync(`src/${file}`, "utf8")),
    );
    expect(writing).toEqual(["db/search/dev-stock.ts"]);
  });

  describe("the development stock loader", () => {
    const socket = { PGHOST: "/var/run/postgresql" };

    it("takes this machine's local socket", () => {
      expect(developmentDatabaseProblem("postgresql:///localcardboard", socket)).toBeNull();
    });

    it.each([
      ["a host in the URL", "postgres://localcardboard:x@localhost:5432/localcardboard", socket],
      ["a server elsewhere", "postgresql://db.example.com/localcardboard", socket],
      ["no socket to fall back on", "postgresql:///localcardboard", {}],
      ["PGHOST naming a host", "postgresql:///localcardboard", { PGHOST: "localhost" }],
      ["no URL", "", socket],
    ])("refuses %s", (_, url, env) => {
      expect(developmentDatabaseProblem(url, env)).toMatch(/local socket/);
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

    it("takes only a database labelled as a development one, over the local socket", () => {
      expect(databaseFactsProblem({ localSocket: true, label: "development" })).toBeNull();
      expect(databaseFactsProblem({ localSocket: true, label: null })).toMatch(/labelled/);
      expect(databaseFactsProblem({ localSocket: true, label: "live" })).toMatch(/labelled/);
      expect(databaseFactsProblem({ localSocket: false, label: "development" })).toMatch(/TCP/);
    });
  });
});
