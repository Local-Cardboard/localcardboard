import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectForImport } from "@/db/import-client";
import { rows, type Db } from "@/db/query";
import { conditions, finishes } from "@/db/schema";
import { loadShops } from "@/db/shops";
import { type ShopStock, type ShopStockLine, type StockWrite, writeShopStock } from "@/db/stock";
import { errorMessage } from "@/lib/error-message";
import { hasRealPostgres, resetScryfall, resetShops } from "../db";
import { testShop } from "../fixtures";
import { withTestDatabase } from "../import-helpers";
import { loadPrintings, printingId, searchLine } from "../search-fixtures";

// Claim: what a shop has on sale follows from the deliveries it was sent, whatever order
// they were written in. A listing is on sale when the latest delivery to list it is also
// its source's latest one (the source first in byte order wins a tie), with that
// delivery's count and price. A delivery with a bad line is refused by that line.
// Stands for writeShopStock and takesOver in src/db/stock.ts, and the stock_arrival
// backfill migration.
// Bounds: each test names its own. LCB_PROOFS=full widens them (about a minute).
// One write compares its time with its source's latest delivery and with the last claim
// on each listing, and its source with that claim's. So 3 times and 2 sources give those
// comparisons every outcome they can have.

const database = withTestDatabase();
const full = process.env.LCB_PROOFS === "full";
const TIMEOUT = { timeout: 600_000 };

const cards = ["Shock", "Firebolt"];
const printings = cards.map((name) => printingId(name)) as [string, string];
beforeAll(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadPrintings(
    database,
    cards.map((name) => searchLine(name)),
  );
});
beforeEach(() => resetShops(database));

const day = (n: number) => new Date(Date.UTC(2026, 10, n, 8));

// Copies of one test shop, each named by its number.
async function addShops(count: number): Promise<void> {
  await loadShops(database.db, [testShop("shop-0")]);
  await database.rows(sql`INSERT INTO shop (slug, name, street, city, state, postal_code,
      website, location, time_zone)
    SELECT 'shop-' || n, name, street, city, state, postal_code, website, location, time_zone
    FROM shop, generate_series(1, ${count - 1}::int) AS n`);
}

const stockLine = (changes: Partial<Record<keyof ShopStockLine | "quantity", unknown>> = {}) =>
  ({
    scryfallId: printings[0],
    finish: "nonfoil",
    condition: "near_mint",
    lang: "en",
    shopPrice: "1.00",
    quantity: 1,
    ...changes,
  }) as ShopStockLine;

// A delivery lists some of two listings, 0 and 1. The second differs from the first in one
// part of what tells listings apart: its printing, finish, condition or language.
const first = { scryfallId: printings[0], finish: "nonfoil", condition: "near_mint", lang: "en" };
const seconds = [
  { ...first, scryfallId: printings[1] },
  { ...first, finish: "foil" },
  { ...first, condition: "damaged" },
  { ...first, lang: "ja" },
];
type Second = (typeof seconds)[number];
interface Claim {
  source: string;
  time: number;
}
interface Delivery extends Claim {
  lists: number[];
}

// A delivery's source and time decide each listing's count and price, so a listing kept
// from the wrong delivery shows. Every third count is 0.
const countOf = ({ source, time }: Claim) => (source.charCodeAt(0) + time) % 3;
const priceOf = ({ source, time }: Claim, listing: number) =>
  `${time}.${source.charCodeAt(0) % 10}${listing}`;
const stockOf = (
  shop: string,
  { source, time, lists }: Delivery,
  second = seconds[0]!,
): ShopStock => ({
  shop,
  source,
  arrivedAt: day(time),
  lines: lists.map((listing) =>
    stockLine({
      ...(listing ? second : first),
      quantity: countOf({ source, time }),
      shopPrice: priceOf({ source, time }, listing),
    }),
  ),
});

// Each source's latest delivery, and the greatest claim on each listing.
interface Stock {
  latest: Record<string, Delivery>;
  claims: Record<number, Claim>;
}

const bytesBefore = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b)) < 0;
const beats = (a: Claim, b: Claim | undefined) =>
  !b || a.time > b.time || (a.time === b.time && bytesBefore(a.source, b.source));

