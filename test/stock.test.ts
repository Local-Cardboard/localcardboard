import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadShops } from "@/db/shops";
import { type ShopStock, type ShopStockLine, writeShopStock } from "@/db/stock";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { loadPrintings, printingId, searchLine, testShops } from "./search-fixtures";

// The stock module's write: one shop's whole stock from one source at a time (decisions
// 7, 62 and 80). The card page's read (#193) isn't built yet, so these tests read the
// stored lines back with SQL.

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, [searchLine("Shock"), searchLine("Firebolt")]);
});

afterAll(async () => {
  await database.close();
});

type LineChanges = Partial<Omit<ShopStockLine, "quantity" | "inStock">> &
  ({ quantity?: number } | { inStock: boolean });

// One Near Mint English nonfoil Shock at $1.00, a count of 1 unless the changes give a
// count or only a flag.
const shock = (changes: LineChanges = {}): ShopStockLine =>
  ({
    scryfallId: printingId("Shock"),
    finish: "nonfoil",
    condition: "near_mint",
    lang: "en",
    shopPrice: "1.00",
    ...("inStock" in changes ? {} : { quantity: 1 }),
    ...changes,
  }) as ShopStockLine;

const firebolt = (changes: LineChanges = {}): ShopStockLine =>
  shock({ scryfallId: printingId("Firebolt"), ...changes });

const arrived = new Date("2026-11-03T08:00:00Z");

const write = (lines: ShopStockLine[], changes: Partial<ShopStock> = {}) =>
  writeShopStock(database.db, {
    shop: "test-downtown",
    source: "test",
    arrivedAt: arrived,
    lines,
    ...changes,
  });

interface StoredLine {
  shop: string;
  name: string;
  finish: string;
  condition: string;
  lang: string;
  quantity: number | null;
  in_stock: boolean;
  shop_price: string | null;
  source: string;
  updated_at: string;
}

async function stored(): Promise<StoredLine[]> {
  return database.rows<StoredLine>(
    sql`SELECT shop.slug AS shop, card_printing.name, line.finish, line.condition, line.lang,
        line.quantity, line.in_stock, line.shop_price::text AS shop_price, line.source,
        to_char(line.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
      FROM stock_line AS line
      JOIN shop ON shop.id = line.shop_id
      JOIN card_printing ON card_printing.scryfall_id = line.scryfall_id
      ORDER BY shop.slug, card_printing.name, line.source, line.finish, line.condition, line.lang`,
  );
}

const summary = async () =>
  (await stored()).map((line) => `${line.shop} ${line.name} ${line.finish} ${line.source}`);

describe("a shop's stock from one source", () => {
  it("replaces that shop's earlier stock from the source, deleting a line it no longer lists", async () => {
    await write([shock(), firebolt()]);
    await write([shock({ finish: "foil" }), firebolt()]);
    expect(await summary()).toEqual([
      "test-downtown Firebolt nonfoil test",
      "test-downtown Shock foil test",
    ]);
  });

  it("leaves the shop's lines from other sources, and other shops' lines, alone", async () => {
    await write([shock()], { source: "a-file" });
    await write([shock()], { shop: "test-midtown" });
    await write([firebolt()]);
    await write([shock({ finish: "foil" })]);
    expect(await summary()).toEqual([
      "test-downtown Shock nonfoil a-file",
      "test-downtown Shock foil test",
      "test-midtown Shock nonfoil test",
    ]);
  });

  it("with no lines, deletes the shop's lines from that source", async () => {
    await write([shock(), firebolt()]);
    await write([shock()], { source: "a-file" });
    await write([]);
    expect(await summary()).toEqual(["test-downtown Shock nonfoil a-file"]);
  });

  it("takes over a line another source gave for the same copies, as the newest word on them", async () => {
    await write([shock({ quantity: 2 })], { source: "a-file" });
    await write([shock({ quantity: 5 })]);
    expect((await stored()).map((line) => [line.source, line.quantity])).toEqual([["test", 5]]);
  });
});

