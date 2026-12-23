import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import type { Db } from "@/db/query";
import { conditions, finishes } from "@/db/schema";
import { runSearchCommand } from "@/db/search/command";
import { search } from "@/db/search/engine";
import { answerSearch } from "@/db/search/search-endpoint";
import { loadShops } from "@/db/shops";
import { cardsStock, cardsStockJson, stockSummaryOfShown, writeShopStock } from "@/db/stock";
import type { CardResponse, SearchResponse } from "@/lib/contract";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import { testShop } from "../fixtures";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { loadPrintings, testPoint } from "../search-fixtures";
import { runs } from "./runs";
import { rolledBack, rowsRead, stepsOf } from "./shops-stock-helpers";

// Shops a few miles apart, going north. The last one isn't listed.
const MILES_APART = 5;
const shops = Array.from({ length: 8 }, (_, n) => ({
  // One slug is the start of another.
  slug: n === 0 ? "test-shop" : `test-shop-${n}`,
  miles: n * MILES_APART + 1,
  listed: n !== 7,
}));
const inArea = (miles: number | undefined) =>
  shops.filter((shop) => shop.listed && (miles === undefined || shop.miles < miles));
// None, some or all of the shops.
const radius = fc.oneof(
  fc.constant(undefined),
  fc.integer({ min: 0, max: shops.length }).map((n) => n * MILES_APART + 0.5),
);
const areaOf = (miles: number | undefined) =>
  miles === undefined ? undefined : { place: testPoint, miles };

const CARDS = Array.from({ length: 60 }, (_, n) => ({
  key: `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`,
  name: `Card ${String.fromCharCode(65 + (n % 26)).repeat(1 + Math.floor(n / 26))} Tester`,
  printings: [syntheticId(1_000 + 2 * n), syntheticId(1_001 + 2 * n)],
}));

let database: TestDatabase;

beforeAll(async () => {
  vi.stubEnv("LCB_SEARCH_SOCKET", "");
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(
    database.db,
    shops.map(({ slug, miles, listed }) =>
      testShop(slug, {
        listed,
        // A degree of latitude is about 69 miles.
        location: { lat: testPoint.lat + miles / 69, lng: testPoint.lng, source: "manual" },
      }),
    ),
  );
  await loadPrintings(
    database,
    CARDS.flatMap(({ key, name }, n) =>
      [0, 1].map((k) =>
        syntheticPrinting(1_000 + 2 * n + k, {
          oracle_id: key,
          name,
          released_at: `202${k}-01-01`,
        }),
      ),
    ),
  );
});

afterAll(async () => {
  await resetShops(database);
  await database.close();
  vi.unstubAllEnvs();
});

// Stock lines straight into the table, in English at $1.00.
const insertStock = (
  db: Db,
  lines: {
    shop: string;
    scryfallId: string;
    quantity: number;
    finish?: string;
    condition?: string;
  }[],
) =>
  db.execute(sql`INSERT INTO stock_line (shop_id, scryfall_id, finish, condition, lang, quantity,
      in_stock, shop_price, source)
    SELECT shop.id, "scryfallId", coalesce(finish, 'nonfoil'), coalesce(condition, 'near_mint'),
      'en', quantity, quantity > 0, 1, 'test'
    FROM jsonb_to_recordset(${JSON.stringify(lines)}::text::jsonb) AS line
      (shop text, "scryfallId" uuid, finish text, condition text, quantity integer)
      JOIN shop ON shop.slug = line.shop`);

