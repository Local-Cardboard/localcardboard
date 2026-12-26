import { type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import fc from "fast-check";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { recordShopClick } from "@/db/clicks";
import { rows, type Db } from "@/db/query";
import { type Condition, conditions, finishes } from "@/db/schema";
import { loadShops } from "@/db/shops";
import { cardStock, type ShopStock, type ShopStockLine, writeShopStock } from "@/db/stock";
import { errorMessage } from "@/lib/error-message";
import { scryfallLanguages } from "@/lib/scryfall/languages";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "../db";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { loadPrintings, markMissing, testShops } from "../search-fixtures";
import { runs } from "./runs";
import { rolledBack, rowsRead, stepsOf, storedStock } from "./shops-stock-helpers";

const SHOP = "test-downtown";
// Lightning Bolt's key: every made-up printing here is one of its printings.
const CARD = "4457ed35-7c10-48c8-9776-456485fdf070";
const [SHOWN, MISSING, WARNED, MISSING_AND_WARNED] = [1, 2, 3, 4].map(syntheticId) as [
  string,
  string,
  string,
  string,
];
const MANY = Array.from({ length: 60 }, (_, n) => 100 + n);

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, [
    ...[1, 2, ...MANY].map((n) => syntheticPrinting(n)),
    ...[3, 4].map((n) => syntheticPrinting(n, { content_warning: true })),
  ]);
  await markMissing(database, [MISSING, MISSING_AND_WARNED]);
});

afterAll(async () => {
  await resetShops(database);
  await database.close();
});

// One source's stock as it arrived. Each line is known by its condition alone.
interface Delivery {
  source: string;
  at: number;
  lines: { condition: Condition; quantity: number; price: string | null }[];
}

const START = Date.parse("2026-11-01T06:00:00Z");
const printingOf = (condition: Condition) =>
  condition === "near_mint" ? SHOWN : condition === "damaged" ? MISSING : WARNED;

const stockOf = ({ source, at, lines }: Delivery): ShopStock => ({
  shop: SHOP,
  source,
  arrivedAt: new Date(START + at),
  lines: lines.map(({ condition, quantity, price }) => ({
    scryfallId: printingOf(condition),
    finish: "nonfoil",
    condition,
    lang: "en",
    quantity,
    shopPrice: price,
  })),
});

const inByteOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

// What the shop's stock must be after these deliveries, whatever order they were written in.
// The last delivery to list a line owns it, and of two that arrived together the one whose
// source comes first in byte order. The line is gone once its owner has a later delivery.
function stockAfter(deliveries: readonly Delivery[]) {
  const latest = new Map<string, number>();
  for (const { source, at } of deliveries)
    latest.set(source, Math.max(at, latest.get(source) ?? -Infinity));
  const held: string[] = [];
  const dropped: string[] = [];
  for (const condition of conditions) {
    const [owner] = deliveries
      .filter(({ lines }) => lines.some((line) => line.condition === condition))
      .sort((a, b) => b.at - a.at || inByteOrder(a.source, b.source));
    if (!owner) continue;
    const { source, at, lines } = owner;
    const { quantity, price } = lines.find((line) => line.condition === condition)!;
    if (latest.get(source) === at) held.push([condition, quantity, price, source, at].join("|"));
    else dropped.push([condition, source, at].join("|"));
  }
  const arrivals = [...latest].map(([source, at]) => `${source}|${at}`);
  return { held: held.sort(), dropped: dropped.sort(), arrivals: arrivals.sort() };
}

async function stored(db: Db): Promise<ReturnType<typeof stockAfter>> {
  const at = (time: string) =>
    sql`(extract(epoch FROM ${sql.raw(time)}) * 1000 - ${START}::bigint)::bigint`;
  const list = (parts: SQL, table: string) =>
    sql`(SELECT coalesce(json_agg(concat_ws('|', ${parts})), '[]') FROM ${sql.raw(table)}
      JOIN shop ON shop.id = shop_id AND shop.slug = ${SHOP})`;
  const lineAt = at("stock_line.updated_at");
  const heldLines = list(
    sql`condition, quantity, coalesce(shop_price::text, ''), source, ${lineAt}`,
    "stock_line",
  );
  const listedAt = at("listed_at");
  const droppedLines = list(sql`condition, source, ${listedAt}`, "dropped_stock_line");
  const arrivedAt = at("arrived_at");
  const arrivalList = list(sql`source, ${arrivedAt}`, "stock_arrival");
  const [found] = await rows<ReturnType<typeof stockAfter>>(
    db,
    sql`SELECT ${heldLines} AS held, ${droppedLines} AS dropped, ${arrivalList} AS arrivals`,
  );
  const { held, dropped, arrivals } = found!;
  return { held: held.sort(), dropped: dropped.sort(), arrivals: arrivals.sort() };
}