describe("last updated (decision 80)", () => {
  it("is the stock's arrival time on every line written, changed or not", async () => {
    await write([shock(), firebolt()], { arrivedAt: new Date("2026-11-01T08:00:00Z") });
    await write([firebolt()], {
      shop: "test-midtown",
      arrivedAt: new Date("2026-11-01T09:30:00Z"),
    });
    await write([shock(), firebolt({ quantity: 3, shopPrice: "0.75" })], {
      arrivedAt: new Date("2026-11-03T08:00:00Z"),
    });
    expect((await stored()).map((line) => [line.shop, line.name, line.updated_at])).toEqual([
      ["test-downtown", "Firebolt", "2026-11-03T08:00:00Z"],
      ["test-downtown", "Shock", "2026-11-03T08:00:00Z"],
      ["test-midtown", "Firebolt", "2026-11-01T09:30:00Z"],
    ]);
  });
});

describe("a line's count", () => {
  it("decides whether it is in stock; a line with no count keeps the flag it was given", async () => {
    await write([
      shock({ quantity: 4 }),
      shock({ condition: "lightly_played", quantity: 0 }),
      shock({ condition: "moderately_played", inStock: true }),
      shock({ condition: "damaged", inStock: false }),
    ]);
    expect((await stored()).map((line) => [line.condition, line.quantity, line.in_stock])).toEqual([
      ["damaged", null, false],
      ["lightly_played", 0, false],
      ["moderately_played", null, true],
      ["near_mint", 4, true],
    ]);
  });

  it("always agrees with its flag: a flag given beside a count is the count's", async () => {
    await write([
      { ...shock({ quantity: 0 }), inStock: true },
      { ...shock({ finish: "foil", quantity: 2 }), inStock: false },
    ] as ShopStockLine[]);
    expect((await stored()).map((line) => [line.finish, line.quantity, line.in_stock])).toEqual([
      ["foil", 2, true],
      ["nonfoil", 0, false],
    ]);
  });
});

describe("the stock table's rules, on a write", () => {
  it("keep one line per printing, finish, condition and language", async () => {
    await write([
      shock(),
      shock({ finish: "foil" }),
      shock({ condition: "lightly_played" }),
      shock({ lang: "ja" }),
    ]);
    await write([shock()], { shop: "test-midtown" });
    expect(await stored()).toHaveLength(5);
    await expect(write([shock(), shock({ quantity: 3 })])).rejects.toThrow();
  });

  it("take each of the five conditions", async () => {
    const conditions = [
      "near_mint",
      "lightly_played",
      "moderately_played",
      "heavily_played",
      "damaged",
    ] as const;
    expect(await write(conditions.map((condition) => shock({ condition })))).toBe(5);
  });

  it.each([
    ["a finish that isn't nonfoil, foil or etched", shock({ finish: "gilded" as "foil" })],
    ["a negative count", shock({ quantity: -1 })],
    ["a shop price of zero", shock({ shopPrice: "0.00" })],
    ["a negative shop price", shock({ shopPrice: "-1.00" })],
    ["a condition outside the five", shock({ condition: "mint" as "damaged" })],
    ["a language that isn't a Scryfall code", shock({ lang: "xx" })],
    [
      "a printing that isn't in Scryfall's file",
      shock({ scryfallId: "00000000-0000-4000-8000-000000000000" }),
    ],
  ])("refuse %s, and the shop's earlier stock stays", async (_, line) => {
    await write([firebolt()]);
    await expect(write([shock({ finish: "foil" }), line])).rejects.toThrow();
    expect(await summary()).toEqual(["test-downtown Firebolt nonfoil test"]);
  });

  it("refuse a shop that isn't stored", async () => {
    await expect(write([shock()], { shop: "no-such-shop" })).rejects.toThrow(/no-such-shop/);
  });
});