// The stock after one more delivery, or null when it must be refused.
function after({ latest, claims }: Stock, delivery: Delivery): Stock | null {
  const { source, time, lists } = delivery;
  const last = latest[source];
  if (last?.time === time) {
    return last.lists.join() === lists.join() ? { latest, claims } : null;
  }
  const newer = !last || time > last.time;
  const claimed = Object.fromEntries(
    lists.filter((k) => beats({ source, time }, claims[k])).map((k) => [k, { source, time }]),
  );
  return {
    latest: newer ? { ...latest, [source]: delivery } : latest,
    claims: { ...claims, ...claimed },
  };
}

const kindOf = ({ latest }: Stock, { source, time }: Delivery): StockWrite["kind"] =>
  latest[source]?.time === time
    ? "unchanged"
    : (latest[source]?.time ?? 0) > time
      ? "stale"
      : "written";

const isLive = ({ latest }: Stock, claim: Claim) => latest[claim.source]!.time === claim.time;
const claimsOf = ({ claims }: Stock) =>
  Object.entries(claims).map(([k, claim]) => ({ listing: Number(k), claim }));
const textOf = (stock: Stock) =>
  JSON.stringify([
    Object.entries(stock.latest).toSorted(([a], [b]) => (a < b ? -1 : 1)),
    claimsOf(stock),
  ]);

// Every stock these deliveries can lead to, written in any order and number.
function reachable(deliveries: readonly Delivery[]): Stock[] {
  const none: Stock = { latest: {}, claims: {} };
  const seen = new Map([[textOf(none), none]]);
  for (const stock of seen.values()) {
    for (const delivery of deliveries) {
      const next = after(stock, delivery);
      if (next && !seen.has(textOf(next))) seen.set(textOf(next), next);
    }
  }
  return [...seen.values()];
}

// What tells a stored listing apart, as one text.
const LISTING = sql`concat_ws(' ', scryfall_id, finish, condition, lang)`;
const listingOf = (second: Second, listing: number) =>
  Object.values(listing ? second : first).join(" ");
const DAY_OF = (column: string) =>
  sql`extract(day FROM ${sql.identifier(column)} AT TIME ZONE 'UTC')::int`;
const sorted = (list: object[]) =>
  list
    .map((entry) => JSON.stringify(Object.fromEntries(Object.entries(entry).toSorted())))
    .toSorted();

// The digest each list of lines gets, as a first write stores it.
async function digestsOf(stocks: ShopStock[]): Promise<Map<string, string>> {
  const lists = new Map(stocks.map((stock) => [JSON.stringify(stock.lines), stock]));
  const digests = new Map<string, string>();
  await database.db.transaction(async (tx) => {
    for (const [lines, stock] of lists) {
      await writeShopStock(tx, { ...stock, shop: "shop-0" });
      const [arrival] = await rows<{ digest: string }>(
        tx,
        sql`DELETE FROM stock_arrival RETURNING lines_digest AS digest`,
      );
      digests.set(lines, arrival!.digest);
    }
    await tx.execute(sql`DELETE FROM stock_line`);
    await tx.execute(sql`DELETE FROM dropped_stock_line`);
  });
  return digests;
}

