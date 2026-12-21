import { type SQL, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { recordSearchChange } from "@/db/import-run";
import { missedRefresh, readSearchState } from "@/db/search-edits";
import { loadShops } from "@/db/shops";
import { openTestDatabase, resetShops, type TestDatabase } from "./db";
import { testShops } from "./search-fixtures";

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await loadShops(database.db, testShops);
});

afterAll(async () => {
  await resetShops(database);
  await database.db.execute(sql`DELETE FROM card_type`);
  await database.db.execute(sql`DELETE FROM search_publication`);
  await database.close();
});

async function refreshAfter(...edits: (SQL | "stock" | "full")[]) {
  const read = async () => {
    // Postgres otherwise reports a connection's counts up to a second late.
    await database.db.execute(sql`SELECT pg_stat_force_next_flush()`);
    return readSearchState(database.db);
  };
  const seen = await read();
  for (const edit of edits) {
    if (typeof edit === "string") await recordSearchChange(database.db, edit);
    else await database.db.execute(edit);
  }
  return missedRefresh(seen, await read());
}

const editStock = sql`INSERT INTO stock_arrival (shop_id, source, arrived_at, lines_digest)
  SELECT id, gen_random_uuid()::text, now(), '' FROM shop`;
const editCards = sql`INSERT INTO card_type (catalog, type) VALUES ('test', gen_random_uuid()::text)`;

it("finds edits no import recorded, and picks the refresh that rereads them", async () => {
  expect(await refreshAfter()).toBeNull();
  expect(await refreshAfter(editStock)).toBe("stock");
  expect(await refreshAfter(sql`TRUNCATE stock_line`)).toBe("stock");
  expect(await refreshAfter(editCards)).toBe("full");
  expect(await refreshAfter(sql`TRUNCATE card_price`)).toBe("full");
  expect(await refreshAfter(sql`INSERT INTO shop_click (shop_id) SELECT id FROM shop`)).toBeNull();
  expect(missedRefresh(undefined, await readSearchState(database.db))).toBe("full");
});

it("leaves recorded changes to their import, except card edits beside a stock import", async () => {
  expect(await refreshAfter(editStock, "stock")).toBeNull();
  expect(await refreshAfter(editStock, editCards, "full")).toBeNull();
  expect(await refreshAfter(editCards, "stock")).toBe("full");
});