const LINES = ["near_mint", "damaged", "lightly_played"] as const;
const lines = fc.uniqueArray(
  fc.record({
    condition: fc.constantFrom<Condition>(...LINES),
    quantity: fc.integer({ min: 0, max: 3 }),
    price: fc.constantFrom("0.25", "1.00", null),
  }),
  { maxLength: 3, selector: ({ condition }) => condition },
);
// In byte order "Till" comes before "alpha" and "till", and "\u{1F0CF}" after "\uffee".
const source = fc.constantFrom("till", "Till", "alpha", "\uffee", "\u{1F0CF}");
const TIMES = [0, 1, 60_000, 86_400_000];
const deliveries = (fewest: number) =>
  fc.uniqueArray(source, { minLength: 1, maxLength: 3 }).chain((sources) =>
    fc.uniqueArray(
      fc.record({
        source: fc.constantFrom(...sources),
        at: fc.constantFrom(...TIMES),
        lines,
      }),
      {
        minLength: Math.min(fewest, 2),
        maxLength: 6,
        selector: ({ source, at }) => `${source}|${at}`,
      },
    ),
  );

describe("one shop's deliveries", () => {
  // (#804) uniqueArray gives them in any order, so the order of writing isn't that of arrival.
  it("leave the same stock in every order of writing, each line as its last owner listed it", async () => {
    await fc.assert(
      fc.asyncProperty(deliveries(2), async (written) => {
        await rolledBack(database.db, async (tx) => {
          for (const [n, delivery] of written.entries()) {
            const earlier = written.slice(0, n);
            const newest = Math.max(
              ...earlier.filter(({ source }) => source === delivery.source).map(({ at }) => at),
            );
            const write = await writeShopStock(tx, stockOf(delivery));
            const after = stockAfter(written.slice(0, n + 1));
            if (delivery.at < newest) {
              expect(write).toEqual({ kind: "stale", latestArrivedAt: new Date(START + newest) });
            } else {
              const won = after.held.filter((line) =>
                line.endsWith(`|${delivery.source}|${delivery.at}`),
              );
              expect(write).toMatchObject({ kind: "written", lines: won.length });
            }
            expect(await stored(tx)).toEqual(after);
          }
        });
      }),
      runs(35),
    );
  });

  // (#804)
  it("change nothing when one is written again, and are refused with other lines at the latest time", async () => {
    await fc.assert(
      fc.asyncProperty(
        deliveries(1),
        fc.nat(),
        fc.boolean(),
        lines,
        async (written, pick, backwards, others) => {
          await rolledBack(database.db, async (tx) => {
            for (const delivery of written) await writeShopStock(tx, stockOf(delivery));
            const before = await storedStock(tx);
            const again = written[pick % written.length]!;
            const newest = Math.max(
              ...written.filter(({ source }) => source === again.source).map(({ at }) => at),
            );
            const sameLines = backwards ? [...again.lines].reverse() : again.lines;
            expect(await writeShopStock(tx, stockOf({ ...again, lines: sameLines }))).toEqual(
              again.at === newest
                ? { kind: "unchanged" }
                : { kind: "stale", latestArrivedAt: new Date(START + newest) },
            );
            expect(await storedStock(tx)).toBe(before);

            const latest = written.find(
              ({ source, at }) => source === again.source && at === newest,
            )!;
            const text = (of: Delivery["lines"]) => of.map((line) => JSON.stringify(line)).sort();
            const same = String(text(others)) === String(text(latest.lines));
            const write = await tx
              .transaction((inner) => writeShopStock(inner, stockOf({ ...latest, lines: others })))
              .then(({ kind }) => kind, errorMessage);
            expect(write).toMatch(same ? /^unchanged$/ : /was written before with other lines$/);
            expect(await storedStock(tx)).toBe(before);
          });
        },
      ),
      runs(20),
    );
  });

  // (#1126, #1156) Search leaves out a missing printing and one with a content warning.
  it("say how many of the lines they wrote are on printings no player sees", async () => {
    const printed = fc.constantFrom(
      ...[SHOWN, syntheticId(100), MISSING, WARNED, MISSING_AND_WARNED],
    );
    const copies = fc.uniqueArray(
      fc.record({
        scryfallId: printed,
        finish: fc.constantFrom("nonfoil" as const, "foil" as const),
        quantity: fc.integer({ min: 0, max: 2 }),
      }),
      { maxLength: 8, selector: ({ scryfallId, finish }) => `${scryfallId} ${finish}` },
    );
    await fc.assert(
      fc.asyncProperty(copies, copies, fc.boolean(), async (first, second, newer) => {
        await rolledBack(database.db, async (tx) => {
          const write = (source: string, at: number, list: typeof first) =>
            writeShopStock(tx, {
              shop: SHOP,
              source,
              arrivedAt: new Date(START + at),
              lines: list.map((line) => ({
                ...line,
                condition: "near_mint",
                lang: "en",
                shopPrice: "1.00",
              })),
            });
          await write("a", 1, first);
          // An older source writes only the lines the first one doesn't hold.
          const at = newer ? 2 : 0;
          const wrote = second.filter(
            (line) =>
              newer ||
              !first.some((l) => l.scryfallId === line.scryfallId && l.finish === line.finish),
          );
          const seen = [SHOWN, syntheticId(100)];
          const hidden = wrote.filter(({ scryfallId }) => !seen.includes(scryfallId));
          const answer = await write("b", at, second);
          expect(answer).toEqual({
            kind: "written",
            lines: wrote.length,
            notShown: hidden.length,
          });
          const found = await cardStock(tx, CARD);
          const inStock = wrote.filter(({ quantity }) => quantity > 0).length;
          const hiddenInStock = hidden.filter(({ quantity }) => quantity > 0).length;
          expect(
            found.filter(({ lastUpdated }) => lastUpdated.getTime() === START + at),
          ).toHaveLength(inStock - hiddenInStock);
        });
      }),
      runs(25),
    );
  });
});

