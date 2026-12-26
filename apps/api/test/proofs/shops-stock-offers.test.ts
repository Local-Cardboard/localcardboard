import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { closeDbs, getDb } from "@/db/client";
import { connectForImport } from "@/db/import-client";
import { rows } from "@/db/query";
import { search } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import { type ShopStockLine, writeShopStock } from "@/db/stock";
import type { CardResponse } from "@/lib/contract";
import { everyBuiltListedValue } from "@/lib/search/words";
import { hasRealPostgres, resetScryfall, resetShops } from "../db";
import { withTestDatabase } from "../import-helpers";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import * as fixtures from "../search-fixtures";

// Claim: the price check a shop's price opens reads the same listings as the search that
// showed the price. It gives exactly the shop's in-stock listings that fit the search and
// share its lowest price, each with a link to its own printing, and it says the price is
// unchanged exactly when that price is the one shown.
// Stands for offerMatches and readOffer in src/db/card-offer.ts, pricedStockRows in
// src/db/stock.ts, and forgetOfferPlans in src/db/client.ts. offerMatches reads a condition
// over the card's own printings only, so a search word that compares cards would break the
// second test.
// Bounds: each test names its own. LCB_PROOFS=full widens them (about two minutes).

const database = withTestDatabase();
const full = process.env.LCB_PROOFS === "full";
const TIMEOUT = { timeout: 600_000 };
const shop = "test-downtown";
const cardKey = "4457ed35-7c10-48c8-9776-456485fdf070";

async function openOffer(card: string, params: Record<string, string>) {
  const request = new Request(`http://localhost/?${new URLSearchParams({ shop, ...params })}`);
  const { response } = await answerCard(database.db, request, { cardKey: card }, 20_000);
  const body = (await response.json()) as CardResponse;
  if (!body.ok || !body.offer)
    throw new Error(`${JSON.stringify(params)}: ${JSON.stringify(body)}`);
  return body.offer;
}

// Makes these the shop's whole stock. Each call's lines arrive after the last one's.
let arrivals = 0;
async function stock(lines: ShopStockLine[], slug = shop): Promise<void> {
  const arrivedAt = new Date(Date.UTC(2026, 10, 1) + ++arrivals * 1000);
  await writeShopStock(database.db, { shop: slug, source: "test", arrivedAt, lines });
}

const line = (scryfallId: string, changes: object = {}) =>
  ({
    scryfallId,
    finish: "nonfoil",
    condition: "near_mint",
    lang: "en",
    shopPrice: "1.00",
    quantity: 1,
    ...changes,
  }) as ShopStockLine;

// Lightning Bolt in two printings, another Bolt, and 6 cards in 4 printings each for the
// words that compare a card's own printings. Three of those are in two digital sets too. No
// artwork is on two cards: a price can then come from the other one, as docs/api/cards.md
// says.
const bolts = [
  syntheticPrinting(1, { finishes: ["nonfoil", "foil"] }),
  syntheticPrinting(2, { finishes: ["nonfoil", "foil"] }),
  syntheticPrinting(3, { oracle_id: syntheticId(3), name: "Another Bolt" }),
];
const manyBolt = (n: number, card: number, changes: object) =>
  syntheticPrinting(n, {
    ...{ oracle_id: syntheticId(900 + card), name: `Many Bolt ${card}` },
    ...changes,
  });
const manyBolts = Array.from({ length: 24 }, (_, i) =>
  manyBolt(800 + i, i % 6, {
    ...{ set: ["m10", "m11", "lea", "2x2"][i % 4], released_at: `${2000 + ((i * 7) % 24)}-01-01` },
    ...{ illustration_id: syntheticId(700 + (i % 6) * 10 + (i % 4)), reprint: i % 4 > 0 },
    ...{ rarity: i % 5 ? "common" : "rare", frame: i % 3 ? "2015" : "1997" },
    ...{ finishes: i % 2 ? ["nonfoil", "foil"] : ["foil"] },
  }),
);
const digital = Array.from({ length: 6 }, (_, i) =>
  manyBolt(850 + i, i % 3, {
    ...{ digital: true, games: ["arena"], set: i < 3 ? "ana" : "anb" },
    ...{ set_id: syntheticId(i < 3 ? 621 : 622), illustration_id: syntheticId(770 + i) },
  }),
);
const realLines = full
  ? [
      ...[fixtures.searchLines, fixtures.lookLines, fixtures.setsLines, fixtures.criteriaLines],
      ...[fixtures.layoutLines, fixtures.typeRuleLines, fixtures.promoKindLines],
      ...[fixtures.defaultLines, fixtures.extrasLines],
    ].flat()
  : fixtures.searchLines;
