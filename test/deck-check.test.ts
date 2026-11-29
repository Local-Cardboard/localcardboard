import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect, type PgTransactionConfig } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres, { type Sql } from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { rows, type Db } from "@/db/query";
import { loadShops } from "@/db/shops";
import { writeShopStock } from "@/db/stock";
import { checkDeck, type DeckCheck, type DeckCheckOptions } from "@/lib/deck/check";
import type { DeckEntry, DeckList } from "@/lib/deck/deck-list";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
  watchDatabaseWrites,
  type WatchedDatabase,
} from "./db";
import { testShop } from "./fixtures";
import {
  loadPrintings,
  loadStock,
  printingId,
  searchLines,
  testShops,
  tulsaArea,
} from "./search-fixtures";

let database: TestDatabase;
let writes: WatchedDatabase;

const load = async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, searchLines);
  await loadStock(database, [
    { shop: "test-downtown", scryfallId: printingId("Shock"), quantity: 1 },
    { shop: "test-downtown", scryfallId: printingId("Lightning Bolt", "m11") },
    { shop: "test-midtown", scryfallId: printingId("Emeritus of Conflict // Lightning Bolt") },
    { shop: "test-oklahoma-city", scryfallId: printingId("Shock"), quantity: 4 },
    { shop: "test-oklahoma-city", scryfallId: printingId("Firebolt") },
    { shop: "test-unlisted", scryfallId: printingId("Shock"), quantity: 9 },
  ]);
};

beforeAll(async () => {
  database = await openTestDatabase();
  writes = await watchDatabaseWrites(database);
});

beforeEach(() => writes.loadUnlessHeld(load));

afterAll(async () => {
  await database.close();
});

const deckOf = (entries: DeckEntry[]): DeckList => ({
  source: { kind: "paste" },
  entries,
  leftOut: [],
});

const twoShock: DeckEntry = {
  section: "main",
  quantity: 2,
  name: "Shock",
  scryfallId: printingId("Shock"),
};
const bolt: DeckEntry = { section: "main", quantity: 1, name: "Lightning Bolt" };
const maybeFirebolt: DeckEntry = { section: "maybe", quantity: 1, name: "Firebolt" };
const notACard: DeckEntry = { section: "sideboard", quantity: 3, name: "Not A Card" };
const deck = deckOf([twoShock, bolt, maybeFirebolt, notACard]);

async function shopsCovering(options: DeckCheckOptions = {}) {
  const check = await checkDeck(database.db, deck, options);
  if (!check.ok) throw new Error(check.refusal);
  return check.cover.shops.map(({ shop, covered }) => `${shop.slug} ${covered}`);
}