// Runs the real write of each delivery on each stock, one shop a write and once for each
// kind of second listing, and gives the writes that ended otherwise than `after` says.
async function writeEach(deliveries: readonly Delivery[], kinds: readonly Second[]) {
  const steps = reachable(deliveries).flatMap((stock) =>
    deliveries.map((delivery) => ({ stock, delivery })),
  );
  const writes = kinds.flatMap((second) => steps.map((step) => ({ ...step, second })));
  const slug = (n: number) => `shop-${n}`;
  await addShops(writes.length);
  const digests = await digestsOf(
    writes.flatMap(({ delivery, second }) => stockOf("shop-0", delivery, second)),
  );
  const digestOf = (delivery: Delivery, second: Second) =>
    digests.get(JSON.stringify(stockOf("shop-0", delivery, second).lines));

  const held = writes.flatMap(({ stock, second }, n) =>
    claimsOf(stock).map(({ listing, claim }) => ({
      n,
      ...(listing ? second : first),
      source: claim.source,
      at: day(claim.time),
      live: isLive(stock, claim),
      count: countOf(claim),
      price: priceOf(claim, listing),
    })),
  );
  const heldRows = sql`jsonb_to_recordset(${JSON.stringify(held)}::text::jsonb) AS held
    (n int, "scryfallId" uuid, finish text, condition text, lang text, source text,
      at timestamptz, live boolean, count int, price numeric)
    JOIN shop ON slug = 'shop-' || n`;
  await database.rows(sql`INSERT INTO stock_line (shop_id, scryfall_id, finish, condition, lang,
      quantity, in_stock, shop_price, source, updated_at)
    SELECT shop.id, "scryfallId", finish, condition, lang, count, count > 0, price, source, at
    FROM ${heldRows} WHERE live`);
  await database.rows(sql`INSERT INTO dropped_stock_line (shop_id, scryfall_id, finish, condition,
      lang, source, listed_at)
    SELECT shop.id, "scryfallId", finish, condition, lang, source, at
    FROM ${heldRows} WHERE NOT live`);
  const arrivals = writes.flatMap(({ stock, second }, n) =>
    Object.values(stock.latest).map((delivery) => ({
      n,
      source: delivery.source,
      at: day(delivery.time),
      digest: digestOf(delivery, second),
    })),
  );
  await database.rows(sql`INSERT INTO stock_arrival (shop_id, source, arrived_at, lines_digest)
    SELECT shop.id, source, at, digest
    FROM jsonb_to_recordset(${JSON.stringify(arrivals)}::text::jsonb) AS arrival
      (n int, source text, at timestamptz, digest text) JOIN shop ON slug = 'shop-' || n`);
  await database.rows(sql`ANALYZE shop, stock_line, dropped_stock_line, stock_arrival`);

  // Give each independent shop its own transaction here and in the digest proof.
  // Otherwise thousands of staging table truncations pile up under savepoints.
  const wrong: unknown[] = [];
  for (const [n, { stock, delivery, second }] of writes.entries()) {
    const wanted = after(stock, delivery) ? kindOf(stock, delivery) : "was written before";
    const said = await writeShopStock(database.db, stockOf(slug(n), delivery, second)).then(
      ({ kind }) => kind,
      (error: unknown) => errorMessage(error).replace(/^.*(was written before).*$/, "$1"),
    );
    if (said !== wanted) wrong.push({ stock, delivery, said });
  }

  // The rows each shop is left with.
  const left = await database.rows<{ listings: object[]; arrivals: object[] }>(sql`
    SELECT coalesce(listings, '[]') AS listings, coalesce(arrivals, '[]') AS arrivals
    FROM shop LEFT JOIN (
      SELECT shop_id, json_agg(listing) AS listings FROM (
        SELECT shop_id, json_build_object('listing', ${LISTING}, 'source', source,
          'at', ${DAY_OF("updated_at")}, 'count', quantity, 'inStock', in_stock,
          'price', shop_price::text) AS listing FROM stock_line
        UNION ALL SELECT shop_id, json_build_object('listing', ${LISTING}, 'source', source,
          'at', ${DAY_OF("listed_at")}, 'dropped', true) FROM dropped_stock_line
      ) AS held GROUP BY shop_id
    ) AS held ON held.shop_id = shop.id LEFT JOIN (
      SELECT shop_id, json_agg(json_build_object('source', source,
        'at', ${DAY_OF("arrived_at")}, 'digest', lines_digest)) AS arrivals
      FROM stock_arrival GROUP BY shop_id
    ) AS arrived ON arrived.shop_id = shop.id
    ORDER BY substr(slug, 6)::int`);
  for (const [n, { stock, delivery, second }] of writes.entries()) {
    const next = after(stock, delivery) ?? stock;
    const listings = claimsOf(next).map(({ listing, claim }) => {
      const found = {
        listing: listingOf(second, listing),
        source: claim.source,
        at: claim.time,
      };
      const count = countOf(claim);
      const price = priceOf(claim, listing);
      return isLive(next, claim)
        ? { ...found, count, inStock: count > 0, price }
        : { ...found, dropped: true };
    });
    const arrived = Object.values(next.latest).map((latest) => ({
      source: latest.source,
      at: latest.time,
      digest: digestOf(latest, second),
    }));
    const found = [sorted(left[n]!.listings), sorted(left[n]!.arrivals)];
    const wanted = [sorted(listings), sorted(arrived)];
    if (JSON.stringify(found) !== JSON.stringify(wanted)) {
      wrong.push({ stock, delivery, second, found, wanted });
    }
  }
  return { writes: writes.length, wrong };
}

