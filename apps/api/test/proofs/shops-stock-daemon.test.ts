import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { search } from "@/db/search/engine";
import { finishes } from "@/db/schema";
import { loadShops } from "@/db/shops";
import { type ShopStockLine, writeShopStock } from "@/db/stock";
import type { CardResponse, StockCoverage } from "@/lib/contract";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import { testShop } from "../fixtures";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import {
  closeDaemonDatabase,
  daemonTestGate,
  type RunningDaemon,
  startSearchDaemon,
  verified,
} from "../search-daemon-fixture";
import { importSnapshot, suggestSetLines } from "../search-fixtures";

// Claim: the search daemon counts the same shops as Postgres and the card page, finds a
// shop by the same parts of its name, and every listing it reads belongs to a shop and a
// finish it knows.
// Stands for snapshotShopsQuery and snapshotStockLinesQuery (src/db/stock.ts), the coverage
// in src/db/search/daemon-search.ts, src/db/search/engine.ts and src/db/card-page.ts, and
// finish_bit and the shop lookup in searchd/src/stock.rs.
// Bounds: 16 shops a mile apart in a line, two for each mix of listed or not and what stock
// was sent, seen from 28 places along the line and with no place (from 6 of them unless
// LCB_PROOFS=full).

const gate = daemonTestGate("test/proofs/shops-stock-daemon.test.ts");
const cardKey = "4457ed35-7c10-48c8-9776-456485fdf070";
const printing = syntheticId(1);
const arrivedAt = new Date("2026-03-10T10:00:00Z");
const PRICES = { nonfoil: "1.00", foil: "2.50", etched: "4.00" };

const listings = (quantity: number) =>
  finishes.map((finish) => ({
    scryfallId: printing,
    finish,
    condition: "near_mint",
    lang: "en",
    shopPrice: PRICES[finish],
    quantity,
  })) as ShopStockLine[];
// What a shop can have sent: nothing yet, an empty list, only sold-out listings, or stock.
const SENT = { unsent: null, empty: [], "sold out": listings(0), "in stock": listings(1) };
type Sent = keyof typeof SENT;

// The ends of the line hold only shops of one kind, so a place past an end sees each status.
const line: { listed: boolean; sent: Sent }[] = [
  { listed: false, sent: "empty" },
  { listed: true, sent: "unsent" },
  { listed: false, sent: "in stock" },
  { listed: true, sent: "unsent" },
  { listed: true, sent: "sold out" },
  { listed: false, sent: "unsent" },
  { listed: true, sent: "in stock" },
  { listed: false, sent: "sold out" },
  { listed: true, sent: "empty" },
  { listed: false, sent: "in stock" },
  { listed: false, sent: "unsent" },
  { listed: true, sent: "sold out" },
  { listed: false, sent: "empty" },
  { listed: true, sent: "empty" },
  { listed: false, sent: "sold out" },
  { listed: true, sent: "in stock" },
];
// The two that sell the printing have the letters JavaScript lowers in its own way.
const NAMES = new Map([
  [6, "ΟΔΟΣΑ İstanbul"],
  [15, "ΟΔΟΣ Éclair"],
]);
const shops = line.map((shop, mile) => ({
  ...shop,
  mile,
  slug: `test-${(mile * 7) % 16}`,
  name: NAMES.get(mile) ?? `Test Shop ${mile}`,
}));
const latAt = (mile: number) => 36 + mile / 69;

const MILES = 5;
// Half a mile off, so no shop is at the edge of an area.
const full = process.env.LCB_PROOFS === "full";
const TIMEOUT = { timeout: 600_000 };
const places = Array.from({ length: 28 }, (_, i) => i - 6.5).filter((_, i) => full || i % 5 === 0);
const shopsFrom = (place: number | null) =>
  shops
    .filter(({ mile }) => place === null || Math.abs(mile - place) < MILES)
    .toSorted((a, b) => (place === null ? 0 : Math.abs(a.mile - place) - Math.abs(b.mile - place)));
const areaAt = (place: number | null) =>
  place === null ? undefined : { place: { lat: latAt(place), lng: -96 }, miles: MILES };

function coverageFrom(place: number | null): StockCoverage {
  const counted = shopsFrom(place).filter(({ listed }) => listed);
  const sent = counted.filter((shop) => shop.sent !== "unsent").length;
  const status =
    counted.length === 0
      ? "no-shops"
      : sent === 0
        ? "unknown"
        : sent < counted.length
          ? "partial"
          : "all-reported";
  return { status, countedShops: counted.length, shopsWithArrivals: sent };
}