describe("reading stock from shops with thousands of lines", () => {
  interface Held {
    shop: string;
    scryfallId: string;
    finish: string;
    condition: string;
    quantity: number;
  }
  // The last card is in no shop.
  const held: Held[] = shops.flatMap(({ slug }, s) =>
    CARDS.slice(0, -1).flatMap(({ printings }, c) =>
      printings.flatMap((scryfallId, p) =>
        finishes.flatMap((finish) =>
          conditions.map((condition, k) => {
            const quantity = (s + c + p + k) % 4;
            return { shop: slug, scryfallId, finish, condition, quantity };
          }),
        ),
      ),
    ),
  );
  const copyOf = (line: Omit<Held, "quantity">) =>
    [line.shop, line.scryfallId, line.finish, line.condition].join(" ");

  beforeAll(async () => {
    await insertStock(database.db, held);
    await database.rows(sql`ANALYZE stock_line, shop, card_printing`);
  });

  afterAll(() => database.rows(sql`TRUNCATE stock_line`));

  const readFrom = (steps: Awaited<ReturnType<typeof stepsOf>>) =>
    steps.filter((step) => step["Relation Name"] === "stock_line");

  // (LOC-60) Postgres guesses that an area holds one shop, so it read every line of every
  // shop there before it looked at the cards.
  it("reads no lines but those of the cards asked for, and gives the ones at counted shops", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.subarray(CARDS, { minLength: 1, maxLength: 20 }),
        radius,
        async (cards, miles) => {
          const area = areaOf(miles);
          const counted = inArea(miles).map(({ slug }) => slug);
          const printings = cards.flatMap((card) => card.printings);
          const ofCards = held.filter(({ scryfallId }) => printings.includes(scryfallId));
          const keys = cards.map(({ key }) => key);
          const { copies } = await cardsStock(database.db, keys, { area });
          expect(copies.map(copyOf).sort()).toEqual(
            ofCards
              .filter(({ shop, quantity }) => quantity > 0 && counted.includes(shop))
              .map(copyOf)
              .sort(),
          );
          const list = sql`string_to_array(${keys.join(",")}, ',')::uuid[]`;
          const steps = await database.db.transaction(async (tx) => {
            // Postgres reads a table this small whole, which it wouldn't with a real shop's.
            await tx.execute(sql`SET LOCAL enable_seqscan = off`);
            return stepsOf(tx, sql`SELECT ${cardsStockJson(list, { area }).json}`);
          });
          const read = readFrom(steps);
          expect(read).not.toEqual([]);
          // EXPLAIN rounds each loop's rows.
          const loops = read.reduce((sum, step) => sum + step["Actual Loops"], 0);
          expect(read.reduce((sum, step) => sum + rowsRead(step), 0)).toBeLessThanOrEqual(
            ofCards.length + loops,
          );
        },
      ),
      runs(25),
    );
  });

  // (#895) Joined shop by shop, the search read most of the table again for each one.
  it("reads the lines once for any number of counted shops, and not at all for none", async () => {
    await fc.assert(
      fc.asyncProperty(radius, async (miles) => {
        const summary = stockSummaryOfShown({ area: areaOf(miles) });
        const counted = inArea(miles).map(({ slug }) => slug);
        const found = await database.rows<{ shop: string; lines: number }>(
          sql`SELECT shop.slug AS shop, count(*)::int AS lines
            FROM ${summary} AS summary JOIN shop ON shop.id = shop_id GROUP BY 1`,
        );
        expect(new Map(found.map(({ shop, lines }) => [shop, lines]))).toEqual(
          new Map(
            counted.map((slug) => [
              slug,
              held.filter(({ shop, quantity }) => shop === slug && quantity > 0).length,
            ]),
          ),
        );
        const read = readFrom(await stepsOf(database.db, sql`SELECT * FROM ${summary} AS summary`));
        expect(read).not.toEqual([]);
        expect(read.reduce((sum, step) => sum + step["Actual Loops"], 0)).toBe(
          counted.length ? 1 : 0,
        );
      }),
      runs(15),
    );
  });
});

const cardPage = async (db: Db, key: string, query: string) => {
  const request = new Request(`http://localhost/?${query}`);
  const { response } = await answerCard(db, request, { cardKey: key });
  const body = (await response.json()) as CardResponse;
  if (!body.ok) throw new Error(body.refusal);
  return body;
};
const near = (miles: number | undefined) =>
  miles === undefined ? "" : `place=${testPoint.lat},${testPoint.lng}&miles=${miles}`;