const every = (sources: string[], times: number[], choices: number[][]): Delivery[] =>
  sources.flatMap((source) =>
    times.flatMap((time) => choices.map((lists) => ({ source, time, lists }))),
  );
// One listing, listed or not, from 3 sources at 3 times. In a normal run, from 2 sources at 2
// times, and always listed by one of them.
const ofOneListing = full
  ? every(["B", "a", "é"], [1, 2, 3], [[], [0]])
  : [...every(["B"], [1, 2], [[], [0]]), ...every(["a"], [1, 2], [[0]])];

describe("a shop's stock after one more delivery", () => {
  it("holds each listing as the greatest claim on it says, from any stock", TIMEOUT, async () => {
    const { wrong, writes } = await writeEach(ofOneListing, seconds.slice(0, 1));
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(writes).toBe(full ? 10_008 : 102);
  });

  it("changes only the listings it names and its source's others", TIMEOUT, async () => {
    // Two listings, each listed or not, from 2 sources at 2 times. In a normal run, one
    // source sends both, then only the first, and another source has the second.
    const deliveries: Delivery[] = full
      ? every(["B", "a"], [1, 2], [[], [0], [1], [0, 1]])
      : [
          { source: "B", time: 1, lists: [0, 1] },
          { source: "B", time: 2, lists: [0] },
          { source: "a", time: 1, lists: [1] },
        ];
    const { wrong, writes } = await writeEach(deliveries, seconds);
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(writes).toBe(full ? 8_960 : 96);
  });

  it("is the same whichever of two deliveries is written first", () => {
    // With the two tests above, any deliveries in any order give one stock, as long as a
    // source sends one list of listings a time.
    let compared = 0;
    for (const stock of reachable(ofOneListing)) {
      for (const [i, one] of ofOneListing.entries()) {
        for (const other of ofOneListing.slice(i + 1)) {
          if (one.source === other.source && one.time === other.time) continue;
          const [oneFirst, otherFirst] = [after(stock, one), after(stock, other)];
          if (!oneFirst || !otherFirst) continue;
          const [there, here] = [after(oneFirst, other), after(otherFirst, one)];
          if (!there || !here) continue;
          compared++;
          if (textOf(there) !== textOf(here)) expect(there).toEqual(here);
        }
      }
    }
    expect(compared).toBe(full ? 58_350 : 165);
  });

  it("goes to the source first in byte order when two arrive at the same time", async () => {
    // UTF-16 order puts the emoji before U+FF21. A locale's order puts "a" before "B".
    const sources = ["B", "a", "\u{ff21}", "\u{1f600}", ...(full ? ["a-b", "ab", "é"] : [])];
    await addShops(sources.length ** 2);
    await database.db.transaction(async (tx) => {
      for (const [i, one] of sources.entries()) {
        for (const [j, other] of sources.entries()) {
          if (i === j) continue;
          const shop = `shop-${i * sources.length + j}`;
          await writeShopStock(tx, stockOf(shop, { source: one, time: 1, lists: [0] }));
          await writeShopStock(tx, stockOf(shop, { source: other, time: 1, lists: [0] }));
          const [held] = await rows(
            tx,
            sql`SELECT source FROM stock_line JOIN shop ON shop.id = shop_id WHERE slug = ${shop}`,
          );
          expect(held).toEqual({ source: bytesBefore(one, other) ? one : other });
        }
      }
    });
  });
});

// `db`, with `pause` awaited after each statement of its transactions.
function pausing(db: Db, pause: () => Promise<void>): Db {
  const watched = (of: Db): Db =>
    new Proxy(of, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (key === "transaction") {
          return (work: (tx: Db) => Promise<unknown>) =>
            target.transaction((tx) => work(watched(tx)));
        }
        if (key === "execute" && of !== db) {
          return async (query: Parameters<Db["execute"]>[0]) => {
            const result: unknown = await target.execute(query);
            await pause();
            return result;
          };
        }
        return value.bind(target) as unknown;
      },
    });
  return watched(db);
}

