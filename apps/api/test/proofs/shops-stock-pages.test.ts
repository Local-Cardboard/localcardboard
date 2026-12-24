import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { cardDetails, printingImages, type StoredPrinting } from "@/db/card-details";
import { cardPrinting } from "@/db/schema";
import { search } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import { printingImagesJson } from "@/db/shown-printings";
import { type ShopStockLine, writeShopStock } from "@/db/stock";
import type { CardImage, CardResponse } from "@/lib/contract";
import { checkDeck } from "@/lib/deck/check";
import { processPrintingLine } from "@/lib/scryfall/printings";
import { resetScryfall, resetShops } from "../db";
import { testShop } from "../fixtures";
import { withTestDatabase } from "../import-helpers";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { loadPrintings, testArea } from "../search-fixtures";

// Claim: from any stock, the card page, the search results and the deck check agree on
// which shops count, which have sent stock and which have a printing. The printings come
// in one order, each once, whatever the page size. A deck check cut short keeps whole
// shops. Both readers of a stored printing find the same pictures.
// Stands for readCardPage in src/db/card-page.ts, stockCoverageCounts and cardsStockJson
// in src/db/stock.ts, shopsBefore in src/lib/deck/check.ts, printingImagesJson in
// src/db/shown-printings.ts and printingImages in src/db/card-details.ts.
// Bounds: each test names its own. LCB_PROOFS=full widens them (about a minute). The stocks
// are of one set of three printings. Two of them are alike in all but their IDs, and the
// ID is the last thing printings are ordered by.

const database = withTestDatabase();
const full = process.env.LCB_PROOFS === "full";
const TIMEOUT = { timeout: 600_000 };

const cardKey = "4457ed35-7c10-48c8-9776-456485fdf070";
// Three printings of Lightning Bolt: the newest, then two that only their IDs order.
const printings = [1, 2, 3].map(syntheticId);
const [, A, B] = printings as [string, string, string];

// Slug order and distance order differ. "far" is outside the area.
const at = (slug: string, lat: number, lng: number, listed = true) =>
  testShop(slug, { listed, location: { lat, lng, source: "manual" } });
const shops = [
  at("z-near", 36.1539, -95.9808),
  at("m-mid", 36.0742, -95.9839),
  at("a-far", 35.4676, -97.5164),
  at("b-unlisted", 36.154, -95.9928, false),
];
const COUNTED = {
  everywhere: ["a-far", "m-mid", "z-near"],
  nearby: ["z-near", "m-mid"],
};
const AREA = { everywhere: undefined, nearby: testArea };
const QUERY = { everywhere: "", nearby: "place=36.154,-95.9928&miles=10" };
type Where = keyof typeof COUNTED;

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

// What a shop can have sent: nothing yet, or a list with some of two printings in stock,
// one of them in two finishes.
const UNSENT = null;
const NONE = [line(A, { quantity: 0 })];
const LISTS_A = [line(A), line(A, { finish: "foil" }), line(B, { quantity: 0 })];
const LISTS_B = [line(B)];
const sent = [UNSENT, NONE, LISTS_A, LISTS_B, [...LISTS_A.slice(0, 2), line(B)]];
type Sent = ShopStockLine[] | null;

const arrivedAt = new Date("2026-11-01T10:00:00Z");
async function stockShops(stock: Record<string, Sent>): Promise<void> {
  // Quicker than truncating.
  await database.rows(sql`WITH lines AS (DELETE FROM stock_line),
      dropped AS (DELETE FROM dropped_stock_line) DELETE FROM stock_arrival`);
  for (const [shop, lines] of Object.entries(stock)) {
    if (lines) await writeShopStock(database.db, { shop, source: "test", arrivedAt, lines });
  }
}
const has = (list: Sent | undefined, printing: string) =>
  Boolean(list?.some((l) => l.scryfallId === printing && "quantity" in l && l.quantity > 0));

function everyStock(choices: Record<string, Sent[]>): Record<string, Sent>[] {
  return Object.entries(choices).reduce<Record<string, Sent>[]>(
    (all, [shop, lists]) =>
      all.flatMap((stock) => lists.map((list) => ({ ...stock, [shop]: list }))),
    [{}],
  );
}