// A database that runs `after` once each statement of its transactions has answered.
function pausing(db: Db, after: (statement: number) => Promise<void>): Db {
  const wrap = (real: Db, inside: boolean): Db =>
    new Proxy(real, {
      get(on, key, receiver) {
        if (key === "transaction")
          return (work: (tx: Db) => Promise<unknown>) =>
            on.transaction((tx) => work(wrap(tx, true)));
        if (key === "execute" && inside)
          return async (query: SQL) => {
            const answer: unknown = await on.execute(query);
            await after(++count);
            return answer;
          };
        return Reflect.get(on, key, receiver) as unknown;
      },
    });
  let count = 0;
  return wrap(db, false);
}

describe.runIf(hasRealPostgres)("a shop's stock while a delivery is still being saved", () => {
  const CONNECTIONS = 4;
  let clients: postgres.Sql[];
  let sessions: { db: Db; pid: number }[];

  beforeAll(async () => {
    clients = Array.from({ length: CONNECTIONS }, () =>
      postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} }),
    );
    sessions = await Promise.all(
      clients.map(async (client) => {
        const db: Db = drizzle({ client });
        const [backend] = await rows<{ pid: number }>(db, sql`SELECT pg_backend_pid() AS pid`);
        return { db, pid: backend!.pid };
      }),
    );
  });

  const emptied = () =>
    database.rows(sql`WITH a AS (DELETE FROM stock_line), b AS (DELETE FROM dropped_stock_line),
      c AS (DELETE FROM shop_click) DELETE FROM stock_arrival`);

  afterEach(emptied);
  afterAll(() => Promise.all(clients.map((client) => client.end())));

  // (#188) A later write can't see the lines an open one is adding. So it waits for the
  // shop's row.
  it("ends as if the deliveries had been written one after another", async () => {
    await fc.assert(
      fc.asyncProperty(
        deliveries(2).filter((list) => list.length >= 2),
        fc.integer({ min: 1, max: 4 }),
        async (list, pauseAfter) => {
          const written = list.slice(0, CONNECTIONS);
          await emptied();
          let others: Promise<unknown>[] = [];
          const [first, ...rest] = written.map((delivery, n) => ({ delivery, ...sessions[n]! }));
          const running = new Set(rest.map(({ pid }) => pid));
          // The others start in the middle of the first write. It goes on once each of them
          // has finished or waits for a lock.
          const paused = pausing(first!.db, async (statement) => {
            if (statement !== pauseAfter) return;
            others = rest.map(({ db, pid, delivery }) =>
              writeShopStock(db, stockOf(delivery)).finally(() => running.delete(pid)),
            );
            for (;;) {
              const waiting = await database.rows<{ pid: number }>(
                sql`SELECT DISTINCT pid FROM pg_locks WHERE NOT granted`,
              );
              if ([...running].every((pid) => waiting.some((lock) => lock.pid === pid))) return;
            }
          });
          await writeShopStock(paused, stockOf(first!.delivery));
          const results = await Promise.allSettled(others);
          expect(results.filter(({ status }) => status === "rejected")).toEqual([]);
          expect(await stored(database.db)).toEqual(stockAfter(written));
        },
      ),
      runs(20),
    );
  });

  // (#1133) The click's row points at the shop's, so it needs the shop's row to be there.
  it("takes a click on the shop at every step of the save, without waiting for it", async () => {
    await fc.assert(
      fc.asyncProperty(deliveries(1), async (list) => {
        await emptied();
        const [importer, player] = sessions as [(typeof sessions)[0], (typeof sessions)[0]];
        let clicks = 0;
        const paused = pausing(importer.db, async () => {
          await player.db.transaction(async (tx) => {
            // Gives up only on a lock, so a slow machine can't fail this.
            await tx.execute(sql`SET LOCAL lock_timeout = '150ms'`);
            const click = recordShopClick(tx, { slug: SHOP, page: "search" });
            expect(await click.catch(errorMessage)).toBe(true);
          });
          clicks += 1;
        });
        for (const delivery of list) await writeShopStock(paused, stockOf(delivery));
        // Each write runs at least three statements.
        expect(clicks).toBeGreaterThanOrEqual(3 * list.length);
        expect(await database.rows(sql`SELECT count(*)::int AS n FROM shop_click`)).toEqual([
          { n: clicks },
        ]);
      }),
      runs(8),
    );
  });

  // (#1155) Each stored line was compared with every line of the delivery while Postgres had
  // no statistics for the new source.
  it("reads about twice the rows for a delivery with twice the lines", async () => {
    // Each printing has at most 40 lines, on places far apart in the list.
    const every = scryfallLanguages.slice(0, 4).flatMap((lang) =>
      finishes.slice(0, 2).flatMap((finish) =>
        conditions.flatMap((condition) =>
          MANY.map((n): ShopStockLine => ({
            scryfallId: syntheticId(n),
            finish,
            condition,
            lang,
            quantity: 1,
            shopPrice: "1.00",
          })),
        ),
      ),
    );
    const delivery = (source: string, at: number, from: number, size: number): ShopStock => ({
      shop: SHOP,
      source,
      arrivedAt: new Date(START + at),
      lines: every.slice(from, from + size),
    });
    // Every row a write's statements look at, by running each explainable one under EXPLAIN.
    const dialect = new PgDialect();
    const isUtility = (query: SQL) =>
      /^(?:CREATE\s+TEMP(?:ORARY)?|TRUNCATE|ANALYZE)\b/i.test(
        dialect.sqlToQuery(query).sql.trimStart(),
      );
    async function readBy(tx: Db, stock: ShopStock): Promise<number> {
      let read = 0;
      const counting = (real: Db): Db =>
        new Proxy(real, {
          get(on, key, receiver) {
            if (key === "transaction")
              return (work: (tx: Db) => Promise<unknown>) =>
                on.transaction((inner) => work(counting(inner)));
            if (key === "execute")
              return async (query: SQL) => {
                if (!isUtility(query)) {
                  const steps = await rolledBack(on, (inner) => stepsOf(inner, query));
                  read += steps.reduce((sum, step) => sum + rowsRead(step), 0);
                }
                return on.execute(query);
              };
            return Reflect.get(on, key, receiver) as unknown;
          },
        });
      await writeShopStock(counting(tx), stock);
      return read;
    }
    // What a second source's delivery reads, and then the first source's next one.
    const readFor = (size: number, overlap: number, newer: boolean, analyzed: boolean) =>
      rolledBack(database.db, async (tx) => {
        await writeShopStock(tx, { ...delivery("till", 1, 0, 400), shop: "test-midtown" });
        await tx.execute(sql`ANALYZE stock_line, dropped_stock_line, card_printing`);
        await writeShopStock(tx, delivery("till", 1, 0, size));
        if (analyzed) await tx.execute(sql`ANALYZE stock_line`);
        const from = Math.round(size * (1 - overlap));
        const second = await readBy(tx, delivery("Till", newer ? 2 : 0, from, size));
        return second + (await readBy(tx, delivery("till", 3, from, size)));
      });
    await fc.assert(
      fc.asyncProperty(
        // Postgres reads a table of a few pages whole, so a smaller delivery shows nothing.
        fc.integer({ min: 550, max: 600 }),
        fc.constantFrom(0, 0.5, 1),
        fc.boolean(),
        fc.boolean(),
        async (size, overlap, newer, analyzed) => {
          const small = await readFor(size, overlap, newer, analyzed);
          const large = await readFor(2 * size, overlap, newer, analyzed);
          expect(large / small).toBeLessThan(2.5);
        },
      ),
      { ...runs(2), examples: [[600, 1, false, false]] },
    );
  }, 60_000);
});
