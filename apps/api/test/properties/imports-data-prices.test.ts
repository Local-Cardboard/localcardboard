import { eq, sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectForImport } from "@/db/import-client";
import { importRun } from "@/db/schema";
import type { ImportDb } from "@/db/staging";
import { createHttpClient } from "@/lib/http-client";
import { MtgjsonTally, readIdentifiers, readPrices } from "@/lib/mtgjson/csv";
import { importPrices } from "@/lib/mtgjson/import";
import { importScryfall } from "@/lib/scryfall/import";
import { hasRealPostgres, resetScryfall } from "../db";
import { withTestDatabase } from "../import-helpers";
import {
  cardIdentifierLines,
  fakeMtgjson,
  FIXTURE_DATE,
  gzFile,
  identifierRow,
  priceLines,
  priceRow,
} from "../mtgjson-fixtures";
import { fakeScryfall, syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { loadPrintings } from "../search-fixtures";
import { watchingSave } from "./imports-data-helpers";
import { runs } from "./runs";

// MTGJSON's price file and its ID lists, with IDs listed twice, prices that link to nothing
// and rows holding any text. Every price in the file ends up stored, listed as odd, or
// counted as linked to no printing.

const database = withTestDatabase();

const FINISHES = ["nonfoil", "foil", "etched"] as const;
type Finish = (typeof FINISHES)[number];
const MTGJSON_FINISH = { nonfoil: "normal", foil: "foil", etched: "etched" } as const;

// The printings stored, with the finishes each comes in, and two we don't hold.
const HELD: Finish[][] = [["nonfoil", "foil"], ["nonfoil"], ["nonfoil", "foil", "etched"]];
const NOT_HELD = 2;
const printingId = (n: number) => syntheticId(n + 1);
const heldLine = (n: number, finishes: readonly Finish[]) => syntheticPrinting(n + 1, { finishes });
const mtgjsonId = (n: number) => `${n.toString(16).padStart(8, "0")}-aaaa-5aaa-8aaa-aaaaaaaaaaaa`;

async function storeHeld() {
  await resetScryfall(database);
  await loadPrintings(
    database,
    HELD.map((finishes, n) => heldLine(n, finishes)),
  );
}
beforeAll(storeHeld);
afterAll(() => resetScryfall(database));

interface Listing {
  id: number;
  printing: number;
  list: "cardIdentifiers" | "tokenIdentifiers";
}
interface Price {
  id: number;
  finish: Finish;
  price: string;
}

function run(
  listings: Listing[],
  prices: Price[],
  { db = database.db, allowMissing = true }: { db?: ImportDb; allowMissing?: boolean } = {},
) {
  const listed = (list: Listing["list"]) => [
    cardIdentifierLines[0]!,
    ...listings
      .filter((each) => each.list === list)
      .map((each) =>
        identifierRow({ uuid: mtgjsonId(each.id), scryfallId: printingId(each.printing) }),
      ),
  ];
  const fake = fakeMtgjson({
    prices: [
      priceLines[0]!,
      ...prices.map(({ id, finish, price }) =>
        priceRow({ uuid: mtgjsonId(id), finish: MTGJSON_FINISH[finish], price }),
      ),
    ],
    cardIdentifiers: listed("cardIdentifiers"),
    tokenIdentifiers: listed("tokenIdentifiers"),
  });
  const client = createHttpClient({ fetch: fake.fetch, sleep: async () => {} });
  return importPrices({ db, client, allowMissing });
}

const EARLIER = "2026-10-27";
type Held = { price: string; date: string };
type Prices = Map<string, Held>;
const keyOf = (printing: number, finish: Finish) => `${printingId(printing)} ${finish}`;

async function store(prices: Prices, lastRun?: number) {
  await database.rows(sql`TRUNCATE card_price`);
  await database.rows(sql`DELETE FROM import_run WHERE source = 'mtgjson'`);
  for (const [key, { price, date }] of prices) {
    const [printing, finish] = key.split(" ");
    await database.rows(sql`
      INSERT INTO card_price (scryfall_id, provider, finish, price, currency, price_date)
      VALUES (${printing}, 'tcgplayer', ${finish}, ${price}, 'USD', ${date})`);
  }
  if (lastRun === undefined) return;
  await database.db.insert(importRun).values({
    source: "mtgjson",
    status: "succeeded",
    startedAt: new Date(EARLIER),
    finishedAt: new Date(EARLIER),
    fileUpdatedAt: new Date(EARLIER),
    counts: { tcgplayerRows: lastRun },
  });
}

async function storedPrices(): Promise<Prices> {
  const stored = await database.rows<{ key: string } & Held>(sql`
    SELECT scryfall_id || ' ' || finish AS key, price::text, price_date::text AS date
    FROM card_price`);
  return new Map(stored.map(({ key, price, date }) => [key, { price, date }]));
}
const inOrder = (prices: Prices) => [...prices].sort(([a], [b]) => (a < b ? -1 : 1));

// What a night's file does to the prices stored, one price row at a time.
function nightOf(before: Prices, listings: Listing[], prices: Price[]) {
  const namedBy = (id: number) =>
    new Set(listings.filter((each) => each.id === id).map((each) => each.printing));
  const groups = new Map<string, { onPrinting: boolean; prices: Set<string> }>();
  const withheld = new Set<string>();
  let odd = 0;
  let linkedToNone = 0;
  for (const { id, finish, price } of prices) {
    const printings = [...namedBy(id)];
    if (printings.length > 1) {
      odd += 1;
      for (const printing of printings) withheld.add(keyOf(printing, finish));
      continue;
    }
    const [printing] = printings;
    const finishes = printing === undefined ? undefined : HELD[printing];
    if (!finishes) {
      linkedToNone += 1;
      continue;
    }
    const key = keyOf(printing!, finish);
    const group = groups.get(key) ?? { onPrinting: finishes.includes(finish), prices: new Set() };
    groups.set(key, { ...group, prices: group.prices.add(price) });
  }
  const after: Prices = new Map(before);
  const counts = { added: 0, changed: 0, redated: 0 };
  for (const [key, group] of groups) {
    if (!group.onPrinting) continue;
    const [price, other] = group.prices;
    if (other !== undefined) {
      odd += 1;
      continue;
    }
    const now = before.get(key);
    counts[now ? (now.price === price ? "redated" : "changed") : "added"] += 1;
    after.set(key, { price: price!, date: FIXTURE_DATE });
  }
  const finishNotOnPrinting = [...groups.values()].filter((each) => !each.onPrinting).length;
  const keptFromBefore = [...before.keys()].filter(
    (key) => !groups.has(key) && !withheld.has(key),
  ).length;
  return {
    odd,
    after,
    counts: { ...counts, notInCatalogue: linkedToNone, finishNotOnPrinting, keptFromBefore },
  };
}

describe("the prices of an MTGJSON ID listed more than once", () => {
  const IDS = 5;
  const list = fc.constantFrom<Listing["list"]>("cardIdentifiers", "tokenIdentifiers");
  const printing = fc.nat(HELD.length + NOT_HELD - 1);
  // Each ID is mostly listed with one printing, once or more across the two lists.
  const listings = fc
    .array(
      fc.record({
        printing,
        others: fc.oneof(
          { arbitrary: fc.constant<number[]>([]), weight: 3 },
          fc.array(printing, { minLength: 1, maxLength: 2 }),
        ),
        lists: fc.array(list, { minLength: 1, maxLength: 3 }),
      }),
      { minLength: IDS - 1, maxLength: IDS },
    )
    .chain((ids) => {
      const all = ids.flatMap(({ printing: first, others, lists }, id) =>
        [first, ...others].flatMap((each) =>
          lists.map((from): Listing => ({ id, printing: each, list: from })),
        ),
      );
      return fc.shuffledSubarray(all, { minLength: all.length });
    });
  const prices = fc.array(
    fc.record<Price>({
      id: fc.nat(IDS),
      finish: fc.constantFrom(...FINISHES),
      price: fc.constantFrom("0.25", "0.25", "1.00", "2.50"),
    }),
    { minLength: 1, maxLength: 20 },
  );
  const before = fc
    .array(fc.option(fc.constantFrom("0.25", "1.00")), { minLength: 6, maxLength: 6 })
    .map((each): Prices => {
      const keys = HELD.flatMap((finishes, n) => finishes.map((finish) => keyOf(n, finish)));
      return new Map(
        each.flatMap((price, n) => (price === null ? [] : [[keys[n]!, { price, date: EARLIER }]])),
      );
    });
  const listed = (id: number, printingListed: number, from: Listing["list"]): Listing => ({
    id,
    printing: printingListed,
    list: from,
  });
  const nonfoil = (id: number, price: string): Price => ({ id, finish: "nonfoil", price });

  it("load once when each listing names one printing, and are withheld when they name two", async () => {
    await fc.assert(
      fc.asyncProperty(before, listings, prices, async (held, given, offered) => {
        await store(held);
        const outcome = await run(given, offered);
        const night = nightOf(held, given, offered);
        if (night.odd > 10) {
          expect(outcome.status).toBe("failed");
          expect(inOrder(await storedPrices())).toEqual(inOrder(held));
          return;
        }
        expect(outcome).toMatchObject({
          status: "succeeded",
          counts: { ...night.counts, tcgplayerRows: offered.length, identifierRows: given.length },
        });
        expect((outcome.counts as { oddRecords: readonly unknown[] }).oddRecords).toHaveLength(
          night.odd,
        );
        expect(inOrder(await storedPrices())).toEqual(inOrder(night.after));
      }),
      {
        ...runs(11),
        examples: [
          [
            new Map([[keyOf(0, "nonfoil"), { price: "1.00", date: EARLIER }]]),
            [listed(0, 0, "cardIdentifiers"), listed(0, 0, "tokenIdentifiers")],
            [nonfoil(0, "2.50")],
          ],
          // One ID with two printings, beside a face that shares the second one.
          [
            new Map([[keyOf(1, "nonfoil"), { price: "1.00", date: EARLIER }]]),
            [
              listed(0, 0, "cardIdentifiers"),
              listed(0, 1, "tokenIdentifiers"),
              listed(1, 1, "cardIdentifiers"),
            ],
            [nonfoil(0, "2.50"), nonfoil(1, "0.25")],
          ],
        ],
      },
    );
  });
});

describe.runIf(hasRealPostgres)("a printing stored while the prices are being saved", () => {
  const ARRIVING = HELD.length;

  it("leaves each price either stored or counted as linked to no printing, never neither", async () => {
    await fc.assert(
      fc.asyncProperty(
        // Rows for printings held, not held and arriving, one ID for each printing.
        fc.uniqueArray(fc.constantFrom(0, 1, 2, ARRIVING, ARRIVING, ARRIVING + 1), {
          minLength: 1,
          maxLength: 5,
        }),
        fc.nat(9),
        async (offered, arrivesBefore) => {
          await store(new Map());
          let arrived = false;
          const arrive = async () => {
            arrived = true;
            await database.rows(
              sql`INSERT INTO card_printing (data) VALUES (${heldLine(ARRIVING, ["nonfoil"])}::text::jsonb)`,
            );
          };
          const db = watchingSave(async (_, place) => {
            if (place === arrivesBefore) await arrive();
          });
          try {
            const outcome = await run(
              offered.map((n) => ({ id: n, printing: n, list: "cardIdentifiers" })),
              offered.map((n) => ({ id: n, finish: "nonfoil", price: "1.00" })),
              { db },
            );
            expect(arrived).toBe(true);
            expect(outcome.status).toBe("succeeded");
            const { added, notInCatalogue } = outcome.counts as Record<string, number>;
            const stored = await storedPrices();
            expect(added).toBe(stored.size);
            expect(added! + notInCatalogue!).toBe(offered.length);
          } finally {
            await database.rows(sql`TRUNCATE card_price`);
            await database.rows(
              sql`DELETE FROM card_printing WHERE scryfall_id = ${printingId(ARRIVING)}`,
            );
          }
        },
      ),
      { ...runs(10), examples: [[[ARRIVING], 2]] },
    );
  });
});

describe("a price build and the card imports around it", () => {
  afterAll(storeHeld);

  // Three printings, and the finishes the build prices each in. The third has no price.
  const PRICED: Finish[][] = [["nonfoil", "foil"], ["etched"], []];
  type Cards = (Finish[] | null)[];
  const firstCards = Date.parse("2026-10-20T09:00:00Z");
  const firstBuild = Date.parse("2026-10-20");
  const DAY = 24 * 60 * 60 * 1000;

  // The two sources, each run on its own.
  async function nights() {
    await resetScryfall(database);
    let [cardFile, day, reads] = [0, 0, 0];
    const mtgjson = fakeMtgjson({
      cardIdentifiers: [
        cardIdentifierLines[0]!,
        ...PRICED.map((_, n) => identifierRow({ uuid: mtgjsonId(n), scryfallId: printingId(n) })),
      ],
    });
    const listBuild = () => {
      const date = new Date(firstBuild + day * DAY).toISOString().slice(0, 10);
      const prices = PRICED.flatMap((finishes, n) =>
        finishes.map((finish) =>
          priceRow({ uuid: mtgjsonId(n), finish: MTGJSON_FINISH[finish], price: "1.00", date }),
        ),
      );
      Object.assign(mtgjson.state, { date, prices: [priceLines[0]!, ...prices] });
      return date;
    };
    listBuild();
    const importing = (fake: { fetch: typeof mtgjson.fetch }, db: ImportDb) => ({
      ...{ db, client: createHttpClient({ fetch: fake.fetch, sleep: async () => {} }) },
      // The brakes have a test of their own.
      allowMissing: true,
    });
    return {
      importCards: (cards: Cards, db: ImportDb = database.db) => {
        const lines = cards.flatMap((finishes, n) => (finishes ? [heldLine(n, finishes)] : []));
        const updatedAt = new Date(firstCards + ++cardFile * 1000).toISOString();
        // The file never comes empty.
        const others = [syntheticPrinting(99, { finishes: ["foil"] })];
        const fake = fakeScryfall({ updatedAt, lines: [...others, ...lines] });
        return importScryfall(importing(fake, db));
      },
      nextBuild: () => {
        day += 1;
        return listBuild();
      },
      importPrices: async (db: ImportDb = database.db, breaks = false) => {
        mtgjson.state.badChecksumFor = breaks ? "csv/cardPrices.csv.gz" : undefined;
        mtgjson.requests.length = 0;
        const outcome = await importPrices(importing(mtgjson, db));
        const read = mtgjson.requests.some(({ url }) => url.endsWith("cardPrices.csv.gz"));
        reads += Number(read);
        return { outcome, read, date: mtgjson.state.date };
      },
      reads: () => reads,
    };
  }

  // Each printing stored has the build's price in every finish it comes in.
  async function expectPriced(cards: Cards, date: string) {
    const stored = await storedPrices();
    for (const [n, finishes] of cards.entries()) {
      for (const finish of finishes ?? []) {
        const priced = PRICED[n]!.includes(finish);
        expect(stored.get(keyOf(n, finish)), `${n} ${finish}`).toEqual(
          priced ? { price: "1.00", date } : undefined,
        );
      }
    }
  }

  const finishes = fc.option(fc.subarray([...FINISHES]), { freq: 4 });
  const step = fc.oneof(
    {
      arbitrary: fc.record({
        kind: fc.constant("cards" as const),
        cards: fc.array(finishes, { minLength: PRICED.length, maxLength: PRICED.length }),
      }),
      weight: 3,
    },
    {
      arbitrary: fc.record({
        kind: fc.constant("prices" as const),
        breaks: fc.oneof({ arbitrary: fc.constant(false), weight: 4 }, fc.constant(true)),
      }),
      weight: 5,
    },
    { arbitrary: fc.record({ kind: fc.constant("next build" as const) }), weight: 1 },
  );

  it("leave no stored printing without its price, with one read for each import that added something", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 3, maxLength: 9 }), async (steps) => {
        const { importCards, nextBuild, importPrices: run } = await nights();
        const held: Cards = PRICED.map(() => null);
        // The printing every card file has. The first file adds it.
        let hasOther = false;
        // Whether the build is new, or a card import added something since it loaded.
        let isDue: "new" | "again" | undefined = "new";
        for (const each of steps) {
          if (each.kind === "next build") {
            nextBuild();
            isDue = "new";
          } else if (each.kind === "cards") {
            const adds =
              !hasOther ||
              each.cards.some((now, n) =>
                held[n] ? now?.some((finish) => !held[n]!.includes(finish)) : now,
              );
            hasOther = true;
            expect((await importCards(each.cards)).status).toBe("succeeded");
            each.cards.forEach((now, n) => (held[n] = now ?? held[n]!));
            if (adds) isDue ??= "again";
          } else {
            const { outcome, read, date } = await run(database.db, each.breaks);
            expect(read).toBe(isDue !== undefined);
            const status = isDue ? (each.breaks ? "failed" : "succeeded") : "unchanged";
            expect(outcome.status).toBe(status);
            const { readAgain } = outcome.counts as { readAgain?: true };
            expect(readAgain).toBe(isDue === "again" ? true : undefined);
            if (status === "failed") continue;
            isDue = undefined;
            await expectPriced(held, date);
          }
        }
      }),
      runs(12),
    );
  }, 60_000);

  // Bounds: a card import that commits before each statement of a price load's save.
  it.runIf(hasRealPostgres)(
    "end the same when the card import commits while the prices are being saved",
    async () => {
      const cards: Cards = [["nonfoil"], ["etched"], ["foil"]];
      let places = 0;
      for (let at = 0; at === 0 || at < places; at++) {
        const { importCards, importPrices: run, reads } = await nights();
        const db = watchingSave(async (_, place) => {
          // The last statement takes the search revision, which the card import would wait for.
          places = Math.max(places, place);
          if (place === at) await importCards(cards, connectForImport());
        });
        expect((await run(db)).outcome.status).toBe("succeeded");
        const { date } = await run();
        await expectPriced(cards, date);
        expect((await run()).outcome.status).toBe("unchanged");
        expect(reads(), `before statement ${at}`).toBeLessThanOrEqual(2);
      }
      expect(places).toBeGreaterThan(5);
    },
    60_000,
  );
});