beforeAll(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, shops);
  const alike = { released_at: "2020-01-01", collector_number: "1" };
  await loadPrintings(
    database,
    // Stored in another order than the pages list them.
    [
      { n: 3, ...alike },
      { n: 1, released_at: "2024-01-01" },
      { n: 2, ...alike },
    ].map(({ n, ...changes }) =>
      syntheticPrinting(n, { ...changes, finishes: ["nonfoil", "foil"] }),
    ),
  );
});

async function page(where: Where, query: Record<string, string> = {}) {
  const params = new URLSearchParams(query);
  const request = new Request(`http://localhost/?${QUERY[where]}&${params}`);
  const { response } = await answerCard(database.db, request, { cardKey });
  const body = (await response.json()) as CardResponse;
  if (!body.ok) throw new Error(`${body.refusal}: ${body.message}`);
  return body;
}

describe("a card's page, from any stock", () => {
  // Each of 3 listed shops in each of 5 ways, with an unlisted one in 2: 250 stocks, with
  // and without an area. A normal run takes 4 of them.
  const [notSent, none, a, b, both] = sent as [Sent, Sent, Sent, Sent, Sent];
  const stocks = full
    ? everyStock({ "z-near": sent, "m-mid": sent, "a-far": sent, "b-unlisted": [notSent, both] })
    : [
        { "z-near": notSent, "m-mid": notSent, "a-far": none, "b-unlisted": both },
        { "z-near": a, "m-mid": b, "a-far": notSent, "b-unlisted": both },
        { "z-near": both, "m-mid": none, "a-far": a, "b-unlisted": both },
        { "z-near": none, "m-mid": both, "a-far": both, "b-unlisted": notSent },
      ];

  it(
    "lists the shops with the chosen printing, each printing once, and the search's coverage",
    TIMEOUT,
    async () => {
      for (const stock of stocks) {
        await stockShops(stock);
        for (const where of ["everywhere", "nearby"] as const) {
          const counted = COUNTED[where];
          const withCopies = (printing: string) =>
            counted.filter((shop) => has(stock[shop], printing));
          // Printings a counted shop has come first, then the newest.
          const order = printings.toSorted(
            (x, y) => Number(!withCopies(x).length) - Number(!withCopies(y).length),
          );

          const whole = await page(where);
          const said = JSON.stringify(stock);
          expect(whole.printing.scryfallId, said).toBe(order[0]);
          expect(
            whole.printings.map((p) => p.scryfallId),
            said,
          ).toEqual(order);
          expect(
            whole.printings.map((p) => p.shopCount),
            said,
          ).toEqual(order.map((printing) => withCopies(printing).length));
          for (const printing of printings) {
            const chosen = await page(where, { printing });
            expect(chosen.printing.scryfallId).toBe(printing);
            expect(
              chosen.shops.map((shop) => shop.slug),
              said,
            ).toEqual(withCopies(printing));
          }

          for (const pageSize of ["1", "2"]) {
            const listed: string[] = [];
            for (let cursor: string | null | undefined; cursor !== null;) {
              const next = await page(where, { pageSize, ...(cursor && { cursor }) });
              listed.push(...next.printings.map((p) => p.scryfallId));
              cursor = next.nextCursor;
            }
            expect(listed, said).toEqual(order);
          }

          // At least one shop is counted everywhere here.
          const reported = counted.filter((shop) => stock[shop]).length;
          const status =
            reported === counted.length ? "all-reported" : reported ? "partial" : "unknown";
          expect(whole.coverage, said).toEqual({
            status,
            countedShops: counted.length,
            shopsWithArrivals: reported,
          });
          const found = await search(database.db, { text: "bolt", area: AREA[where] });
          expect(found.ok && found.coverage, said).toEqual(whole.coverage);
        }
      }
      expect(stocks).toHaveLength(full ? 250 : 4);
    },
  );
});

