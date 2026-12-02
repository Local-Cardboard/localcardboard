import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect, type PgTransactionConfig } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres, { type Sql } from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { rows, type Db } from "@/db/query";
import { loadShops } from "@/db/shops";
import { writeShopStock } from "@/db/stock";
import { checkDeck, type DeckCheck, type DeckCheckOptions } from "@/lib/deck/check";
import { runDeckCommand } from "@/lib/deck/command";
import type { DeckEntry, DeckList } from "@/lib/deck/deck-list";
import { errorMessage } from "@/lib/error-message";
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

  it.each([
    ["off-earth latitude", { ...tulsaArea, place: { ...tulsaArea.place, lat: 200 } }],
    ["off-earth longitude", { ...tulsaArea, place: { ...tulsaArea.place, lng: 180.5 } }],
    ["infinite latitude", { ...tulsaArea, place: { ...tulsaArea.place, lat: Infinity } }],
    ["NaN longitude", { ...tulsaArea, place: { ...tulsaArea.place, lng: NaN } }],
    ["distance that overflows in metres", { ...tulsaArea, miles: Number.MAX_VALUE }],
  ])("refuses a search area with %s before any database access", async (_case, area) => {
    const transaction = vi.spyOn(database.db, "transaction");
    const execute = vi.spyOn(database.db, "execute");
    try {
      await expect(checkDeck(database.db, deck, { area })).rejects.toThrow(RangeError);
      expect(transaction).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    } finally {
      transaction.mockRestore();
      execute.mockRestore();
    }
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
    await database.db.transaction(async (tx) => {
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
      // With no card found, every counted shop is ranked covering none.
      const none = await checkDeck(tx, deckOf([notACard]));
      if (!none.ok) throw new Error(none.refusal);
      expect(none.cover.shops.map(({ covered }) => covered)).toEqual([0, 0, 0]);
    });
  });

  it("is refused past its time limit", async () => {
    expect(await checkDeck(database.db, deck, { timeLimitMs: 0 })).toEqual({
      ok: false,
      refusal: "timed-out",
    });
  });

  it("is refused when ranking ends past its time limit", async () => {
    const timeLimitMs = 1_000;
    let ranking = false;
    const start = performance.now();
    // Only ranking reads an entry's quantity: it takes until past the time limit.
    const slowShock = {
      ...twoShock,
      get quantity() {
        ranking = true;
        while (performance.now() < start + timeLimitMs + 50);
        return 2;
      },
    };
    expect(await checkDeck(database.db, deckOf([slowShock]), { timeLimitMs })).toEqual({
      ok: false,
      refusal: "timed-out",
    });
    expect(ranking).toBe(true);
  });
});

// An advisory lock the check's statement that reads stock lines takes once it has its
// snapshot, before reading anything: holding it holds that statement there.
const GATE = 788_127;

// The database as a check reaches it, its statement that reads stock lines waiting at GATE.
function gatedAtStockRead(db: Db): Db {
  const dialect = new PgDialect();
  const gating = (target: Db): Db =>
    new Proxy(target, {
      get(on, key, receiver) {
        if (key === "transaction") {
          return (work: (tx: Db) => Promise<unknown>, config?: PgTransactionConfig) =>
            on.transaction((tx) => work(gating(tx)), config);
        }
        if (key === "execute") {
          return (query: SQL) => {
            if (!dialect.sqlToQuery(query).sql.includes('"stock_line"')) return on.execute(query);
            const gate = sql`(SELECT pg_advisory_xact_lock(${GATE}::bigint)) IS NOT NULL`;
            return on.execute(sql`SELECT gated.* FROM (${query}) AS gated WHERE ${gate}`);
          };
        }
        return Reflect.get(on, key, receiver);
      },
    });
  return gating(db);
}