const idOf = (text: string) => (JSON.parse(text) as { id: string }).id;
// Some printings are in more than one of the lists.
const byId = new Map([...realLines, ...manyBolts].map((text) => [idOf(text), text]));

beforeAll(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, fixtures.testShops);
  await fixtures.loadSets(database, fixtures.setListLines);
  await fixtures.loadPrintings(database, [...bolts, ...byId.values()], { digital });
  await fixtures.loadPrices(
    database,
    [...byId].flatMap(([scryfallId, text], i) => {
      const { finishes } = JSON.parse(text) as { finishes: string[] };
      return i % 3 && finishes.includes("nonfoil")
        ? [{ scryfallId, finish: "nonfoil" as const, price: `${(i * 3) % 17}.25` }]
        : [];
    }),
  );
  await stock([line(syntheticId(1), { shopPrice: "0.10" })], "test-midtown");
});

describe("the listings behind a shop's price", () => {
  it("are the ones that fit the search at its lowest price", TIMEOUT, async () => {
    // 4 listings of the card, each left out, sold out, with no price or at one of 2 prices
    // (2 of them with no price or a price unless in full), beside a cheaper listing of
    // another card and one at another shop.
    const states = [
      { shopPrice: null },
      { shopPrice: "1.00" },
      { shopPrice: "10.00" },
      ...(full ? [null, { quantity: 0 }] : []),
    ];
    const listings = [
      line(syntheticId(1)),
      line(syntheticId(2), { finish: "foil" }),
      ...(full
        ? [
            line(syntheticId(2), { condition: "damaged" }),
            line(syntheticId(1), { finish: "foil", lang: "ja" }),
          ]
        : []),
    ];
    let cases = 0;
    for (let n = 0; n < states.length ** listings.length; n++) {
      const chosen = listings.flatMap((listing, i) => {
        const state = states[Math.floor(n / states.length ** i) % states.length];
        return state ? [{ ...listing, ...state } as ShopStockLine] : [];
      });
      await stock([line(syntheticId(3), { shopPrice: "0.50" }), ...chosen]);
      for (const q of ["bolt", "bolt is:foil"]) {
        cases++;
        const fitting = chosen.filter(
          (l) =>
            l.shopPrice && "quantity" in l && l.quantity && (q === "bolt" || l.finish === "foil"),
        );
        const lowest = fitting.some((l) => l.shopPrice === "1.00") ? "1.00" : "10.00";
        const wanted = fitting.filter((l) => l.shopPrice === lowest);
        const offer = await openOffer(cardKey, { printing: syntheticId(1), q, price: "1.00" });
        const key = (l: { scryfallId: string; finish: string; condition: string }) =>
          `${l.scryfallId} ${l.finish} ${l.condition}`;
        const said = JSON.stringify({ chosen, q });
        expect(offer.matches.map(key).toSorted(), said).toEqual(wanted.map(key).toSorted());
        expect(offer.currentPrice, said).toBe(wanted.length ? lowest : null);
        const shown = lowest === "1.00" ? "unchanged" : "changed";
        expect(offer.status, said).toBe(wanted.length ? shown : "unavailable");
        for (const match of offer.matches) {
          expect(match.goPath).toBe(`/api/go?shop=${shop}&from=card&printing=${match.scryfallId}`);
        }
      }
    }
    expect(cases).toBe(full ? 1250 : 18);
  });
});