describe("what a search and a card's page say about reports of stock", () => {
  // (LCB-357) A shop that never sent its stock may have the card.
  it("counts the listed shops there and those that sent any, whatever the search", async () => {
    const reported = fc.record({ listed: fc.boolean(), arrived: fc.boolean() });
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.array(reported, { minLength: shops.length, maxLength: shops.length }),
          // All alike but one, as the statuses change there.
          fc
            .tuple(fc.boolean(), fc.nat(shops.length - 1), fc.boolean())
            .map(([arrived, odd, differs]) =>
              shops.map((_, n) => ({
                listed: true,
                arrived: n === odd && differs ? !arrived : arrived,
              })),
            ),
        ),
        radius,
        fc.constantFrom("tester", '"no such card"', "t:creature include:unstocked", "card"),
        fc.integer({ min: 1, max: 3 }),
        async (states, miles, text, page) => {
          const counted = states.filter(
            ({ listed }, n) => listed && (miles === undefined || shops[n]!.miles < miles),
          );
          const sent = counted.filter(({ arrived }) => arrived).length;
          const status = !counted.length
            ? "no-shops"
            : !sent
              ? "unknown"
              : sent < counted.length
                ? "partial"
                : "all-reported";
          const coverage = { status, countedShops: counted.length, shopsWithArrivals: sent };
          await rolledBack(database.db, async (tx) => {
            const rows = JSON.stringify(
              states.map((state, n) => ({ slug: shops[n]!.slug, ...state })),
            );
            const state = sql`jsonb_to_recordset(${rows}::text::jsonb)
              AS state (slug text, listed boolean, arrived boolean)`;
            await tx.execute(
              sql`UPDATE shop SET listed = state.listed FROM ${state} WHERE state.slug = shop.slug`,
            );
            // An empty delivery reports too.
            await tx.execute(sql`INSERT INTO stock_arrival (shop_id, source, arrived_at, lines_digest)
              SELECT shop.id, 'test', now(), repeat('0', 64)
              FROM shop JOIN ${state} USING (slug) WHERE arrived`);
            const found = await search(tx, { text, area: areaOf(miles), page, pageSize: 10 });
            expect(found).toMatchObject({ ok: true, coverage });
            const card = await cardPage(tx, CARDS[0]!.key, near(miles));
            expect(card.coverage).toEqual(coverage);
          });
        },
      ),
      runs(30),
    );
  });
});

describe("a card opened without naming a printing", () => {
  const PRINTINGS = Array.from({ length: 6 }, (_, n) => syntheticId(10 + n));
  // Lightning Bolt's own key, which no other printing here has.
  const BOLT = "4457ed35-7c10-48c8-9776-456485fdf070";

  beforeAll(async () => {
    // Newest first, so the usual choice is the first one.
    await loadPrintings(
      database,
      PRINTINGS.map((_, n) => syntheticPrinting(10 + n, { released_at: `20${20 - n}-01-01` })),
    );
  });

  // (#1017) It showed the usual printing, which no shop had, while another was in stock.
  it("shows the first in the usual order that a counted shop has, or else the first, and links its shops to it", async () => {
    const copies = fc.uniqueArray(
      fc.record({
        shop: fc.constantFrom(...shops.map(({ slug }) => slug)),
        scryfallId: fc.constantFrom(...PRINTINGS),
        quantity: fc.integer({ min: 0, max: 2 }),
      }),
      { maxLength: 5, selector: ({ shop, scryfallId }) => `${shop} ${scryfallId}` },
    );
    await fc.assert(
      fc.asyncProperty(
        copies,
        radius,
        fc.constantFrom(...PRINTINGS),
        async (lines, miles, chosen) => {
          await rolledBack(database.db, async (tx) => {
            await insertStock(tx, lines);
            const counted = inArea(miles).map(({ slug }) => slug);
            const there = lines.filter(
              ({ shop, quantity }) => quantity > 0 && counted.includes(shop),
            );
            const stocked = PRINTINGS.filter((id) =>
              there.some(({ scryfallId }) => scryfallId === id),
            );
            const rest = PRINTINGS.filter((id) => !stocked.includes(id));
            const withCopies = (id: string) =>
              there.filter(({ scryfallId }) => scryfallId === id).map(({ shop }) => shop);
            const linkTo = (shop: string, id: string) =>
              `/api/go?shop=${shop}&from=card&printing=${id}`;

            const opened = await cardPage(tx, BOLT, near(miles));
            expect(opened.printings.map(({ scryfallId }) => scryfallId)).toEqual([
              ...stocked,
              ...rest,
            ]);
            const picked = await cardPage(tx, BOLT, `${near(miles)}&printing=${chosen}`);
            for (const [page, shown] of [
              [opened, stocked[0] ?? rest[0]!],
              [picked, chosen],
            ] as const) {
              expect(page.printing.scryfallId).toBe(shown);
              expect(page.shops.map(({ goPath }) => goPath).sort()).toEqual(
                withCopies(shown)
                  .map((shop) => linkTo(shop, shown))
                  .sort(),
              );
            }
          });
        },
      ),
      runs(30),
    );
  });
});