describe("checking a deck", () => {
  it("finds each counted entry's card and ranks the counted shops by copies covered", async () => {
    const check = await checkDeck(database.db, deck);
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.entries.map(({ entry, card }) => [entry.name, card.found])).toEqual([
      ["Shock", "card"],
      ["Lightning Bolt", "card"],
      ["Not A Card", "none"],
    ]);
    expect(check.cover.shops.map(({ shop, covered }) => `${shop.slug} ${covered}`)).toEqual([
      "test-downtown 2",
      "test-oklahoma-city 2",
      "test-midtown 0",
    ]);
    expect(check.shopsLeftOut).toBe(0);
  });

  it("counts the optional boards only when the player includes them", async () => {
    expect(await shopsCovering({ include: new Set(["maybe"]) })).toEqual([
      "test-oklahoma-city 3",
      "test-downtown 2",
      "test-midtown 0",
    ]);
  });

  it("with exact printings, counts only the printing an entry names", async () => {
    const check = await checkDeck(database.db, deck, { mode: "exact" });
    if (!check.ok) throw new Error(check.refusal);
    expect(check.cover.exactShortfall).toBe(1);
    expect(check.cover.shops.map(({ shop, covered }) => `${shop.slug} ${covered}`)).toEqual([
      "test-oklahoma-city 2",
      "test-downtown 1",
      "test-midtown 0",
    ]);
  });

  it("with a search area, ranks only the shops inside it, nearest first on a tie", async () => {
    await loadStock(database, [
      { shop: "test-midtown", scryfallId: printingId("Shock"), quantity: 2 },
      { shop: "test-midtown", scryfallId: printingId("Lightning Bolt", "m11") },
    ]);
    expect(await shopsCovering({ area: tulsaArea })).toEqual(["test-midtown 3", "test-downtown 2"]);
    const check = await checkDeck(database.db, deck, { area: { ...tulsaArea, miles: 300 } });
    if (!check.ok) throw new Error(check.refusal);
    expect(check.cover.shops[0]!.shop).toEqual({
      slug: "test-midtown",
      name: "Test Midtown Cards",
      distanceMiles: expect.closeTo(5.5, 0),
    });
  });

  it("ranks only the shops its stock read reached, and counts those left out", async () => {
    // Downtown's 2 lines fit and Oklahoma City's third passes 2. Midtown, between them by
    // slug, has none of these cards, so it was read and covers none.
    const check = await checkDeck(database.db, deck, { mostStockLines: 2 });
    if (!check.ok) throw new Error(check.refusal);
    expect(check.cover.shops.map(({ shop, covered }) => `${shop.slug} ${covered}`)).toEqual([
      "test-downtown 2",
      "test-midtown 0",
    ]);
    expect(check.shopsLeftOut).toBe(1);
  });

  it("runs inside the caller's transaction, leaving its timeout in place", async () => {
    await database.db.transaction(
      async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = '9s'`);
        const check = await checkDeck(tx, deck);
        if (!check.ok) throw new Error(check.refusal);
        expect(check.cover.shops.map(({ shop, covered }) => `${shop.slug} ${covered}`)).toEqual([
          "test-downtown 2",
          "test-oklahoma-city 2",
          "test-midtown 0",
        ]);
        const [setting] = await rows<{ timeout: string }>(
          tx,
          sql`SELECT current_setting('statement_timeout') AS timeout`,
        );
        expect(setting).toEqual({ timeout: "9s" });
        // With no card found, the stock read sends no statement.
        const none = await checkDeck(tx, deckOf([notACard]));
        if (!none.ok) throw new Error(none.refusal);
        expect(none.cover.shops.map(({ covered }) => covered)).toEqual([0, 0, 0]);
      },
      { isolationLevel: "repeatable read" },
    );
  });

  it("is refused past its time limit", async () => {
    expect(await checkDeck(database.db, deck, { timeLimitMs: 0 })).toEqual({
      ok: false,
      refusal: "timed-out",
    });
  });
});

// The database as a check reaches it, holding back the check's next statement once the
// one reading stock lines has answered, until `meanwhile` is done: a barrier between the
// stock read and the shops read, however the check groups its statements.
function pausedAfterStockRead(db: Db, meanwhile: () => Promise<void>) {
  const dialect = new PgDialect();
  const barrier = { passed: false };
  const pausing = (target: Db): Db =>
    new Proxy(target, {
      get(on, key, receiver) {
        if (key === "transaction") {
          return (work: (tx: Db) => Promise<unknown>, config?: PgTransactionConfig) =>
            on.transaction((tx) => work(pausing(tx)), config);
        }
        if (key === "execute") {
          return async (query: SQL) => {
            const result = await on.execute(query);
            if (!barrier.passed && dialect.sqlToQuery(query).sql.includes('"stock_line"')) {
              barrier.passed = true;
              await meanwhile();
            }
            return result;
          };
        }
        return Reflect.get(on, key, receiver);
      },
    });
  return { db: pausing(db), barrier };
}

describe.runIf(hasRealPostgres)("checking a deck while a shop and its stock arrive", () => {
  let other: Sql;
  const newShop = testShop("test-new", { name: "Test New Games" });
  const oneShock = deckOf([{ ...twoShock, quantity: 1 }]);

  // A second session lists a new shop and stocks one Shock there, in one commit.
  const deliver = () =>
    drizzle({ client: other }).transaction(async (tx) => {
      await loadShops(tx, [newShop]);
      await writeShopStock(tx, {
        shop: newShop.slug,
        source: "test",
        arrivedAt: new Date(),
        lines: [
          {
            scryfallId: printingId("Shock"),
            finish: "nonfoil",
            condition: "near_mint",
            lang: "en",
            quantity: 1,
            shopPrice: "1.00",
          },
        ],
      });
    });

  // The copies the new shop covers, or undefined when the check didn't rank it.
  const newShopCovers = (check: DeckCheck) => {
    if (!check.ok) throw new Error(check.refusal);
    return check.cover.shops.find(({ shop }) => shop.slug === newShop.slug)?.covered;
  };

  beforeAll(() => {
    other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  });

  afterAll(async () => {
    await other.end();
  });

  for (const mode of ["any", "exact"] as const) {
    it(`never ranks a shop without the stock that arrived with it, with ${mode} printings`, async () => {
      const paused = pausedAfterStockRead(database.db, deliver);
      const racing = await checkDeck(paused.db, oneShock, { mode });
      expect(paused.barrier.passed).toBe(true);
      // Never ranked without the copy that arrived with it.
      expect(newShopCovers(racing)).toBeOneOf([undefined, 1]);
      expect(newShopCovers(await checkDeck(database.db, oneShock, { mode }))).toBe(1);
    });
  }

  it("is refused once the delivery outlasts its time limit", async () => {
    const paused = pausedAfterStockRead(database.db, async () => {
      await deliver();
      await delay(1_100);
    });
    expect(await checkDeck(paused.db, oneShock, { timeLimitMs: 1_000 })).toEqual({
      ok: false,
      refusal: "timed-out",
    });
    expect(paused.barrier.passed).toBe(true);
  });

  it("in the caller's repeatable read transaction, ranks what its snapshot holds", async () => {
    await database.db.transaction(
      async (tx) => {
        await rows(tx, sql`SELECT count(*) FROM shop`);
        const paused = pausedAfterStockRead(tx, deliver);
        const racing = await checkDeck(paused.db, oneShock);
        expect(paused.barrier.passed).toBe(true);
        expect(newShopCovers(racing)).toBeOneOf([undefined, 1]);
      },
      { isolationLevel: "repeatable read" },
    );
    expect(newShopCovers(await checkDeck(database.db, oneShock))).toBe(1);
  });

  for (const isolationLevel of ["read committed", "read uncommitted"] as const) {
    it(`refuses the caller's ${isolationLevel} transaction, as a savepoint can't raise it`, async () => {
      await database.db.transaction(
        async (tx) => {
          await rows(tx, sql`SELECT count(*) FROM shop`);
          const paused = pausedAfterStockRead(tx, deliver);
          await expect(checkDeck(paused.db, oneShock)).rejects.toThrow(
            `reads of one snapshot need a repeatable read or serializable transaction, not ${isolationLevel}`,
          );
        },
        { isolationLevel },
      );
    });
  }

  it("is refused while the pool's only connection is in use", async () => {
    await database.db.transaction(async () => {
      const start = performance.now();
      const waiting = checkDeck(database.db, oneShock, { timeLimitMs: 1_500 });
      const result = await Promise.race([waiting, delay(3_000, "still waiting", { ref: false })]);
      expect(result).toEqual({ ok: false, refusal: "timed-out" });
      expect(performance.now() - start).toBeGreaterThanOrEqual(1_200);
    });
  });
});

describe("npm run deck", { timeout: 30_000 }, () => {
  const deckCommand = (...args: string[]) => {
    const ran = spawnSync(
      resolve("node_modules/.bin/tsx"),
      [resolve("src/lib/deck/command.ts"), ...args],
      { encoding: "utf8" },
    );
    return { status: ran.status, error: ran.stderr.trim() };
  };
  const saved = resolve("test/fixtures/moxfield-deck.json");

  it("exits with 1 on a mode it doesn't know, or a search area that isn't one", () => {
    expect(deckCommand("--saved", saved, "--mode", "both")).toEqual({
      status: 1,
      error: 'deck: --mode takes any or exact, not "both"',
    });
    expect(deckCommand("--saved", saved, "--place", "36.154,-95.9928")).toEqual({
      status: 1,
      error: "deck: --place needs --miles",
    });
    expect(deckCommand("--saved", saved, "--place", "36.154,-95.9928", "--miles", "0")).toEqual({
      status: 1,
      error: "deck: --miles takes a distance above 0, not 0",
    });
  });
});