describe("a shop's price in the results", () => {
  it("is the one its price check finds, for every kind of search", TIMEOUT, async () => {
    // Words that compare a card's printings, paper and digital, and the choices of result.
    // In full, more words with a value of their own and every listed value the search has.
    const searches = [
      "prints>4",
      "sets>2 paperprints=4",
      "cheapest:usd",
      "-new:rarity",
      "shopprice>8 is:foil",
      "many unique:prints",
      "many unique:art",
    ];
    if (full) {
      searches.push(
        ...["prints>1", "prints=6", "-prints<5", "sets>1", "-cheapest:usd", "new:art", "in:arena"],
        ...["in:m11", "-in:lea", "e:m10 -is:reprint", "year>2010", "usd<5", "shopprice<4"],
        ...["o:damage", "is:firstprint", "-is:unique", "c:r or t:land", "name:/bolt [0-3]/"],
        ...["shop:downtown", "bolt include:extras", "bolt prefer:oldest", "bolt prefer:usd-high"],
        ...everyBuiltListedValue(),
      );
    }
    await stock(
      [...byId.keys()].flatMap((id, i) => [
        ...(i % 4 ? [line(id, { shopPrice: `${(i * 7) % 11}.50` })] : []),
        ...(i % 3 ? [line(id, { finish: "foil", shopPrice: `${(i * 5) % 13}.50` })] : []),
      ]),
    );
    const wrong: string[] = [];
    let prices = 0;
    for (const text of searches) {
      const result = await search(database.db, { text, pageSize: 60 });
      if (!result.ok) {
        expect(["all-ignored", "empty"], text).toContain(result.refusal);
        continue;
      }
      for (const { cardKey: found, printing, shops } of result.cards.slice(0, full ? 60 : 2)) {
        for (const { slug, lowestShopPrice } of shops) {
          if (lowestShopPrice === null) continue;
          prices++;
          const quote = { printing: printing.scryfallId, q: text, price: lowestShopPrice };
          const offer = await openOffer(found, { ...quote, shop: slug });
          if (offer.status !== "unchanged") {
            wrong.push(`${text}: ${lowestShopPrice} for ${found}, then ${offer.currentPrice}`);
          }
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(prices).toBeGreaterThan(full ? 3_000 : 10);
  });
});

describe("the price checks a connection has prepared", () => {
  afterAll(() => closeDbs());

  it.runIf(hasRealPostgres)("are forgotten with it, before the next one reads", async () => {
    await stock([line(syntheticId(1))]);
    const cards = getDb("cards");
    const check = async () => {
      const query = { shop, printing: syntheticId(1), q: "bolt", price: "1.00" };
      const request = new Request(`http://localhost/?${new URLSearchParams(query)}`);
      const { response } = await answerCard(cards, request, { cardKey }, 20_000);
      expect(await response.json()).toMatchObject({ offer: { status: "unchanged" } });
    };
    const session = async () => {
      const [found] = await rows<{ pid: number; prepared: number }>(
        cards,
        sql`SELECT pg_backend_pid() AS pid, (SELECT count(*)::int FROM pg_prepared_statements
          WHERE strpos(statement, ${"row_to_json(card_page)"}) > 0) AS prepared`,
      );
      return found!;
    };
    const drop = (pid: number) => database.rows(sql`SELECT pg_terminate_backend(${pid}::int)`);

    // The second of two checks in a row is prepared. One after a drop is the first again.
    await check();
    await check();
    const first = await session();
    expect(first.prepared).toBe(1);
    await drop(first.pid);
    await check();
    const second = await session();
    expect(second).toEqual({ pid: expect.any(Number), prepared: 0 });
    expect(second.pid).not.toBe(first.pid);

    // The same when it drops in the middle of a check, which then tries again.
    await check();
    expect((await session()).prepared).toBe(1);
    await connectForImport()
      .withSession((other) =>
        other.transaction(async (tx) => {
          await tx.execute(sql`LOCK TABLE stock_line IN ACCESS EXCLUSIVE MODE`);
          const waiting = check();
          const blocked = sql`SELECT FROM pg_stat_activity
          WHERE pid = ${second.pid} AND wait_event_type = 'Lock'`;
          await expect.poll(() => rows(tx, blocked), { timeout: 10_000 }).toHaveLength(1);
          await tx.execute(sql`SELECT pg_terminate_backend(${second.pid}::int)`);
          return { waiting };
        }),
      )
      .then(({ waiting }) => waiting);
    const third = await session();
    expect(third).toEqual({ pid: expect.any(Number), prepared: 0 });
    expect(third.pid).not.toBe(second.pid);
  });
});