describe.runIf(hasRealPostgres)("checking a deck while a shop and its stock arrive", () => {
  let other: Sql;
  const oneShock = deckOf([{ ...twoShock, quantity: 1 }]);

  // Lists the shop and stocks one Shock there, in one commit.
  const deliver = (db: Db, slug: string) =>
    db.transaction(async (tx) => {
      await loadShops(tx, [testShop(slug)]);
      await writeShopStock(tx, {
        shop: slug,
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

  // Waits, from another session, for the check's stock read to wait for GATE.
  async function waitingAtGate(db: Db, checking: Promise<DeckCheck>) {
    let ended = false;
    void checking.then(
      () => (ended = true),
      () => (ended = true),
    );
    for (;;) {
      const [lock] = await rows<{ waiting: boolean }>(
        db,
        sql`SELECT EXISTS (
          SELECT FROM pg_locks
          WHERE locktype = 'advisory' AND NOT granted AND objid::bigint = ${GATE}
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
        ) AS waiting`,
      );
      if (lock!.waiting) return;
      if (ended) {
        const check = JSON.stringify(await checking);
        throw new Error(`the check ended before its stock read reached the gate: ${check}`);
      }
      await delay(10);
    }
  }

  // Checks the deck on `db` while a second session holds GATE: once the check's stock read
  // waits there, the session lists test-new with one Shock and commits, `holdMs` later.
  async function checkWhileDelivering(db: Db, options: DeckCheckOptions = {}, holdMs = 0) {
    let checking!: Promise<DeckCheck>;
    await drizzle({ client: other }).transaction(async (holder) => {
      await holder.execute(sql`SELECT pg_advisory_xact_lock(${GATE}::bigint)`);
      checking = checkDeck(gatedAtStockRead(db), oneShock, options);
      await waitingAtGate(holder, checking);
      await deliver(holder, "test-new");
      await delay(holdMs);
    });
    return checking;
  }

  // The copies the shop covers, or undefined when the check didn't rank it.
  const covers = (check: DeckCheck, slug: string) => {
    if (!check.ok) throw new Error(check.refusal);
    return check.cover.shops.find(({ shop }) => shop.slug === slug)?.covered;
  };

  beforeAll(() => {
    other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  });

  afterAll(async () => {
    await other.end();
  });

  for (const mode of ["any", "exact"] as const) {
    it(`never ranks a shop without the stock that arrived with it, with ${mode} printings`, async () => {
      const racing = await checkWhileDelivering(database.db, { mode });
      expect(covers(racing, "test-new")).toBeOneOf([undefined, 1]);
      expect(covers(await checkDeck(database.db, oneShock, { mode }), "test-new")).toBe(1);
    });
  }

  it("is refused once the delivery outlasts its time limit", async () => {
    const racing = await checkWhileDelivering(database.db, { timeLimitMs: 1_000 }, 1_100);
    expect(racing).toEqual({ ok: false, refusal: "timed-out" });
    expect(covers(await checkDeck(database.db, oneShock), "test-new")).toBe(1);
  });

  const rollBack = new Error("rolls back the caller's transaction");
  for (const isolationLevel of [
    "read uncommitted",
    "read committed",
    "repeatable read",
    "serializable",
  ] as const) {
    it(`in the caller's ${isolationLevel} transaction, ranks its own writes, never half a delivery`, async () => {
      const settings = sql`SELECT current_setting('statement_timeout') AS timeout,
        current_setting('lock_timeout') AS lock`;
      let racing!: DeckCheck;
      let before: unknown;
      let after: unknown;
      const caller = database.db.transaction(
        async (tx) => {
          await tx.execute(sql`SET LOCAL statement_timeout = '9s'`);
          await tx.execute(sql`SET LOCAL lock_timeout = '4s'`);
          await rows(tx, sql`SELECT count(*) FROM shop`);
          await deliver(tx, "test-own");
          before = await rows(tx, settings);
          racing = await checkWhileDelivering(tx);
          after = await rows(tx, settings);
          throw rollBack;
        },
        { isolationLevel },
      );
      await expect(caller).rejects.toBe(rollBack);
      expect(covers(racing, "test-own")).toBe(1);
      expect(covers(racing, "test-new")).toBeOneOf([undefined, 1]);
      expect(after).toEqual(before);
      const next = await checkDeck(database.db, oneShock);
      expect(covers(next, "test-own")).toBeUndefined();
      expect(covers(next, "test-new")).toBe(1);
    });
  }

  it("is refused while the pool's only connection is in use", async () => {
    await database.db.transaction(async () => {
      const start = performance.now();
      const waiting = checkDeck(database.db, oneShock, { timeLimitMs: 500 });
      const result = await Promise.race([waiting, delay(3_000, "still waiting", { ref: false })]);
      expect(result).toEqual({ ok: false, refusal: "timed-out" });
      expect(performance.now() - start).toBeGreaterThanOrEqual(400);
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

  // Runs in this process on the test database, with `input` as standard input.
  const deckPrints = async (args: string[], input: string) => {
    let out = "";
    await runDeckCommand(args, {
      withDb: (work) => work(database.db),
      readStdin: async () => input,
      print: (text) => (out += `${text}\n`),
    });
    return out.trim().split("\n");
  };

  it("prints each shop's subtotal to the cent, past what a number holds", async () => {
    // 903 entries of 999 copies, all at downtown's $99,999,999.99, the most a stock
    // line's shop price holds.
    const shock = printingId("Shock");
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, quantity: 903 * 999, shopPrice: "99999999.99" },
      { shop: "test-oklahoma-city", scryfallId: shock, quantity: 3, shopPrice: "1.35" },
      {
        shop: "test-oklahoma-city",
        scryfallId: shock,
        finish: "foil",
        quantity: 2,
        shopPrice: null,
      },
      { shop: "test-midtown", scryfallId: shock, quantity: 1, shopPrice: null },
    ]);
    const paste = Array.from({ length: 903 }, () => "999 Shock").join("\n");
    const printed = await deckPrints(["--paste", "-"], paste);
    // Each shop's line, without the entries it is short of.
    expect(printed.filter((line) => line.startsWith("  test-"))).toEqual([
      "  test-downtown: 902097 of 902097 copies, $90209699990979.03",
      "  test-oklahoma-city: 5 of 902097 copies, $4.05, 2 copies with no shop price",
      "  test-midtown: 1 of 902097 copies, 1 copy with no shop price",
    ]);
  });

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

describe("npm run deck on a saved deck's collector number", { timeout: 30_000 }, () => {
  const folder = mkdtempSync(join(tmpdir(), "deck-saved-"));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  // The test deck with its first printing's collector number replaced, saved to a file.
  const savedWithNumber = (cn: string) => {
    const deck = JSON.parse(readFileSync("test/fixtures/moxfield-deck.json", "utf8"));
    deck.boards.mainboard.cards.EbPg6.printingData[0].card.cn = cn;
    const file = join(folder, `${cn.codePointAt(0)}.json`);
    writeFileSync(file, JSON.stringify(deck));
    return file;
  };

  // Runs in this process on the test database, counting each time it connects.
  const deckCommand = async (args: string[]) => {
    let connects = 0;
    let out = "";
    try {
      await runDeckCommand(args, {
        withDb: <T>(work: (db: Db) => Promise<T>) => {
          connects += 1;
          return work(database.db);
        },
        readStdin: async () => "",
        print: (text) => (out += text),
      });
      return { connects, out, error: "" };
    } catch (error) {
      return { connects, out, error: errorMessage(error) };
    }
  };

  it("refuses an unpaired surrogate with or without --parse-only, before any lookup", async () => {
    const refused = {
      connects: 0,
      out: "",
      error:
        "Moxfield's deck is not in the shape we read: entries.0.collectorNumber: holds an unpaired surrogate",
    };
    for (const half of ["\ud800", "\udc00"]) {
      const file = savedWithNumber(half);
      expect(await deckCommand(["--saved", file, "--parse-only"])).toEqual(refused);
      expect(await deckCommand(["--saved", file])).toEqual(refused);
    }
  });

  it("looks a pair up as any other collector number", async () => {
    const asSaved = await deckCommand(["--saved", savedWithNumber("309")]);
    const paired = await deckCommand(["--saved", savedWithNumber("\u{1d7d9}")]);
    expect(paired).toEqual({
      ...asSaved,
      out: asSaved.out.replace("(m21 309)", "(m21 \u{1d7d9})"),
    });
    expect(paired).toMatchObject({ connects: 1, error: "" });
  });
});
