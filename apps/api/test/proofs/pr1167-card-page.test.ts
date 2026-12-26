// Proofs about the listings and shop counts of a card's page (src/db/card-page.ts, with
// printingListingsByPrinting, stockedPrintings, hasCountedStock and cardStockRows from
// src/db/stock.ts). Each runs
// the real statement on every value of a finite domain, which its comment names. A normal
// run takes a small domain. LCB_PROOFS=full takes the whole one.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { conditions, finishes } from "@/db/schema";
import { loadShops } from "@/db/shops";
import { RESPONSES } from "@/lib/contract";
import { moneyFromCents } from "@/lib/money";
import type { CardFound } from "@localcardboard/contracts";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import { testShop } from "../fixtures";
import { setsWithSymbols, symbolAddress } from "../fake-import-sources";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { loadPrintings, loadSets, testPoint } from "../search-fixtures";

const full = process.env.LCB_PROOFS === "full";
const BOLT = "4457ed35-7c10-48c8-9776-456485fdf070";
const PRINTINGS = [syntheticId(1), syntheticId(2)];
const NEARBY = `place=${testPoint.lat},${testPoint.lng}&miles=10`;
const away = (lat: number) => ({ location: { ...testPoint, lat, source: "manual" as const } });

// Two shops at one spot, one further off in the area, one outside it and one not listed.
const SHOPS = [
  testShop("spot-b"),
  testShop("spot-a"),
  testShop("further", away(36.2)),
  testShop("outside", away(35.4)),
  testShop("unlisted", { listed: false }),
];

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  await resetShops(database);
  await loadShops(database.db, SHOPS);
  const [set] = setsWithSymbols([symbolAddress("neo")]);
  const { id: set_id } = JSON.parse(set!) as { id: string };
  await loadSets(database, [set!]);
  await database.rows(sql`INSERT INTO set_symbol (name, svg) VALUES ('neo', '<svg >')`);
  await loadPrintings(database, [
    syntheticPrinting(1),
    syntheticPrinting(2, { set: "t0", set_id }),
  ]);
});

afterAll(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await database.close();
});

type Stock = {
  shop: string;
  printing: string;
  finish?: string;
  condition?: string;
  lang?: string;
  price?: string | null;
  source?: string;
  inStock?: boolean;
};

async function giveStock(lines: Stock[]) {
  await database.rows(sql`DELETE FROM stock_line`);
  await database.rows(sql`
    INSERT INTO stock_line (shop_id, scryfall_id, finish, condition, lang, in_stock, shop_price, source)
    SELECT shop.id, (l->>'printing')::uuid, COALESCE(l->>'finish', 'nonfoil'),
      COALESCE(l->>'condition', 'near_mint'), COALESCE(l->>'lang', 'en'),
      COALESCE((l->>'inStock')::boolean, true), (l->>'price')::numeric, COALESCE(l->>'source', 'test')
    FROM jsonb_array_elements(${JSON.stringify(lines)}::text::jsonb) AS l
      JOIN shop ON shop.slug = l->>'shop'`);
}

async function openCard(query: string): Promise<CardFound> {
  const request = new Request(`http://localhost/api/cards/${BOLT}?${query}`);
  const { response } = await answerCard(database.db, request, { cardKey: BOLT });
  expect(response.status).toBe(200);
  return (await response.json()) as CardFound;
}