it.runIf(hasRealPostgres)(
  "a second delivery to a shop waits for the first to be saved, at whichever step it starts",
  TIMEOUT,
  async () => {
    // Every pair of deliveries below (the first two unless in full), with the second started
    // after each of the first one's statements.
    const steps = 5;
    const all: [Delivery, Delivery][] = [
      [
        { source: "a", time: 1, lists: [0] },
        { source: "a", time: 2, lists: [1] },
      ],
      [
        { source: "a", time: 2, lists: [0] },
        { source: "a", time: 1, lists: [0, 1] },
      ],
      [
        { source: "a", time: 1, lists: [0] },
        { source: "B", time: 1, lists: [0, 1] },
      ],
      [
        { source: "a", time: 2, lists: [0] },
        { source: "a", time: 2, lists: [0] },
      ],
    ];
    const pairs = full ? all : all.slice(0, 2);
    await addShops(steps * pairs.length);
    let n = 0;
    await connectForImport().withSession(async (second) => {
      const [{ pid }] = (await rows<{ pid: number }>(
        second,
        sql`SELECT pg_backend_pid() AS pid`,
      )) as [{ pid: number }];
      await connectForImport().withSession(async (watcher) => {
        const waits = async () => {
          const [found] = await rows(
            watcher,
            sql`SELECT FROM pg_stat_activity WHERE pid = ${pid} AND wait_event_type = 'Lock'`,
          );
          return found !== undefined;
        };
        for (let step = 1; step <= steps; step++) {
          for (const [one, other] of pairs) {
            const shop = `shop-${n++}`;
            let done = 0;
            let saved = false;
            let late: Promise<StockWrite> | undefined;
            const db = pausing(database.db, async () => {
              if (++done !== step) return;
              late = writeShopStock(second, stockOf(shop, other));
              void late.finally(() => (saved = true));
              while (!(await waits())) if (saved) throw new Error(`written at step ${step}`);
            });
            expect(await writeShopStock(db, stockOf(shop, one))).toMatchObject({ kind: "written" });
            expect(done).toBeGreaterThanOrEqual(steps);
            const between = after({ latest: {}, claims: {} }, one)!;
            expect((await late!).kind).toBe(kindOf(between, other));
            const held = await database.rows<object>(sql`SELECT ${LISTING} AS listing, source,
                ${DAY_OF("updated_at")} AS time
              FROM stock_line WHERE shop_id = (SELECT id FROM shop WHERE slug = ${shop})`);
            const left = after(between, other)!;
            expect(sorted(held)).toEqual(
              sorted(
                claimsOf(left)
                  .filter(({ claim }) => isLive(left, claim))
                  .map(({ listing, claim }) => ({
                    listing: listingOf(seconds[0]!, listing),
                    ...claim,
                  })),
              ),
            );
          }
        }
      });
    });
  },
);