describe("the price import's safety brake", () => {
  // Files near 100 prices for each one that links to no printing, the most a run allows.
  const night = fc
    .record({
      unlinked: fc.constantFrom(0, 1, 9, 10, 10, 11),
      near: fc.option(fc.integer({ min: -1, max: 1 }), { freq: 4 }),
      linked: fc.nat(12),
      // The last run's prices, near 20 for each 19 now, or none before this one.
      lastRun: fc.option(fc.integer({ min: -1, max: 2 })),
      why: fc.constantFrom("not listed", "not held", "empty lists"),
    })
    .map(({ unlinked, near, linked, lastRun, why }) => {
      const wanted = near === null ? unlinked + linked : 100 * unlinked + near;
      const prices = Math.max(1, unlinked, why === "empty lists" ? unlinked : wanted);
      return {
        prices,
        unlinked: why === "empty lists" ? prices : unlinked,
        why,
        lastRun: lastRun === null ? undefined : Math.floor((prices * 20) / 19) + lastRun,
      };
    });

  it("stops a night with over 1% of its prices, and at least 10, linked to no printing, or over 5% fewer than the last", async () => {
    await fc.assert(
      fc.asyncProperty(night, async ({ prices, unlinked, why, lastRun }) => {
        const held: Prices = new Map([[keyOf(0, "nonfoil"), { price: "2.50", date: EARLIER }]]);
        await store(held, lastRun);
        const offered = Array.from({ length: prices }, (_, id): Price => ({
          id,
          finish: "nonfoil",
          price: "1.00",
        }));
        // The first prices link to nothing. The rest are one printing's many faces.
        const listings = offered.flatMap(({ id }): Listing[] => {
          if (id >= unlinked) return [{ id, printing: 0, list: "cardIdentifiers" }];
          return why === "not held"
            ? [{ id, printing: HELD.length, list: "tokenIdentifiers" }]
            : [];
        });
        const fewer = { what: "TCGplayer prices", wouldGo: lastRun! - prices, outOf: lastRun };
        const loose = {
          what: "TCGplayer prices linked to no printing",
          wouldGo: unlinked,
          outOf: prices,
        };
        const over = [
          ...(lastRun !== undefined && 20 * (lastRun - prices) > lastRun ? [fewer] : []),
          ...(unlinked >= 10 && 100 * unlinked > prices ? [loose] : []),
        ];

        const outcome = await run(listings, offered, { allowMissing: false });
        expect(outcome.status, `${unlinked} of ${prices}`).toBe(
          over.length > 0 ? "failed" : "succeeded",
        );
        if (over.length > 0) {
          expect(outcome.counts).toMatchObject({ brakeStopped: over });
          expect(await storedPrices()).toEqual(held);
          // The build doesn't count as loaded, so the next run reads it again.
          const allowed = await run(listings, offered);
          expect(allowed).toMatchObject({
            status: "succeeded",
            counts: { brakeOverridden: over, notInCatalogue: unlinked },
          });
        }
        expect(await storedPrices()).toEqual(
          unlinked < prices
            ? new Map([[keyOf(0, "nonfoil"), { price: "1.00", date: FIXTURE_DATE }]])
            : held,
        );
        const log = await database.db
          .select({ status: importRun.status })
          .from(importRun)
          .where(eq(importRun.source, "mtgjson"));
        expect(log).toHaveLength((lastRun === undefined ? 0 : 1) + (over.length > 0 ? 2 : 1));
      }),
      {
        ...runs(8),
        examples: [[{ prices: 25, unlinked: 25, why: "empty lists", lastRun: undefined }]],
      },
    );
  });
});