describe("npm run search", () => {
  const MARK = " (includes made-up stock)";
  const listing = fc.record({
    shop: fc.nat(shops.length - 1),
    card: fc.nat(2),
    source: fc.constantFrom("made-up", "made-up", "import-stock", "made-up-too"),
    finish: fc.constantFrom("nonfoil" as const, "foil" as const),
    price: fc.constantFrom("0.35", "1.00", null),
  });

  // (#1167) A made-up price read like a real one.
  it("marks the shops with a made-up listing, on any card, and no other, as the HTTP reply never does", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(listing, {
          maxLength: 6,
          selector: ({ shop, card, finish }) => `${shop} ${card} ${finish}`,
        }),
        fc.boolean(),
        radius,
        fc.constantFrom("card", `"${CARDS[0]!.name}"`, "nothing-like-it", "card include:unstocked"),
        fc.constantFrom<string[]>([], ["--page", "all"], ["--ids"]),
        async (listings, takenOver, miles, text, flags) => {
          await rolledBack(database.db, async (tx) => {
            const deliver = async (sources: string[], arrivedAt: Date, as?: string) => {
              for (const [n, { slug }] of shops.entries())
                for (const source of sources) {
                  const lines = listings
                    .filter((line) => line.shop === n && line.source === source)
                    .map(({ card, finish, price }) => ({
                      scryfallId: CARDS[card]!.printings[0]!,
                      finish,
                      condition: "near_mint" as const,
                      lang: "en",
                      quantity: 1,
                      shopPrice: price,
                    }));
                  if (lines.length)
                    await writeShopStock(tx, {
                      shop: slug,
                      source: as ?? source,
                      arrivedAt,
                      lines,
                    });
                }
            };
            await deliver(["made-up", "import-stock", "made-up-too"], new Date("2026-11-01"));
            // A real delivery can take over every made-up line, and the arrival stays behind.
            if (takenOver) await deliver(["made-up"], new Date("2026-11-02"), "taken-over");
            const madeUp = new Set(
              listings
                .filter(({ source }) => source === "made-up" && !takenOver)
                .map(({ shop }) => shops[shop]!.slug),
            );

            const place =
              miles === undefined ? [] : ["--place", `${testPoint.lat},${testPoint.lng}`];
            const within = miles === undefined ? [] : ["--miles", String(miles)];
            const printed = async () => {
              let text_ = "";
              await runSearchCommand([...flags, ...place, ...within, "--", text], {
                withDb: (work) => work(tx),
                print: (lines) => (text_ += `${lines}\n`),
              });
              return text_;
            };
            const marked = await printed();
            const entries = [...marked.matchAll(/(test-shop\S*?)(?=[ ,\n]).*?(?=, test-shop|\n)/g)];
            for (const [entry, slug] of entries)
              expect([slug, entry.endsWith(MARK)]).toEqual([slug, madeUp.has(slug!)]);
            const area = miles === undefined ? "" : `&${near(miles)}`;
            const request = new Request(
              `http://localhost/api/search?q=${encodeURIComponent(text)}${area}`,
            );
            const { response } = await answerSearch(tx, request);
            const reply = await response.text();
            expect(reply).not.toMatch(/made.?up/i);
            const cards = (JSON.parse(reply) as SearchResponse & { ok: true }).cards;
            const shown = flags.includes("--ids") ? 0 : cards.flatMap((card) => card.shops).length;
            expect(entries).toHaveLength(shown);

            await tx.execute(sql`UPDATE stock_line SET source = 'real' WHERE source = 'made-up'`);
            expect(marked.replaceAll(MARK, "")).toBe(await printed());
          });
        },
      ),
      runs(16),
    );
  });
});
