import { sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Area } from "@/db/geography";
import { type Db, rows } from "@/db/query";
import { conditions, finishes } from "@/db/schema";
import { loadShops } from "@/db/shops";
import {
  cardsStock,
  cardStock,
  type ShopStock,
  type ShopStockLine,
  stockSummaryOfShown,
  writeShopStock,
} from "@/db/stock";
import { isShown } from "@/db/shown-printings";
import { errorMessage } from "@/lib/error-message";
import { scryfallLanguages } from "@/lib/scryfall/languages";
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
  markMissing,
  printingId,
  searchLine,
  searchLines,
  testShops,
  TWO_CARD_REVERSIBLE_ID,
  tulsaArea,
  twoCardReversibleLine,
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

// Each write's stock arrives a minute after the test's last one, the first at `arrived`,
// unless the write says when: a source's stock replaces its earlier one only when it
// arrived later (decision 142).
let writesInTest = 0;
beforeEach(() => {
  writesInTest = 0;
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

// A card's key: its oracle ID, as the fixture gives it.
const cardKey = (name: string, set?: string) =>
  (JSON.parse(searchLine(name, set)) as { oracle_id: string }).oracle_id;

const write = (lines: ShopStockLine[], changes: Partial<ShopStock> = {}) =>
  writeShopStock(database.db, {
    shop: "test-downtown",
    source: "test",
    arrivedAt: new Date(arrived.getTime() + writesInTest++ * 60_000),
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
}

async function stored(): Promise<StoredLine[]> {
  return database.rows<StoredLine>(
    sql`SELECT shop.slug AS shop, card_printing.name, line.finish, line.condition, line.lang,
        line.quantity, line.in_stock, line.shop_price::text AS shop_price, line.source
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

  // Two connections, so real Postgres only (Greptile on PR #188): without the shop's row
  // locked, the later write deletes nothing it can't yet see and both batches stay.
  it.runIf(hasRealPostgres)(
    "waits for an overlapping write of the same shop and source, so the later one is the whole stock",
    { timeout: 15_000 },
    async () => {
      const { waited } = await overlapping(
        (db) => writeShopStock(db, stockAt("2026-11-03", [shock(), firebolt()])),
        (db) => writeShopStock(db, stockAt("2026-11-04", [shock({ finish: "foil" })])),
      );
      expect(waited).toBe(true);
      expect(await summary()).toEqual(["test-downtown Shock foil test"]);
    },
  );
});

// A stock of `lines` from the source "test" at test-downtown that arrived on `day`.
const stockAt = (
  day: string,
  lines: ShopStockLine[],
  changes: Partial<ShopStock> = {},
): ShopStock => ({
  shop: "test-downtown",
  source: "test",
  arrivedAt: new Date(day),
  lines,
  ...changes,
});

// Runs `first` in a transaction on the test's connection and, while it is open, `second`
// on a connection of its own. The transaction commits once `second` has finished or is
// waiting on a lock, so a test decides the same way however slowly that connection starts.
// Gives what `second` gave, and whether it waited.
async function overlapping<T>(
  first: (db: Db) => Promise<unknown>,
  second: (db: Db) => Promise<T>,
): Promise<{ result: T; waited: boolean }> {
  const other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    const [backend] = await other<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    const pid = backend!.pid;
    let later: Promise<T> | undefined;
    let waited = false;
    await database.db.transaction(async (tx) => {
      await first(tx);
      let settled = false;
      later = second(drizzle({ client: other })).finally(() => {
        settled = true;
      });
      const giveUp = Date.now() + 10_000;
      while (!settled) {
        // Asked inside the open transaction: its connection is the test's only one.
        const waiting = await rows<{ pid: number }>(
          tx,
          sql`SELECT pid FROM pg_locks WHERE pid = ${pid} AND NOT granted`,
        );
        if (waiting.length > 0) {
          waited = true;
          break;
        }
        if (Date.now() > giveUp) throw new Error("the later write neither finished nor waited");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    return { result: await later!, waited };
  } finally {
    await other.end();
  }
}

describe("which of a source's stocks is its latest (decision 142)", () => {
  const shockAtShops = async () =>
    (await cardStock(database.db, cardKey("Shock"))).map((line) => [
      line.shop.slug,
      line.quantity,
      line.lastUpdated.toISOString(),
    ]);
  const day = (date: string) => ({ arrivedAt: new Date(date) });

  it("keeps two copies that arrived Nov 2 when one copy that arrived Nov 1 is written after them", async () => {
    expect(await write([shock({ quantity: 2 })], day("2026-11-02"))).toEqual({
      kind: "written",
      lines: 1,
    });
    expect(await write([shock({ quantity: 1 })], day("2026-11-01"))).toEqual({
      kind: "stale",
      latestArrivedAt: new Date("2026-11-02"),
    });
    // The other order of writing, at another shop, ends the same.
    const midtown = { shop: "test-midtown" };
    await write([shock({ quantity: 1 })], { ...midtown, ...day("2026-11-01") });
    await write([shock({ quantity: 2 })], { ...midtown, ...day("2026-11-02") });
    expect(await shockAtShops()).toEqual([
      ["test-downtown", 2, "2026-11-02T00:00:00.000Z"],
      ["test-midtown", 2, "2026-11-02T00:00:00.000Z"],
    ]);
  });

  it("keeps an empty stock's arrival, so an older stock brings back nothing, new lines included", async () => {
    await write([shock()], day("2026-11-01"));
    expect(await write([], day("2026-11-03"))).toEqual({ kind: "written", lines: 0 });
    expect(await write([shock({ quantity: 3 }), firebolt()], day("2026-11-02"))).toEqual({
      kind: "stale",
      latestArrivedAt: new Date("2026-11-03"),
    });
    expect(await summary()).toEqual([]);
  });

  it("changes nothing for the same lines arriving again at the same time, and refuses others", async () => {
    await write([shock({ quantity: 2 }), firebolt()], day("2026-11-02"));
    // The same lines as stored: in another order, a printing ID in capitals, a shop price
    // that rounds to the same cent.
    const sameLines = [
      firebolt({ shopPrice: "1.004" }),
      shock({ quantity: 2, scryfallId: printingId("Shock").toUpperCase() }),
    ];
    expect(await write(sameLines, day("2026-11-02"))).toEqual({ kind: "unchanged" });
    for (const otherLines of [[shock({ quantity: 3 }), firebolt()], [shock({ quantity: 2 })], []]) {
      await expect(write(otherLines, day("2026-11-02"))).rejects.toThrow(
        "test-downtown's stock from test that arrived at 2026-11-02T00:00:00.000Z was written " +
          "before with other lines",
      );
    }
    expect((await stored()).map((line) => [line.name, line.quantity])).toEqual([
      ["Firebolt", 1],
      ["Shock", 2],
    ]);
    const midtown = { shop: "test-midtown", ...day("2026-11-02") };
    expect(await write([], midtown)).toEqual({ kind: "written", lines: 0 });
    expect(await write([], midtown)).toEqual({ kind: "unchanged" });
  });

  it("gives a line another source also lists to the stock that arrived later, in either order of writing", async () => {
    const older = { source: "a-file", ...day("2026-11-01") };
    const newer = day("2026-11-02");
    await write([shock({ quantity: 2 })], older);
    expect(await write([shock({ quantity: 5 })], newer)).toEqual({ kind: "written", lines: 1 });
    const midtown = { shop: "test-midtown" };
    await write([shock({ quantity: 5 })], { ...midtown, ...newer });
    // The older stock is its source's latest, but the line stays the newer one's.
    expect(await write([shock({ quantity: 2 })], { ...midtown, ...older })).toEqual({
      kind: "written",
      lines: 0,
    });
    expect((await stored()).map((line) => [line.shop, line.source, line.quantity])).toEqual([
      ["test-downtown", "test", 5],
      ["test-midtown", "test", 5],
    ]);
  });

  it("gives a line two sources list at the same arrival time to the source first in byte order", async () => {
    // "Zeta" comes before "alpha" in byte order, after it in an English dictionary's.
    const at = day("2026-11-02");
    await write([shock({ quantity: 2 })], { source: "alpha", ...at });
    await write([shock({ quantity: 7 })], { source: "Zeta", ...at });
    const midtown = { shop: "test-midtown", ...at };
    await write([shock({ quantity: 7 })], { source: "Zeta", ...midtown });
    await write([shock({ quantity: 2 })], { source: "alpha", ...midtown });
    expect((await stored()).map((line) => [line.shop, line.source, line.quantity])).toEqual([
      ["test-downtown", "Zeta", 7],
      ["test-midtown", "Zeta", 7],
    ]);
  });

  it("doesn't let an older stock bring back a line its newer owner dropped; a later one can", async () => {
    await write([shock({ quantity: 2 })], { source: "a-file", ...day("2026-11-01") });
    await write([shock({ quantity: 5 })], day("2026-11-02"));
    await write([firebolt()], day("2026-11-04"));
    // Arrived after a-file's latest, but before the stock that took the line over.
    expect(
      await write([shock({ quantity: 2 })], { source: "a-file", ...day("2026-11-01T12:00Z") }),
    ).toEqual({ kind: "written", lines: 0 });
    expect(await summary()).toEqual(["test-downtown Firebolt nonfoil test"]);
    // Arrived after the stock that last listed the line, before the one that dropped it:
    // the line is a-file's again, as it would be had this stock been written before that drop.
    expect(
      await write([shock({ quantity: 3 })], { source: "a-file", ...day("2026-11-03") }),
    ).toEqual({ kind: "written", lines: 1 });
    expect(await shockAtShops()).toEqual([["test-downtown", 3, "2026-11-03T00:00:00.000Z"]]);
  });

  it("brings back a line its own source dropped once a later stock from it lists it again", async () => {
    await write([shock(), firebolt()], day("2026-11-01"));
    await write([firebolt()], day("2026-11-02"));
    await write([shock({ quantity: 4 }), firebolt()], day("2026-11-03"));
    expect(await shockAtShops()).toEqual([["test-downtown", 4, "2026-11-03T00:00:00.000Z"]]);
  });

  // Each stock is named by its source and the day it arrived.
  const stockOf = (name: string, lines: ShopStockLine[]): [string, ShopStock] => {
    const [, source, date] = /^(\w+)@(.+)$/.exec(name)!;
    return [name, stockAt(`2026-11-${date}`, lines, { source })];
  };

  // Every order of `items`.
  const orders = <T>(items: readonly T[]): T[][] =>
    items.length <= 1
      ? [[...items]]
      : items.flatMap((item, index) =>
          orders(items.toSpliced(index, 1)).map((rest) => [item, ...rest]),
        );

  // What the card's page shows of Shock and which source's line it is, after writing the
  // stocks in each order, each order from no stock at all.
  async function shockInEveryOrder(stocks: [string, ShopStock][]) {
    const ends: Record<string, unknown> = {};
    for (const order of orders(stocks)) {
      await database.rows(sql`TRUNCATE stock_line, dropped_stock_line, stock_arrival`);
      for (const [, stock] of order) await writeShopStock(database.db, stock);
      const sources = (await stored())
        .filter((line) => line.name === "Shock")
        .map((line) => line.source);
      ends[order.map(([name]) => name).join(" ")] = { shock: await shockAtShops(), sources };
    }
    return ends;
  }

  const endsEveryTime = (ends: Record<string, unknown>, end: unknown) =>
    expect(ends).toEqual(Object.fromEntries(Object.keys(ends).map((order) => [order, end])));

  it.each([
    ["stays gone once its last source drops it", [], []],
    ["stays the later stock's though an earlier one comes last", [shock({ quantity: 2 })], [2]],
  ])("ends the same in every order of writing: a line %s", async (_, latestLines, counts) => {
    const ends = await shockInEveryOrder([
      stockOf("a@01", [shock({ quantity: 1 })]),
      stockOf("a@03", latestLines),
    ]);
    const shown = counts.map((count) => ["test-downtown", count, "2026-11-03T00:00:00.000Z"]);
    endsEveryTime(ends, { shock: shown, sources: counts.map(() => "a") });
  });

  it("ends a line in every order of writing when the stock that took it over is dropped by its own source's later one", async () => {
    // b listed Shock, a took it over, then a's later stock left it out. Written in the order
    // they arrived, nothing hands the line back to b.
    const ends = await shockInEveryOrder([
      stockOf("b@01", [shock({ quantity: 1 })]),
      stockOf("a@02", [shock({ quantity: 2 })]),
      stockOf("a@04", [firebolt()]),
    ]);
    endsEveryTime(ends, { shock: [], sources: [] });
  });

  it("keeps a line taken over by another source, in every order, after the first one's empty stock", async () => {
    const ends = await shockInEveryOrder([
      stockOf("a@01", [shock({ quantity: 2 })]),
      stockOf("b@02", [shock({ quantity: 5 })]),
      stockOf("a@03", []),
    ]);
    endsEveryTime(ends, {
      shock: [["test-downtown", 5, "2026-11-02T00:00:00.000Z"]],
      sources: ["b"],
    });
  });

  it("gives a line, in every order, to the source that listed it last, though an earlier holder dropped it after", async () => {
    // c took the line over from a before a's later stock left it out: a's drop isn't c's.
    const ends = await shockInEveryOrder([
      stockOf("b@01", [shock({ quantity: 1 })]),
      stockOf("a@02", [shock({ quantity: 2 })]),
      stockOf("c@03", [shock({ quantity: 7 })]),
      stockOf("a@04", []),
    ]);
    endsEveryTime(ends, {
      shock: [["test-downtown", 7, "2026-11-03T00:00:00.000Z"]],
      sources: ["c"],
    });
  });

  it("ends a line in every order once the source that listed it last drops it, whoever listed it before", async () => {
    const ends = await shockInEveryOrder([
      stockOf("b@01", [shock({ quantity: 1 })]),
      stockOf("a@02", [shock({ quantity: 2 })]),
      stockOf("c@03", [shock({ quantity: 7 })]),
      stockOf("c@05", [firebolt()]),
    ]);
    endsEveryTime(ends, { shock: [], sources: [] });
  });

  it("ends a line in every order when the source first in byte order lists it at the same time, then drops it", async () => {
    const ends = await shockInEveryOrder([
      stockOf("alpha@02", [shock({ quantity: 2 })]),
      stockOf("Zeta@02", [shock({ quantity: 7 })]),
      stockOf("Zeta@03", []),
    ]);
    endsEveryTime(ends, { shock: [], sources: [] });
  });

  it("refuses a line a later stock from another source dropped, keeping the source's stock and its arrival", async () => {
    // a listed Firebolt on Nov 2, then left it out: a stock from b that arrived before then
    // writes no Firebolt, but its line must still be one the stock table takes.
    await write([shock({ quantity: 3 })], { source: "b", ...day("2026-11-01") });
    await write([firebolt()], { source: "a", ...day("2026-11-02") });
    await write([], { source: "a", ...day("2026-11-04") });
    await expect(
      write([firebolt({ quantity: -1 })], { source: "b", ...day("2026-11-01T12:00Z") }),
    ).rejects.toThrow(
      "a stock line's count must be 0 or more, not -1 (test-downtown's stock line of " +
        `printing ${printingId("Firebolt")}: nonfoil, near_mint, en)`,
    );
    expect(await shockAtShops()).toEqual([["test-downtown", 3, "2026-11-01T00:00:00.000Z"]]);
    // b's latest stock is still the one of Nov 1.
    expect(
      await write([shock({ quantity: 4 })], { source: "b", ...day("2026-11-01T06:00Z") }),
    ).toEqual({ kind: "written", lines: 1 });
    expect(await shockAtShops()).toEqual([["test-downtown", 4, "2026-11-01T06:00:00.000Z"]]);
  });

  it.each(["later", "stale"])(
    "refuses a null stock flag in a %s delivery before it can remove stock",
    async (when) => {
      await write([shock({ quantity: 3 })], { source: "b", ...day("2026-11-01") });
      await write([firebolt()], { source: "a", ...day("2026-11-03") });
      if (when === "stale") {
        await write([shock({ quantity: 3 })], { source: "b", ...day("2026-11-05") });
      }
      const before = await summary();
      const date = when === "later" ? "2026-11-02" : "2026-11-04";
      await expect(
        write([firebolt({ inStock: null as never })], { source: "b", ...day(date) }),
      ).rejects.toThrow("a stock line's in-stock flag must be true or false");
      expect(await summary()).toEqual(before);
      const replay = when === "later" ? "2026-11-01" : "2026-11-05";
      expect(await write([shock({ quantity: 3 })], { source: "b", ...day(replay) })).toEqual({
        kind: "unchanged",
      });
    },
  );

  it("refuses a line another source's later stock holds, keeping the source's stock", async () => {
    await write([shock({ quantity: 3 })], { source: "b", ...day("2026-11-01") });
    await write([firebolt()], { source: "a", ...day("2026-11-03") });
    await expect(
      write([firebolt({ quantity: -1 })], { source: "b", ...day("2026-11-02") }),
    ).rejects.toThrow("a stock line's count must be 0 or more, not -1");
    expect(await summary()).toEqual([
      "test-downtown Firebolt nonfoil a",
      "test-downtown Shock nonfoil b",
    ]);
  });

  it.each(["2026-11-02", "2026-11-04"])(
    "names the malformed printing in stock arriving on %s and keeps the latest stock",
    async (date) => {
      const latest = day("2026-11-03");
      const prior = [shock({ quantity: 3 })];
      await write(prior, latest);
      const before = await stored();

      const message = await write(
        [firebolt(), shock({ scryfallId: "not-a-uuid", condition: "lightly_played" }), shock()],
        day(date),
      ).then(() => undefined, errorMessage);

      expect(await stored()).toEqual(before);
      expect(await database.rows(sql`SELECT FROM dropped_stock_line`)).toEqual([]);
      expect(await write(prior, latest)).toEqual({ kind: "unchanged" });
      expect(message).toBe(
        "a stock line's printing must be a UUID (test-downtown's stock line of printing " +
          "not-a-uuid: nonfoil, lightly_played, en)",
      );
    },
  );

  it("treats PostgreSQL's alternate UUID spellings as the same printing", async () => {
    const line = shock();
    const alternate = `{${line.scryfallId.replaceAll("-", "").toUpperCase()}}`;
    const latest = day("2026-11-03");
    await write([line], latest);

    expect(await write([{ ...line, scryfallId: alternate }], latest)).toEqual({
      kind: "unchanged",
    });
  });

  it("takes stock written before the migration as each source's latest", async () => {
    await write([shock({ quantity: 2 }), firebolt({ shopPrice: "0.50" })], day("2026-11-02"));
    await write([shock()], { shop: "test-midtown", source: "a-file", ...day("2026-11-01") });
    // As stock stood before decision 142: lines, with no arrival time kept beside them.
    await database.rows(sql`TRUNCATE stock_arrival`);
    const backfill = readFileSync(
      "drizzle/20261129154618_stock_arrival_backfill/migration.sql",
      "utf8",
    );
    await database.rows(sql.raw(backfill));
    expect(
      await write([firebolt({ shopPrice: "0.5" }), shock({ quantity: 2 })], day("2026-11-02")),
    ).toEqual({ kind: "unchanged" });
    expect(await write([shock()], day("2026-11-01"))).toEqual({
      kind: "stale",
      latestArrivedAt: new Date("2026-11-02"),
    });
    await expect(write([shock()], day("2026-11-02"))).rejects.toThrow("with other lines");
    expect(
      await write([shock()], { shop: "test-midtown", source: "a-file", ...day("2026-11-01") }),
    ).toEqual({ kind: "unchanged" });
    expect(await write([shock()], day("2026-11-03"))).toEqual({ kind: "written", lines: 1 });
  });

  it.runIf(hasRealPostgres)(
    "keeps the stock that arrived last when two from one source are written at once, in either order",
    { timeout: 30_000 },
    async () => {
      const midtown = { shop: "test-midtown" };
      expect(
        await overlapping(
          (db) => writeShopStock(db, stockAt("2026-11-02", [shock({ quantity: 2 })])),
          (db) => writeShopStock(db, stockAt("2026-11-01", [shock({ quantity: 1 }), firebolt()])),
        ),
      ).toEqual({
        result: { kind: "stale", latestArrivedAt: new Date("2026-11-02") },
        waited: true,
      });
      expect(
        await overlapping(
          (db) =>
            writeShopStock(
              db,
              stockAt("2026-11-01", [shock({ quantity: 1 }), firebolt()], midtown),
            ),
          (db) => writeShopStock(db, stockAt("2026-11-02", [shock({ quantity: 2 })], midtown)),
        ),
      ).toEqual({ result: { kind: "written", lines: 1 }, waited: true });
      expect(await summary()).toEqual([
        "test-downtown Shock nonfoil test",
        "test-midtown Shock nonfoil test",
      ]);
      expect(await shockAtShops()).toEqual([
        ["test-downtown", 2, "2026-11-02T00:00:00.000Z"],
        ["test-midtown", 2, "2026-11-02T00:00:00.000Z"],
      ]);
    },
  );

  // A shop's write locks its own shop's row and lines only: another shop's write of the
  // same printings, dropping a line and taking one over, goes ahead without waiting.
  it.runIf(hasRealPostgres)(
    "never makes one shop's write wait for another shop's",
    { timeout: 15_000 },
    async () => {
      const midtown = { shop: "test-midtown" };
      await writeShopStock(database.db, stockAt("2026-11-01", [shock(), firebolt()], midtown));
      await writeShopStock(
        database.db,
        stockAt("2026-11-01", [shock()], { ...midtown, source: "a-file" }),
      );
      const { result, waited } = await overlapping(
        (db) => writeShopStock(db, stockAt("2026-11-02", [shock(), firebolt()])),
        (db) => writeShopStock(db, stockAt("2026-11-02", [shock({ quantity: 3 })], midtown)),
      );
      expect({ result, waited }).toEqual({ result: { kind: "written", lines: 1 }, waited: false });
    },
  );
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
    const lastUpdated = async (name: string) =>
      (await cardStock(database.db, cardKey(name))).map((line) => [
        line.shop.slug,
        line.lastUpdated.toISOString(),
      ]);
    expect(await lastUpdated("Firebolt")).toEqual([
      ["test-downtown", "2026-11-03T08:00:00.000Z"],
      ["test-midtown", "2026-11-01T09:30:00.000Z"],
    ]);
    expect(await lastUpdated("Shock")).toEqual([["test-downtown", "2026-11-03T08:00:00.000Z"]]);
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
    expect(await refusal([shock(), shock({ quantity: 3 })])).toBe(
      "a stock line lists the same copies as an earlier line (test-downtown's stock line " +
        `of printing ${printingId("Shock")}: nonfoil, near_mint, en)`,
    );
  });

  it("take each of the five conditions", async () => {
    const conditions = [
      "near_mint",
      "lightly_played",
      "moderately_played",
      "heavily_played",
      "damaged",
    ] as const;
    expect(await write(conditions.map((condition) => shock({ condition })))).toEqual({
      kind: "written",
      lines: 5,
    });
  });

  it.each([
    ["a finish that isn't nonfoil, foil or etched", shock({ finish: "gilded" as "foil" })],
    ["a negative count", shock({ quantity: -1 })],
    // JSON would turn these into no count at all (Greptile on #188).
    ["a count that isn't a number", shock({ quantity: Number.NaN })],
    ["an endless count", shock({ quantity: Number.POSITIVE_INFINITY })],
    ["a count that isn't whole", shock({ quantity: 1.5 })],
    ["a shop price of zero", shock({ shopPrice: "0.00" })],
    ["a negative shop price", shock({ shopPrice: "-1.00" })],
    ["a shop price that isn't a number", shock({ shopPrice: "NaN" })],
    ["an endless shop price", shock({ shopPrice: "Infinity" })],
    ["a shop price passed as the number NaN", shock({ shopPrice: Number.NaN as never })],
    ["a condition outside the five", shock({ condition: "mint" as "damaged" })],
    ["a language that isn't a Scryfall code", shock({ lang: "xx" })],
    [
      "a printing that isn't in Scryfall's file",
      shock({ scryfallId: "00000000-0000-4000-8000-000000000000" }),
    ],
  ])(
    "refuse %s, in a source's latest stock or a stale one, and the shop's earlier stock stays",
    async (_, line) => {
      await write([firebolt()]);
      const stale = { arrivedAt: new Date(arrived.getTime() - 60_000) };
      for (const changes of [{}, stale]) {
        await expect(write([shock({ finish: "foil" }), line], changes)).rejects.toThrow();
      }
      expect(await summary()).toEqual(["test-downtown Firebolt nonfoil test"]);
      expect(await database.rows(sql`SELECT FROM dropped_stock_line`)).toEqual([]);
    },
  );

  async function refusal(
    lines: ShopStockLine[],
    changes: Partial<ShopStock> = {},
  ): Promise<string> {
    try {
      await write(lines, changes);
    } catch (error) {
      return errorMessage(error);
    }
    throw new Error("the write was not refused");
  }

  const playedShock = `test-downtown's stock line of printing ${printingId("Shock")}: nonfoil, lightly_played, en`;

  it.each([
    "NaN",
    "0.00",
    "-1.00",
    "Infinity",
    "abc",
    "123456789",
    "0.004",
    "99999999.995",
    "1.00\u{1F600}",
  ])("name the stock line and the value of a shop price of %s they refuse", async (shopPrice) => {
    const lines = [shock({ finish: "foil" }), shock({ condition: "lightly_played", shopPrice })];
    expect(await refusal(lines)).toBe(
      "a stock line's shop price must be a number from 0.01 to 99999999.99 once rounded " +
        `to the cent, not ${shopPrice} (${playedShock})`,
    );
  });

  it.each([
    ["a NUL inside", "12\u00003", String.raw`"12\u00003"`],
    ["a NUL at its end", "1.00\u0000", String.raw`"1.00\u0000"`],
    ["an unpaired high surrogate", "\ud800", String.raw`"\ud800"`],
    ["an unpaired low surrogate", "1.00\udc00", String.raw`"1.00\udc00"`],
  ])(
    "name the stock line and the value, quoted, of a shop price with %s",
    async (_, shopPrice, shown) => {
      const lines = [shock({ finish: "foil" }), shock({ condition: "lightly_played", shopPrice })];
      expect(await refusal(lines)).toBe(
        "a stock line's shop price must be a number from 0.01 to 99999999.99 once rounded " +
          `to the cent, not ${shown} (${playedShock})`,
      );
    },
  );

  it.each([
    ["a later shop price with a NUL", { shopPrice: "1.00\u0000" }],
    ["a later shop price that isn't text", { shopPrice: Number.NaN as never }],
    ["a later count that isn't whole", { quantity: 1.5 }],
    ["a later printing with a NUL", { scryfallId: "\u0000" }],
  ])(
    "name the first refused stock line in the stock's order, a shop price refused before %s",
    async (_, later) => {
      const lines = [
        shock({ finish: "foil" }),
        shock({ condition: "lightly_played", shopPrice: "abc" }),
        shock({ condition: "damaged", ...later }),
      ];
      expect(await refusal(lines)).toBe(
        "a stock line's shop price must be a number from 0.01 to 99999999.99 once rounded " +
          `to the cent, not abc (${playedShock})`,
      );
    },
  );

  it.each([
    ["it refuses", "1".repeat(5000), `${"1".repeat(40)}… (5000 characters)`],
    ["has a NUL in", `${"1".repeat(5000)}\u0000`, `"${"1".repeat(40)}…" (5001 characters)`],
    [
      "has a surrogate pair across its cut in",
      `${"1".repeat(39)}\u{1F600}${"1".repeat(5000)}\u0000`,
      `"${"1".repeat(39)}\u{1F600}…" (5041 characters)`,
    ],
  ])("show the first 40 characters of a very long shop price %s", async (_, shopPrice, shown) => {
    const lines = [shock({ condition: "lightly_played", shopPrice })];
    expect(await refusal(lines)).toBe(
      "a stock line's shop price must be a number from 0.01 to 99999999.99 once rounded " +
        `to the cent, not ${shown} (${playedShock})`,
    );
  });

  it("take a shop price from 0.01 to 99999999.99 once rounded to the cent", async () => {
    await write([
      shock({ shopPrice: "0.005" }),
      shock({ condition: "lightly_played", shopPrice: "0.01" }),
      shock({ condition: "damaged", shopPrice: "99999999.99" }),
    ]);
    expect((await stored()).map((line) => [line.condition, line.shop_price])).toEqual([
      ["damaged", "99999999.99"],
      ["lightly_played", "0.01"],
      ["near_mint", "0.01"],
    ]);
  });

  it("name the stock line and the value of a shop price that isn't text or a count that isn't whole", async () => {
    const lightlyPlayed = (changes: LineChanges) =>
      shock({ condition: "lightly_played", ...changes });
    expect(await refusal([lightlyPlayed({ shopPrice: Number.NaN as never })])).toBe(
      `a stock line's shop price must be text, not NaN (${playedShock})`,
    );
    expect(await refusal([lightlyPlayed({ quantity: 1.5 })])).toBe(
      `a stock line's count must be a whole number, not 1.5 (${playedShock})`,
    );
  });

  it.each([
    [
      "finish",
      shock({ finish: "gilded" as "foil" }),
      "a stock line's finish must be nonfoil, foil or etched, not gilded",
    ],
    [
      "condition",
      shock({ condition: "mint" as "damaged" }),
      "a stock line's condition must be near_mint, lightly_played, moderately_played, " +
        "heavily_played or damaged, not mint",
    ],
    ["language", shock({ lang: "xx" }), "a stock line's language must be a Scryfall code, not xx"],
    [
      "missing language",
      shock({ lang: undefined as never }),
      "a stock line's language must be a Scryfall code, not undefined",
    ],
    ["count", shock({ quantity: -1 }), "a stock line's count must be 0 or more, not -1"],
    [
      "printing",
      shock({ scryfallId: "00000000-0000-4000-8000-000000000000" }),
      "a stock line's printing isn't stored",
    ],
  ])(
    "name the stock line and its %s, which a check of the stock table refuses",
    async (_, line, problem) => {
      expect(await refusal([shock({ finish: "foil" }), line])).toBe(
        `${problem} (test-downtown's stock line of printing ${line.scryfallId}: ` +
          `${line.finish}, ${line.condition}, ${line.lang})`,
      );
    },
  );

  it("refuse a shop that isn't stored", async () => {
    await expect(write([shock()], { shop: "no-such-shop" })).rejects.toThrow(/no-such-shop/);
  });

  const unstorable = [
    ["U+0000", "\u0000", String.raw`\u0000`],
    ["an unpaired high surrogate", "\ud800", String.raw`\ud800`],
    ["an unpaired low surrogate", "\udc00", String.raw`\udc00`],
  ] as const;

  const lineTexts = [
    ["printing", "scryfallId"],
    ["finish", "finish"],
    ["condition", "condition"],
    ["language", "lang"],
  ] as const;

  it.each(
    lineTexts.flatMap(([name, field]) =>
      unstorable.map(
        ([kind, character, escaped]) => [name, kind, field, character, escaped] as const,
      ),
    ),
  )(
    "name the stock line and the value, quoted, of a %s with %s, and the shop's earlier stock stays",
    async (name, _, field, character, escaped) => {
      await write([firebolt()]);
      const played = shock({ condition: "lightly_played" });
      const quoted = `"${played[field]}${escaped}"`;
      const shown = { ...played, [field]: quoted };
      const lines = [
        shock({ finish: "foil" }),
        { ...played, [field]: `${played[field]}${character}` },
      ];
      expect(await refusal(lines)).toBe(
        `a stock line's ${name} must be text without U+0000 or an unpaired surrogate, not ` +
          `${quoted} (test-downtown's stock line of printing ${shown.scryfallId}: ` +
          `${shown.finish}, ${shown.condition}, ${shown.lang})`,
      );
      expect(await summary()).toEqual(["test-downtown Firebolt nonfoil test"]);
    },
  );

  const stockTexts = [
    ["a shop's slug", "shop", "test-downtown"],
    ["a stock source", "source", "test"],
  ] as const;

  it.each(
    stockTexts.flatMap(([name, field, text]) =>
      unstorable.map(
        ([kind, character, escaped]) =>
          [name, kind, field, `${text}${character}`, `"${text}${escaped}"`] as const,
      ),
    ),
  )(
    "refuse %s with %s, quoted, writing and deleting nothing, with lines or with none",
    async (name, _, field, text, quoted) => {
      await write([firebolt()]);
      // Half of a surrogate pair sent as text arrives as U+FFFD: a source with one would
      // replace this source's stock.
      await write([shock()], { source: "test\u{FFFD}" });
      for (const lines of [[], [shock({ finish: "foil" })]]) {
        expect(await refusal(lines, { [field]: text })).toBe(
          `${name} must be text without U+0000 or an unpaired surrogate, not ${quoted}`,
        );
      }
      expect(await summary()).toEqual([
        "test-downtown Firebolt nonfoil test",
        "test-downtown Shock nonfoil test\u{FFFD}",
      ]);
    },
  );

  it("write a source with a surrogate pair intact, and look up a shop's slug with one", async () => {
    expect(await write([shock()], { source: "test\u{1F600}" })).toEqual({
      kind: "written",
      lines: 1,
    });
    expect((await stored()).map((line) => line.source)).toEqual(["test\u{1F600}"]);
    expect(await refusal([shock()], { shop: "test-downtown\u{1F600}" })).toBe(
      "no shop with the slug test-downtown\u{1F600}",
    );
  });
});

describe("a card's stock, for its page", () => {
  it("gives each of its lines with every field and its shop", async () => {
    await write([
      shock({ condition: "lightly_played", quantity: 3, shopPrice: "0.80" }),
      shock({ finish: "foil", inStock: true, shopPrice: null }),
      firebolt(),
    ]);
    expect(await cardStock(database.db, cardKey("Shock"))).toEqual([
      {
        scryfallId: printingId("Shock"),
        finish: "nonfoil",
        condition: "lightly_played",
        lang: "en",
        quantity: 3,
        shopPrice: "0.80",
        lastUpdated: arrived,
        shop: { slug: "test-downtown", name: "Test Downtown Games" },
      },
      {
        scryfallId: printingId("Shock"),
        finish: "foil",
        condition: "near_mint",
        lang: "en",
        quantity: null,
        shopPrice: null,
        lastUpdated: arrived,
        shop: { slug: "test-downtown", name: "Test Downtown Games" },
      },
    ]);
  });
});

describe("a card's stock, nearest first", () => {
  it("comes by shop, nearest first with each shop's distance in an area, else by slug", async () => {
    for (const shop of ["test-oklahoma-city", "test-midtown", "test-downtown"]) {
      await write([shock(), firebolt()], { shop });
    }
    const shops = async (area?: Area) =>
      (await cardStock(database.db, cardKey("Shock"), { area })).map((line) => line.shop);
    expect(await shops()).toEqual([
      { slug: "test-downtown", name: "Test Downtown Games" },
      { slug: "test-midtown", name: "Test Midtown Cards" },
      { slug: "test-oklahoma-city", name: "Test OKC Collectibles" },
    ]);
    const near = await shops({ ...tulsaArea, miles: 300 });
    expect(near.map((shop) => shop.slug)).toEqual([
      "test-downtown",
      "test-midtown",
      "test-oklahoma-city",
    ]);
    expect(near.map((shop) => shop.distanceMiles)).toEqual([
      expect.closeTo(0.7, 1),
      expect.closeTo(5.5, 1),
      expect.closeTo(98, -1),
    ]);
  });

  it("finds a reversible card whose sides are different cards by its printing's ID (decision 47)", async () => {
    await loadPrintings(database, [twoCardReversibleLine()]);
    await write([shock({ scryfallId: TWO_CARD_REVERSIBLE_ID }), shock()]);
    const lines = await cardStock(database.db, TWO_CARD_REVERSIBLE_ID);
    expect(lines.map((line) => line.scryfallId)).toEqual([TWO_CARD_REVERSIBLE_ID]);
  });
});

describe("a set of cards' stock, for checking a deck", () => {
  const keys = [cardKey("Shock"), cardKey("Lightning Bolt", "m11")];

  it("gives each line's shop, card, printing and copies, its shop price in cents", async () => {
    await write([
      shock({ condition: "lightly_played", quantity: 3, shopPrice: "0.80" }),
      shock({ finish: "foil", inStock: true, shopPrice: null }),
      firebolt(),
    ]);
    await write([shock({ shopPrice: "99999999.99" })], { shop: "test-midtown" });
    const shockLine = {
      cardKey: cardKey("Shock"),
      scryfallId: printingId("Shock"),
      setCode: "m21",
      collectorNumber: "159",
      lang: "en",
    };
    expect(await cardsStock(database.db, keys)).toEqual({
      copies: [
        {
          ...shockLine,
          shop: "test-downtown",
          finish: "nonfoil",
          condition: "lightly_played",
          quantity: 3,
          shopPriceCents: 80,
        },
        {
          ...shockLine,
          shop: "test-downtown",
          finish: "foil",
          condition: "near_mint",
          quantity: null,
          shopPriceCents: null,
        },
        {
          ...shockLine,
          shop: "test-midtown",
          finish: "nonfoil",
          condition: "near_mint",
          quantity: 1,
          shopPriceCents: 9_999_999_999,
        },
      ],
      firstShopLeftOut: null,
    });
  });

  it("past its most lines, leaves out the shop it stopped in and those after, whole", async () => {
    const bolt = shock({ scryfallId: printingId("Lightning Bolt", "m11") });
    for (const shop of ["test-downtown", "test-midtown", "test-oklahoma-city"]) {
      await write([shock(), bolt], { shop });
    }
    const shopsRead = async (most: number) => {
      const { copies, firstShopLeftOut } = await cardsStock(database.db, keys, { most });
      return {
        shops: [...new Set(copies.map((line) => line.shop))],
        lines: copies.length,
        firstShopLeftOut,
      };
    };
    expect(await shopsRead(6)).toEqual({
      shops: ["test-downtown", "test-midtown", "test-oklahoma-city"],
      lines: 6,
      firstShopLeftOut: null,
    });
    expect(await shopsRead(5)).toEqual({
      shops: ["test-downtown", "test-midtown"],
      lines: 4,
      firstShopLeftOut: "test-oklahoma-city",
    });
    expect(await shopsRead(4)).toEqual({
      shops: ["test-downtown", "test-midtown"],
      lines: 4,
      firstShopLeftOut: "test-oklahoma-city",
    });
    expect(await shopsRead(1)).toEqual({ shops: [], lines: 0, firstShopLeftOut: "test-downtown" });
  });

  it("reads the shops nearest first with a search area, farthest left out first", async () => {
    for (const shop of ["test-oklahoma-city", "test-midtown", "test-downtown"]) {
      await write([shock()], { shop });
    }
    const area = { ...tulsaArea, miles: 300 };
    const { copies } = await cardsStock(database.db, keys, { area, most: 2 });
    expect(copies.map((line) => line.shop)).toEqual(["test-downtown", "test-midtown"]);
  });

  it("reads nothing for no cards", async () => {
    await write([shock()]);
    expect(await cardsStock(database.db, [])).toEqual({ copies: [], firstShopLeftOut: null });
  });

  it("finds a reversible card whose sides are different cards by its printing's ID (decision 47)", async () => {
    await loadPrintings(database, [twoCardReversibleLine()]);
    await write([shock({ scryfallId: TWO_CARD_REVERSIBLE_ID }), firebolt()]);
    const { copies } = await cardsStock(database.db, [TWO_CARD_REVERSIBLE_ID]);
    expect(copies.map((line) => [line.cardKey, line.scryfallId])).toEqual([
      [TWO_CARD_REVERSIBLE_ID, TWO_CARD_REVERSIBLE_ID],
    ]);
  });
});

// The stock lines each read counts, as "shop name set finish", for the cards these
// tests stock.
const STOCKED: [string, string?][] = [["Shock"], ["Lightning Bolt", "m11"], ["Invoke Prejudice"]];
const setOf = new Map(
  searchLines.map((line) => {
    const { id, set } = JSON.parse(line) as { id: string; set: string };
    return [id, set];
  }),
);
const reads: [string, (area?: Area) => Promise<string[]>][] = [
  [
    "search's summary, joined to shown printings",
    async (area) =>
      (
        await database.rows<{ line: string }>(
          sql`SELECT concat_ws(' ', shop.slug, card_printing.name, card_printing.set_code,
              summary.finish) AS line
            FROM ${stockSummaryOfShown({ area })} AS summary
            JOIN shop ON shop.id = summary.shop_id
            JOIN card_printing ON card_printing.scryfall_id = summary.scryfall_id
            WHERE ${isShown}`,
        )
      )
        .map(({ line }) => line)
        .sort(),
  ],
  [
    "a set of cards' stock",
    async (area) => {
      const names = new Map(STOCKED.map(([name, set]) => [cardKey(name, set), name]));
      const { copies } = await cardsStock(database.db, [...names.keys()], { area });
      return copies
        .map((line) => `${line.shop} ${names.get(line.cardKey)} ${line.setCode} ${line.finish}`)
        .sort();
    },
  ],
  [
    "a card's stock",
    async (area) => {
      const lines = [];
      for (const [name, set] of STOCKED) {
        for (const line of await cardStock(database.db, cardKey(name, set), { area })) {
          lines.push(`${line.shop.slug} ${name} ${setOf.get(line.scryfallId)} ${line.finish}`);
        }
      }
      return lines.sort();
    },
  ],
];

describe.each(reads)("the stock lines that count, in %s", (_, read) => {
  it("are in stock, at a listed shop, on a shown printing (decisions 49, 60 and 33)", async () => {
    const bolt = (set: string, changes: LineChanges = {}) =>
      shock({ scryfallId: printingId("Lightning Bolt", set), ...changes });
    await write([
      shock(),
      shock({ finish: "foil", quantity: 0 }),
      shock({ condition: "damaged", inStock: false }),
      bolt("m11"),
      // Missing.
      bolt("lea"),
      // A content warning.
      shock({ scryfallId: printingId("Invoke Prejudice") }),
    ]);
    await write([shock(), bolt("m11")], { shop: "test-unlisted" });
    await write([shock({ inStock: true })], { shop: "test-oklahoma-city" });
    await markMissing(database, [printingId("Lightning Bolt", "lea")]);
    expect(await read()).toEqual([
      "test-downtown Lightning Bolt m11 nonfoil",
      "test-downtown Shock m21 nonfoil",
      "test-oklahoma-city Shock m21 nonfoil",
    ]);
  });

  it("with a search area, are only those at shops inside it (decision 73)", async () => {
    for (const shop of ["test-downtown", "test-midtown", "test-oklahoma-city", "test-unlisted"]) {
      await write([shock()], { shop });
    }
    expect(await read(tulsaArea)).toEqual([
      "test-downtown Shock m21 nonfoil",
      "test-midtown Shock m21 nonfoil",
    ]);
  });
});

interface PlanNode {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  Plans?: PlanNode[];
}

// How a plan reads the stock table: each of its scans of it, as its kind and the index it
// uses.
function stockScans(node: PlanNode): string[] {
  const own =
    node["Relation Name"] === "stock_line"
      ? [[node["Node Type"], node["Index Name"]].filter(Boolean).join(" using ")]
      : [];
  return [...own, ...(node.Plans ?? []).flatMap(stockScans)];
}

// How Postgres plans to read the stock table for `read`: each statement it sends runs
// under EXPLAIN first.
async function stockReadPlan(read: (db: Db) => Promise<unknown>): Promise<string[]> {
  const scans: string[] = [];
  const explaining = new Proxy(database.db, {
    get(target, key, receiver) {
      if (key !== "execute") return Reflect.get(target, key, receiver);
      return async (query: SQL) => {
        const explain = sql`EXPLAIN (FORMAT JSON) ${query}`;
        const [result] = await rows<{ "QUERY PLAN": [{ Plan: PlanNode }] }>(target, explain);
        const [{ Plan }] = result!["QUERY PLAN"];
        scans.push(...stockScans(Plan));
        return target.execute(query);
      };
    },
  });
  await read(explaining);
  return scans;
}

// A search area only drops the lines at shops outside it: Postgres reads the stock the
// same way with one as without. It judges an area to hold one shop however many it holds,
// so a read that joins the area's shops to the stock in one go starts from them and looks
// at every line they hold to find one card's few (LOC-60).
describe("a search area's shops full of other cards' stock", () => {
  // A card with many printings, as Plains has 833 (Nov 25, 2026), three of them stocked.
  const printings = Array.from({ length: 600 }, (_, place) => {
    const id = `00000000-0000-4000-8000-${String(place).padStart(12, "0")}`;
    return { ...JSON.parse(searchLine("Shock")), id, collector_number: `${1000 + place}` };
  });
  // 16 shops in the area, as the development database has, each with lines of other cards.
  const shops = Array.from({ length: 16 }, (_, place) => testShop(`test-area-${place}`));
  const otherLines = searchLines
    .map((line) => (JSON.parse(line) as { id: string }).id)
    .filter((id) => id !== printingId("Shock"))
    .flatMap((scryfallId) =>
      finishes.flatMap((finish) =>
        conditions.flatMap((condition) =>
          scryfallLanguages
            .slice(0, 2)
            .map((lang) => shock({ scryfallId, finish, condition, lang })),
        ),
      ),
    );
  const cardLines = printings.slice(0, 3).map(({ id }) => shock({ scryfallId: id }));

  it(
    "reads the stock for a card the same way with the area as without",
    { timeout: 30_000 },
    async () => {
      await loadShops(database.db, [...testShops, ...shops]);
      await loadPrintings(
        database,
        printings.map((printing) => JSON.stringify(printing)),
      );
      for (const { slug } of shops) await write([...otherLines, ...cardLines], { shop: slug });
      await database.rows(sql`ANALYZE stock_line, card_printing`);
      const key = cardKey("Shock");
      const reads: [string, (area?: Area) => (db: Db) => Promise<unknown>][] = [
        ["cardsStock", (area) => (db) => cardsStock(db, [key], { area })],
        ["cardStock", (area) => (db) => cardStock(db, key, { area })],
      ];
      for (const [name, read] of reads) {
        const near = await stockReadPlan(read(tulsaArea));
        const anywhere = await stockReadPlan(read());
        expect({ name, near }).toEqual({ name, near: anywhere });
      }
    },
  );
});