describe.skipIf(gate.skip)("the search daemon's shops and stock", () => {
  let database: TestDatabase;
  let running: RunningDaemon | undefined;
  beforeAll(async () => {
    database = await openTestDatabase();
    await resetShops(database);
    await resetScryfall(database);
    const lines = [syntheticPrinting(1, { finishes: [...finishes] })];
    await importSnapshot(database, { sets: suggestSetLines, printings: lines });
    const entries = shops.map(({ slug, name, listed, mile }) =>
      testShop(slug, { name, listed, location: { lat: latAt(mile), lng: -96, source: "manual" } }),
    );
    await loadShops(database.db, entries);
    for (const { slug, sent } of shops) {
      const lines = SENT[sent];
      if (lines)
        await writeShopStock(database.db, { shop: slug, source: "test", arrivedAt, lines });
    }
    running = await startSearchDaemon(gate.requireBinary(), "lcb-stock-proof-");
    await verified(database, running.checkedGeneration());
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await running?.stop();
    await closeDaemonDatabase(database);
  });

  // The daemon has to answer here: with the fallback off, Postgres can't stand in for it.
  async function searchBoth(request: Parameters<typeof search>[1]) {
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    vi.stubEnv("LCB_SEARCH_SOCKET", running!.socket);
    const daemon = await search(database.db, request);
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    const postgres = await search(database.db, request);
    if (!daemon.ok || !postgres.ok) throw new Error("a search was refused");
    return { daemon, postgres };
  }

  it("are counted as Postgres and the card page count them, from any place", async () => {
    const statuses = new Set<string>();
    for (const place of [null, ...places]) {
      const area = areaAt(place);
      const coverage = coverageFrom(place);
      const { daemon, postgres } = await searchBoth({ text: "bolt", area });
      const query = new URLSearchParams(
        area && { place: `${area.place.lat},${area.place.lng}`, miles: String(MILES) },
      );
      const { response } = await answerCard(
        database.db,
        new Request(`http://localhost/?${query}`),
        { cardKey },
      );
      const page = (await response.json()) as CardResponse;
      const at = `place ${place}`;
      expect(daemon.coverage, at).toEqual(coverage);
      expect(postgres.coverage, at).toEqual(coverage);
      expect(page, at).toMatchObject({ ok: true, coverage });
      statuses.add(coverage.status);
    }
    expect([...statuses].toSorted()).toEqual(["all-reported", "no-shops", "partial", "unknown"]);
  });

  it("give each listing to its own shop and finish", async () => {
    for (const [i, finish] of finishes.entries()) {
      // A normal run looks from one place for each finish.
      for (const place of full ? [null, ...places] : [places[2 + i]!]) {
        const area = areaAt(place);
        const selling = shopsFrom(place).filter(
          ({ listed, sent }) => listed && sent === "in stock",
        );
        const { daemon, postgres } = await searchBoth({ text: `bolt is:${finish}`, area });
        const wanted = selling.map(({ slug }) => [slug, PRICES[finish]]).toSorted();
        for (const { cards } of [daemon, postgres]) {
          const found = (cards[0]?.shops ?? []).map((shop) => [shop.slug, shop.lowestShopPrice]);
          expect(found.toSorted(), `is:${finish} from ${place}`).toEqual(wanted);
        }
      }
    }
  });

  it("are found by every part of their name, as Postgres finds them", TIMEOUT, async () => {
    // One part in seven unless in full.
    let tried = 0;
    for (const [mile, name] of NAMES) {
      const { slug } = shops[mile]!;
      const parts = Array.from(name, (_, from) =>
        Array.from(name.slice(from), (_, length) => name.slice(from, from + length + 1)),
      ).flat();
      for (const part of parts.filter((part, i) => part.trim() && (full || i % 7 === 0))) {
        // JavaScript's own small İ holds a dot that nobody types.
        for (const typed of new Set([part, part.replace("İ", "i").toLowerCase()])) {
          const { daemon, postgres } = await searchBoth({ text: `bolt shop:"${typed}"` });
          const [found, wanted] = [daemon, postgres].map(({ cards }) =>
            (cards[0]?.shops ?? []).map((shop) => shop.slug),
          );
          expect(found, typed).toEqual(wanted);
          expect(found, typed).toContain(slug);
          tried++;
        }
      }
    }
    expect(tried).toBe(full ? 295 : 44);
  });

  it("can't include a listing with no shop, or with a finish it doesn't know", async () => {
    const id = sql`(SELECT max(id) FROM shop)`;
    const store = (shopId: typeof id, finish: string) =>
      database.rows(sql`INSERT INTO stock_line
        (shop_id, scryfall_id, finish, condition, lang, shop_price, quantity, in_stock, source,
          updated_at)
        VALUES (${shopId}, ${printing}, ${finish}, 'damaged', 'en', 1, 1, true, 'test', ${arrivedAt.toISOString()})`);
    const refusal = (code: string) => ({ cause: expect.objectContaining({ code }) });
    const [NO_SUCH_ROW, CHECK_FAILED] = ["23503", "23514"];
    await expect(store(sql`${id} + 1`, "foil")).rejects.toMatchObject(refusal(NO_SUCH_ROW));
    await expect(store(id, "glossy")).rejects.toMatchObject(refusal(CHECK_FAILED));
    const drop = database.rows(sql`DELETE FROM shop WHERE id = ${id}`);
    await expect(drop).rejects.toMatchObject(refusal(NO_SUCH_ROW));
  });
});