describe("a deck check cut short", () => {
  it(
    "keeps every listing of the shops before the one it stopped in, and no other",
    TIMEOUT,
    async () => {
      // 0 to 3 listings of the deck at each of 3 shops, cut at every length.
      const lists = [
        [],
        [line(A)],
        [line(A), line(B)],
        [line(A), line(A, { finish: "foil" }), line(B)],
      ];
      const stocks = everyStock({
        "z-near": full ? lists : [lists[0]!, lists[3]!],
        "m-mid": full ? lists : [lists[1]!],
        "a-far": full ? lists : [lists[0]!, lists[2]!],
        "b-unlisted": [lists[3]!],
      });
      const entries = [{ section: "main" as const, quantity: 9, name: "Lightning Bolt" }];
      const deck = { source: { kind: "paste" as const }, entries, leftOut: [] };
      for (const stock of stocks) {
        await stockShops(stock);
        for (const where of full
          ? (["everywhere", "nearby"] as const)
          : (["everywhere"] as const)) {
          const listings = COUNTED[where].map((shop) => ({ shop, held: stock[shop]!.length }));
          const total = listings.reduce((sum, { held }) => sum + held, 0);
          for (let most = 0; most <= total + 1; most++) {
            // The shops whose listings all come within the first `most`. When there are more,
            // the shop holding the next one is where the check stopped.
            let before = 0;
            let reached = listings;
            for (const [i, { held }] of listings.entries()) {
              if (before <= most && before + held > most) reached = listings.slice(0, i);
              before += held;
            }
            const checked = await checkDeck(database.db, deck, {
              area: AREA[where],
              mostStockLines: most,
            });
            if (!checked.ok) throw new Error(checked.refusal);
            const found = checked.cover.shops.map(({ shop, covered }) => ({
              shop: shop.slug,
              held: covered,
            }));
            expect(new Set(found), JSON.stringify({ listings, most })).toEqual(new Set(reached));
            expect(checked.shopsLeftOut).toBe(listings.length - reached.length);
          }
        }
      }
      expect(stocks).toHaveLength(full ? 64 : 4);
    },
  );
});

describe("a printing's pictures", () => {
  const uris = (side: string) => ({
    thumb: `https://cards.scryfall.io/thumb/${side}.webp`,
    grid: `https://cards.scryfall.io/grid/${side}.webp`,
    display: `https://cards.scryfall.io/display/${side}.webp`,
  });

  it("are the same in the results and on the card page, each on its own face", async () => {
    // The whole card's picture left out, null or given, with up to 5 faces (2 unless in
    // full), each the same way.
    const pictures = [{}, { image_uris: null }, "given"] as const;
    const picture = (choice: (typeof pictures)[number], side: string) =>
      choice === "given" ? { image_uris: uris(side) } : choice;
    let faces: object[][] = [[]];
    const everyFaces: object[][] = [];
    for (let n = 0; n < (full ? 5 : 2); n++) {
      faces = faces.flatMap((before) =>
        pictures.map((choice) => [
          ...before,
          { name: `Side ${n}`, oracle_text: "", ...picture(choice, `side-${n}`) },
        ]),
      );
      everyFaces.push(...faces);
    }
    const stored = [undefined, ...everyFaces].flatMap((card_faces) =>
      pictures.map((choice) => ({ card_faces, ...picture(choice, "whole") })),
    );
    await loadPrintings(
      database,
      stored.map((changes, i) =>
        syntheticPrinting(1000 + i, {
          oracle_id: syntheticId(999),
          image_uris: undefined,
          ...changes,
        }),
      ),
    );
    try {
      const found = await database.rows<{ data: StoredPrinting; images: CardImage[] | null }>(
        sql`SELECT data, ${printingImagesJson} AS images FROM ${cardPrinting}
          WHERE oracle_id = ${syntheticId(999)}`,
      );
      expect(found).toHaveLength(stored.length);
      for (const { data, images } of found) {
        expect(printingImages(data)).toEqual(images ?? []);
        const row = {
          scryfall_id: data.id,
          oracle_id: null,
          card_key: "",
          type_line: "",
          set_id: null,
          data,
        };
        const shared = Boolean(data.image_uris);
        const { faces: sides } = cardDetails(row, {});
        expect(sides.map((side) => side.image?.urls.grid ?? null)).toEqual(
          (data.card_faces ?? []).map((part, i) => {
            if (shared) return uris("whole").grid;
            return part.image_uris ? uris(`side-${i}`).grid : null;
          }),
        );
      }
    } finally {
      await database.rows(sql`DELETE FROM card_printing WHERE oracle_id = ${syntheticId(999)}`);
    }
  });

  it("are refused by the import unless all three sizes are given", () => {
    const sizes = Object.entries(uris("whole"));
    for (let given = 0; given < 7; given++) {
      const image_uris = Object.fromEntries(sizes.filter((_, i) => given & (1 << i)));
      const front = { name: "Front", oracle_text: "", image_uris };
      for (const changes of [{ image_uris }, { card_faces: [front, { ...front }] }]) {
        expect(processPrintingLine(syntheticPrinting(1, changes), 1).kind).not.toBe("printing");
      }
    }
  });
});
