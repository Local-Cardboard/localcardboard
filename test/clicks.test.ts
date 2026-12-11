import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { recordShopClick } from "@/db/clicks";
import { loadShops } from "@/db/shops";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { loadPrintings, printingId, searchLine, testShops } from "./search-fixtures";

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, [searchLine("Shock")]);
});

beforeEach(async () => {
  await database.rows(sql`TRUNCATE shop_click`);
});

afterAll(async () => {
  await database.close();
});

const clicks = () =>
  database.rows<{ slug: string; scryfall_id: string | null; page: string | null }>(
    sql`SELECT shop.slug, shop_click.scryfall_id, shop_click.page
      FROM shop_click JOIN shop ON shop.id = shop_click.shop_id`,
  );

describe("a shop click", () => {
  it("adds one row for a listed shop, with its shop, time, page and printing", async () => {
    const [before] = await database.rows<{ at: string }>(sql`SELECT clock_timestamp()::text AS at`);
    const click = { slug: "test-downtown", page: "card", scryfallId: printingId("Shock") };
    expect(await recordShopClick(database.db, click)).toBe(true);
    expect(
      await database.rows(sql`SELECT shop.slug, shop_click.page, shop_click.scryfall_id,
          shop_click.clicked_at BETWEEN ${before!.at}::timestamptz AND clock_timestamp() AS clicked_now
        FROM shop_click JOIN shop ON shop.id = shop_click.shop_id`),
    ).toEqual([
      { slug: "test-downtown", page: "card", scryfall_id: printingId("Shock"), clicked_now: true },
    ]);
  });

  it("adds no row for an unknown or unlisted shop, and says so", async () => {
    expect(await recordShopClick(database.db, { slug: "nope", page: "search" })).toBe(false);
    expect(await recordShopClick(database.db, { slug: "test-unlisted", page: "search" })).toBe(
      false,
    );
    expect(await clicks()).toEqual([]);
  });

  it("is stored with no printing when it names none", async () => {
    await recordShopClick(database.db, { slug: "test-midtown", page: "search" });
    expect(await clicks()).toEqual([{ slug: "test-midtown", scryfall_id: null, page: "search" }]);
  });

  it("still counts when its printing is not stored, with no printing", async () => {
    await recordShopClick(database.db, {
      slug: "test-midtown",
      page: "deck",
      scryfallId: "00000000-0000-4000-8000-000000000001",
    });
    await recordShopClick(database.db, { slug: "test-midtown", page: "deck", scryfallId: "nope" });
    expect(await clicks()).toEqual([
      { slug: "test-midtown", scryfall_id: null, page: "deck" },
      { slug: "test-midtown", scryfall_id: null, page: "deck" },
    ]);
  });

  it("is stored with no page when its page is outside the fixed list", async () => {
    await recordShopClick(database.db, { slug: "test-downtown", page: "nonsense" });
    expect(await clicks()).toEqual([{ slug: "test-downtown", scryfall_id: null, page: null }]);
  });

  it("adds a row for each click, even the same one twice", async () => {
    const click = { slug: "test-downtown", page: "shop" };
    await recordShopClick(database.db, click);
    await recordShopClick(database.db, click);
    expect(await clicks()).toEqual([
      { slug: "test-downtown", scryfall_id: null, page: "shop" },
      { slug: "test-downtown", scryfall_id: null, page: "shop" },
    ]);
  });
});
