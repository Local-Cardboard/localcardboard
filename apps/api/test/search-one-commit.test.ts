import { sql, type SQL } from "drizzle-orm";
import { PgDialect, type PgTransactionConfig } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it } from "vitest";
import { connectForImport } from "@/db/import-client";
import { DeadlineExceeded, type Db } from "@/db/query";
import { search, type SearchRequest } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import { hasRealPostgres } from "./db";
import { cardNames, database, searchData } from "./search-data";
import {
  loadStock,
  printingId,
  searchLines,
  testArea,
  testShops,
  testTags,
} from "./search-fixtures";

// Postgres checks a search's words, reads its warnings and finds its cards in separate
// statements. The reply must still describe one commit, as the daemon's one snapshot does.

const midtown = testShops[1]!;
const unlisted = { ...midtown, listed: false };
const faraway = {
  ...midtown,
  location: { lat: 35.4676, lng: -97.5164, source: "manual" as const },
};

searchData({ printings: searchLines, tags: testTags, control: "Wasteland" });

// Runs `change` once, after a search's checks and before its cards are read.
function changingBeforeCards(db: Db, change: (writer: Db) => Promise<unknown>): Db {
  const dialect = new PgDialect();
  let changed = false;
  const watching = (target: Db): Db =>
    new Proxy(target, {
      get(on, key, receiver) {
        if (key === "transaction") {
          return (work: (tx: Db) => Promise<unknown>, config?: PgTransactionConfig) =>
            on.transaction((tx) => work(watching(tx)), config);
        }
        if (key === "execute") {
          return async (query: SQL) => {
            if (!changed && dialect.sqlToQuery(query).sql.includes("coverage.counted_shops")) {
              changed = true;
              await connectForImport().withSession(change);
            }
            return on.execute(query);
          };
        }
        return Reflect.get(on, key, receiver);
      },
    });
  return watching(db);
}

describe.runIf(hasRealPostgres)("a search while an import commits", () => {
  beforeEach(async () => {
    await loadShops(database.db, testShops);
    await loadStock(database, [{ shop: "test-midtown", scryfallId: printingId("Shock") }]);
  });

  const shopSearch: SearchRequest = { text: "shop:test-midtown", area: testArea };
  const tagSearch: SearchRequest = { text: "t:instant function:burn", includeUnstocked: true };
  const renameTag = sql`UPDATE tag SET slug = 'scorch', label = 'scorch', aliases = '{}'
    WHERE kind = 'function' AND slug = 'burn'`;

  it.each([
    ["hides its shop", shopSearch, midtown, (writer: Db) => loadShops(writer, [unlisted])],
    ["lists its shop", shopSearch, unlisted, (writer: Db) => loadShops(writer, [midtown])],
    ["moves its shop", shopSearch, midtown, (writer: Db) => loadShops(writer, [faraway])],
    ["renames its tag", tagSearch, midtown, (writer: Db) => writer.execute(renameTag)],
  ])("shows one commit's warnings and cards when it %s", async (_, request, shop, change) => {
    const reply = async (db: Db) => {
      const result = await search(db, request);
      if (!result.ok) throw new Error(result.message);
      return { cards: cardNames(result), coverage: result.coverage, warnings: result.warnings };
    };
    await loadShops(database.db, [shop]);
    const before = await reply(database.db);
    const during = await reply(changingBeforeCards(database.db, change));
    const after = await reply(database.db);
    expect(after).not.toEqual(before);
    expect([before, after]).toContainEqual(during);
  });

  it("can still find the shop's cards after Postgres refuses a pattern", async () => {
    const result = await search(database.db, { text: "t:/(/ shop:test-midtown" });
    expect(result).toMatchObject({
      ok: true,
      total: 1,
      warnings: [{ text: "t:/(/", kind: "invalid" }],
    });
  });

  it("keeps a shop warning if the card lookup runs out of time", async () => {
    const slow = changingBeforeCards(database.db, async () => {
      throw new DeadlineExceeded();
    });
    expect(await search(slow, { text: "shop:nowhere Shock" })).toMatchObject({
      ok: false,
      refusal: "timed-out",
      warnings: [{ text: "shop:nowhere", kind: "no-such-shop" }],
    });
  });
});