describe("the digest of a delivery", () => {
  it(
    "is one for each list of stored listings, however its IDs, prices and order are spelled",
    TIMEOUT,
    async () => {
      const pick = <T>(all: readonly T[], few: number) => (full ? all : all.slice(0, few));
      const id = printings[0]!;
      const ids = pick([id, id.toUpperCase(), `{${id}}`, id.replaceAll("-", "")], 2);
      const prices = pick(
        [null, "1.00", "1", "10", " 1.004 ", "1e0", "0.995", "0.99", "99999999.99"],
        3,
      );
      const counts = pick(
        [
          { quantity: 1 },
          { quantity: undefined, inStock: true },
          { quantity: 0 },
          { quantity: 2 },
          { quantity: undefined, inStock: false },
        ],
        2,
      );
      const alone = pick(ids, 2).flatMap((scryfallId) =>
        prices.flatMap((shopPrice) =>
          counts.flatMap((count) =>
            pick(finishes, 1).flatMap((finish) =>
              pick(conditions, 1).flatMap((condition) =>
                pick(["en", "ja"], 1).map((lang) => {
                  const { quantity, ...rest } = stockLine({
                    scryfallId,
                    shopPrice,
                    finish,
                    condition,
                    lang,
                    ...count,
                  }) as ShopStockLine & { quantity?: number };
                  return [quantity === undefined ? rest : { quantity, ...rest }] as ShopStockLine[];
                }),
              ),
            ),
          ),
        ),
      );
      // Lists of up to 2 of 3 listings (3 of 5 in full), in every order. Any two listings
      // differ in one thing only.
      const alike = [stockLine(), ...pick(seconds, 2).map((second) => stockLine(second))];
      const orders = (length: number): ShopStockLine[][] =>
        length === 0
          ? [[]]
          : orders(length - 1).flatMap((list) =>
              alike.filter((next) => !list.includes(next)).map((next) => [...list, next]),
            );
      const lists = (full ? [0, 1, 2, 3] : [0, 1, 2]).flatMap(orders);
      const deliveries = [...alone, ...lists];
      await addShops(deliveries.length);
      for (const [n, lines] of deliveries.entries()) {
        await writeShopStock(database.db, {
          shop: `shop-${n}`,
          source: "a",
          arrivedAt: day(1),
          lines,
        });
      }
      const digests = () =>
        database.rows<{ digest: string; stored: string | null }>(sql`
        SELECT lines_digest AS digest, (
          SELECT json_agg((to_jsonb(line) - 'shop_id')::text ORDER BY to_jsonb(line) - 'shop_id')
            ::text FROM stock_line AS line WHERE line.shop_id = stock_arrival.shop_id) AS stored
        FROM stock_arrival ORDER BY shop_id`);
      const written = await digests();
      expect(written).toHaveLength(deliveries.length);
      const storedAs = new Set(written.map(({ stored }) => stored));
      expect(new Set(written.map(({ digest }) => digest)).size).toBe(storedAs.size);
      expect(new Set(written.map(({ digest, stored }) => `${digest} ${stored}`)).size).toBe(
        storedAs.size,
      );

      // The migration gives stock written before it the digest a write would.
      const [backfill] = readFileSync(
        "drizzle/20261129154618_stock_arrival_backfill/migration.sql",
        "utf8",
      ).split("--> statement-breakpoint");
      await database.rows(sql`TRUNCATE stock_arrival`);
      await database.rows(sql.raw(backfill!));
      expect(await digests()).toEqual(written.filter(({ stored }) => stored !== null));
    },
  );
});

describe("a delivery with bad lines", () => {
  it("is refused by a line that is bad, with that line's own problem", TIMEOUT, async () => {
    // Every delivery of up to 2 lines (4 in full), each good or bad in one of 8 ways. A
    // line's language says where it is.
    const places = ["en", "ja", "de", "fr"];
    const bad: [string, (lines: ShopStockLine[]) => ShopStockLine][] = [
      ["", () => stockLine()],
      ["finish must be", () => stockLine({ finish: "shiny" })],
      ["condition must be", () => stockLine({ condition: "mint" })],
      ["count must be", () => stockLine({ quantity: -1 })],
      ["shop price must be", () => stockLine({ shopPrice: "0" })],
      ["printing must be a UUID", () => stockLine({ scryfallId: "shock" })],
      [
        "printing isn't stored",
        () => stockLine({ scryfallId: "00000000-0000-4000-8000-000000000000" }),
      ],
      ["without U+0000", () => stockLine({ scryfallId: "\0" })],
      ["same copies as an earlier line", (lines) => lines.at(-1)!],
    ];
    await addShops(1);
    let time = 0;
    let tried = 0;
    const wrong: unknown[] = [];
    const tryEach = async (tx: Db, lines: ShopStockLine[], problems: string[]) => {
      if (lines.length > 0) {
        tried++;
        const refusal = await writeShopStock(tx, {
          shop: "shop-0",
          source: "a",
          arrivedAt: new Date(Date.UTC(2026, 0, 1) + time++),
          lines,
        }).then(() => undefined, errorMessage);
        const named = places.indexOf(refusal?.match(/, (\w\w)\)$/)?.[1] ?? "");
        // A line listed twice has one place. Either of its problems can be the one given.
        const ofNamed = problems.filter(
          (problem, i) => problem && lines[i]!.lang === places[named],
        );
        const right = problems.some(Boolean)
          ? ofNamed.some((problem) => refusal!.includes(problem))
          : refusal === undefined;
        if (!right) wrong.push({ problems, refusal });
      }
      if (lines.length === (full ? 4 : 2)) return;
      for (const [problem, make] of bad) {
        const again = problem.startsWith("same");
        if (again && lines.length === 0) continue;
        const line = make(lines);
        const placed = again ? line : { ...line, lang: places[lines.length]! };
        await tryEach(tx, [...lines, placed], [...problems, problem]);
      }
    };
    await database.db.transaction((tx) => tryEach(tx, [], []));
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(tried).toBe(full ? 6_560 : 80);
  });
});