describe("a card page's listings", () => {
  // Every shop (listed or not, inside the area or not) with each printing absent, out of
  // stock or in stock, with one listing of the first printing and two of the second. A
  // normal run leaves two of the four shops out.
  it("count each counted shop once, and put a printing first exactly when one has it", async () => {
    const shops = full ? ["spot-a", "further", "outside", "unlisted"] : ["spot-a", "outside"];
    const cells = shops.flatMap((shop) =>
      PRINTINGS.map((printing, i) => ({ shop, printing, finishes: finishes.slice(0, i + 1) })),
    );
    const near = new Set(["spot-a", "further"]);
    const counted = { "": new Set([...near, "outside"]), [NEARBY]: near };
    let pages = 0;
    for (let state = 0; state < 3 ** cells.length; state++) {
      const held = cells.map((cell, i) => ({ ...cell, has: Math.floor(state / 3 ** i) % 3 }));
      await giveStock(
        held.flatMap(({ has, finishes: each, ...cell }) =>
          has === 0 ? [] : each.map((finish) => ({ ...cell, finish, inStock: has === 2 })),
        ),
      );
      for (const [query, seen] of Object.entries(counted)) {
        const fullPage = await openCard(query);
        const { printings, shops: withFirst } = fullPage;
        const having = (printing: string) =>
          held.filter(
            (cell) => cell.has === 2 && cell.printing === printing && seen.has(cell.shop),
          );
        for (const { scryfallId, shopCount, listings } of printings) {
          const expected = having(scryfallId).map(({ shop }) => shop);
          expect(shopCount).toBe(expected.length);
          expect(new Set(listings.map(({ shop }) => shop))).toEqual(new Set(expected));
        }
        const compact = await openCard(`${query}${query ? "&" : ""}printingListings=none`);
        expect(compact).toEqual({
          ...fullPage,
          printings: printings.map((entry) => ({ ...entry, listings: [] })),
        });
        const inStock = printings.map(({ listings }) => listings.length > 0);
        expect(inStock).toEqual(inStock.toSorted((a, b) => Number(b) - Number(a)));
        expect(withFirst.map(({ slug }) => slug).toSorted()).toEqual(
          having(printings[0]!.scryfallId)
            .map(({ shop }) => shop)
            .toSorted(),
        );
        pages += 1;
      }
    }
    expect(pages).toBe(2 * 3 ** cells.length);
  }, 600_000);

  const everyLine = SHOPS.flatMap(({ slug: shop }) =>
    finishes.flatMap((finish) =>
      conditions.flatMap((condition) =>
        ["ja", "en", "de"].map((lang) => ({ shop, finish, condition, lang })),
      ),
    ),
  ).map((line, i) => ({
    ...line,
    // Moves on by one every three lines, so a price never goes with a language.
    price: [null, "0.01", "12.50"][(i + Math.floor(i / 3)) % 3],
    source: i % 4 === 0 ? "made-up" : "test",
  }));

  // A client can show one or the other.
  async function expectSameTwice(query: string, printings = PRINTINGS) {
    let same: CardFound["printings"][number]["listings"] = [];
    for (const printing of printings) {
      const card = await openCard(`${query}&printing=${printing}`);
      const entry = card.printings.find(({ scryfallId }) => scryfallId === printing)!;
      const fromShops = card.shops.flatMap(({ slug, lines }) =>
        lines.map(({ finish, condition, language, shopPrice, madeUp }) => ({
          shop: slug,
          finish,
          condition,
          language,
          shopPrice,
          ...(madeUp && { madeUp }),
        })),
      );
      expect(entry.listings).toEqual(fromShops);
      expect(entry.shopCount).toBe(card.shops.length);
      expect(entry.setSymbol).toBe(card.printing.setSymbol);
      expect(entry.setSymbol === null).toBe(printing === PRINTINGS[0]);
      same = entry.listings;
    }
    return same;
  }

  // Both lists sort by the same facts of one line, so the order of two lines never depends
  // on the others. One page with every kind of line at once settles each pair.
  it("are the same, in the same order, in the list of printings and under its shops", async () => {
    await giveStock(
      PRINTINGS.flatMap((printing) => everyLine.map((line) => ({ ...line, printing }))),
    );
    const perShop = finishes.length * conditions.length * 3;
    expect(await expectSameTwice("")).toHaveLength(4 * perShop);
    const nearby = await expectSameTwice(NEARBY);
    expect(nearby).toHaveLength(3 * perShop);
    expect([...new Set(nearby.map(({ shop }) => shop))]).toEqual(["spot-a", "spot-b", "further"]);
  });

  // Each of the 4,096 sets of listings over three shops, two finishes and two conditions.
  it.runIf(full)(
    "stay the same whichever of them are left",
    async () => {
      const some = everyLine.filter(
        ({ shop, finish, condition, lang }) =>
          ["spot-a", "spot-b", "further"].includes(shop) &&
          finish !== "etched" &&
          ["near_mint", "damaged"].includes(condition) &&
          lang === "ja",
      );
      expect(some).toHaveLength(12);
      for (let chosen = 0; chosen < 2 ** some.length; chosen++) {
        const left = some.filter((_line, i) => (chosen >> i) & 1);
        await giveStock(left.map((line) => ({ ...line, printing: PRINTINGS[0]! })));
        expect(await expectSameTwice(NEARBY, [PRINTINGS[0]!])).toHaveLength(left.length);
      }
    },
    600_000,
  );
});

describe("a shop price", () => {
  // Whole cents from 0.01 up (full: to 100,000.00) and next to each power of ten that the
  // column holds. docs/api/cards.md tells clients to take the point out to get whole cents.
  it("is text with two decimals whose digits are its whole cents", async () => {
    const [column] = await database.rows<{ type: string }>(sql`
      SELECT format_type(atttypid, atttypmod) AS type FROM pg_attribute
      WHERE attrelid = 'stock_line'::regclass AND attname = 'shop_price'`);
    expect(column).toEqual({ type: "numeric(10,2)" });
    const [found] = await database.rows<{ prices: number; wrong: number }>(sql`
      SELECT count(*)::int AS prices, count(*) FILTER (WHERE price !~ '^(0|[1-9][0-9]*)[.][0-9]{2}$'
        OR replace(price, '.', '')::bigint <> cents)::int AS wrong
      FROM (SELECT cents, (cents::numeric / 100)::numeric(10,2)::text AS price
        FROM generate_series(1, ${full ? 10_000_000 : 10_000}::int) AS cents) each`);
    expect(found).toEqual({ prices: full ? 10_000_000 : 10_000, wrong: 0 });

    const [printing] = PRINTINGS;
    const listing =
      RESPONSES["GET /api/cards/{cardKey}"][200].options[0].shape.printings.element.shape.listings
        .element;
    for (let power = 1n; power <= 10n ** 10n; power *= 10n) {
      for (const cents of [power - 1n, power, power + 1n]) {
        if (cents < 1n || cents >= 10n ** 10n) continue;
        await giveStock([{ shop: "spot-a", printing: printing!, price: moneyFromCents(cents) }]);
        const { listings } = (await openCard("")).printings[0]!;
        const { shopPrice } = listing.parse(listings[0]);
        expect(BigInt(shopPrice!.replace(".", ""))).toBe(cents);
      }
    }
  }, 300_000);
});