describe("an odd row of MTGJSON's files", () => {
  // Any text but what ends a field or a line.
  const text = fc.string({
    unit: fc.oneof(
      { arbitrary: fc.constantFrom("\0", "'", '"', "\\", "\\u0000", "\u{1f409}", " "), weight: 2 },
      {
        arbitrary: fc
          .string({ unit: "binary", minLength: 1, maxLength: 1 })
          .filter((each) => !/[,\r\n]/.test(each)),
        weight: 1,
      },
    ),
    maxLength: 6,
  });
  const PRICE_FIELDS = ["uuid", "finish", "currency", "price"] as const;
  const ID_FIELDS = ["uuid", "scryfallId"] as const;
  const inPrices = fc.record({ field: fc.constantFrom(...PRICE_FIELDS), text });
  const inIds = fc.record({ field: fc.constantFrom(...ID_FIELDS), text });
  const goodPrice = { uuid: mtgjsonId(1), price: "1.00" };
  const goodId = { uuid: mtgjsonId(1), scryfallId: printingId(0) };

  it("is listed in words the run log can hold, whatever text the row has", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(inPrices, { maxLength: 5 }),
        fc.array(inIds, { maxLength: 5 }),
        async (prices, ids) => {
          const tally = new MtgjsonTally();
          let read = 0;
          const priceFile = await gzFile("cardPrices.csv", [
            priceLines[0]!,
            priceRow(goodPrice),
            ...prices.map((each) => priceRow({ ...goodPrice, [each.field]: each.text })),
          ]);
          const idFile = await gzFile("cardIdentifiers.csv", [
            cardIdentifierLines[0]!,
            identifierRow(goodId),
            ...ids.map((each) => identifierRow({ ...goodId, [each.field]: each.text })),
          ]);
          try {
            for await (const row of readPrices(priceFile.path, FIXTURE_DATE, tally)) {
              void row;
              read += 1;
            }
            for await (const row of readIdentifiers(idFile.path, tally)) {
              void row;
              read += 1;
            }
          } finally {
            await priceFile.cleanup();
            await idFile.cleanup();
          }
          const summary = tally.summary();
          const { oddRecords, withoutScryfallId } = summary;
          expect(read + oddRecords.length + withoutScryfallId).toBe(prices.length + ids.length + 2);

          const [logged] = await database.rows<{ counts: unknown }>(
            sql`SELECT ${JSON.stringify(summary)}::text::jsonb AS counts`,
          );
          expect(logged!.counts).toEqual(summary);
          // Each quotes the field as it was, or as JSON writes it.
          const texts = [...prices, ...ids].map((each) => each.text);
          for (const { problem } of oddRecords)
            expect(
              texts.some(
                (each) => problem.includes(`'${each}'`) || problem.includes(JSON.stringify(each)),
              ),
              problem,
            ).toBe(true);
        },
      ),
      { ...runs(30), examples: [[[{ field: "price", text: "1\0" }], []]] },
    );
  });
});
