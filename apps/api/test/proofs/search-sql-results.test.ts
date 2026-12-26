// What a search answers from Postgres. The real searches run on a database holding the ways
// two shops can stock a card of two printings, and each answer is compared with one worked
// out here from the rules alone. LCB_PROOFS=full takes all 256 ways, every search of up to
// three words joined by and, or and minus signs, and every order. The same laws for searches
// of any length are in .agents/skills/verify-invariants/smt/search-sql.py.

import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { joinableMarketPrice, printingMarketPrice } from "@/db/prices";
import { readsBefore } from "@/db/query";
import { cardPrinting, type Finish } from "@/db/schema";
import { lastPage, prepareSqlSearch, search, termCondition } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import type { CardResponse } from "@/lib/contract";
import { defaultDirection } from "@/lib/search/display-options";
import type { Comparison } from "@/lib/search/reader";
import { searchWords } from "@/lib/search/words";
import shopList from "../../data/shops.json";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import { syntheticId } from "../scryfall-fixtures";
import {
  editedLine,
  loadPrintings,
  loadStock,
  markMissing,
  searchLine,
  testArea,
  testShops,
  type TestStockLine,
} from "../search-fixtures";
import {
  compare,
  COMPARISONS,
  conditionOf,
  FULL,
  inState,
  madeUp,
  type MadeUpTable,
  NOWHERE,
  sequences,
  stateColumns,
  STATES,
  termOf,
  truths,
  upTo,
} from "./search-sql-rows";

const NEAR = "test-downtown";
const FURTHER = "test-midtown";
const AWAY = "test-oklahoma-city";
const UNLISTED = "test-unlisted";

interface Copy {
  shop: string;
  finish: Finish;
  price: string | null;
}
interface Printing {
  id: string;
  number: 1 | 2;
  released: string;
  finishes: Finish[];
  art: string;
  copies: Copy[];
}
interface Card {
  key: string;
  name: string;
  printings: Printing[];
  // One a search must leave out, though it is the newest and the cheapest at both shops.
  hidden: string;
}

// What a shop holds of a printing: nothing, a copy at $1 or $2, or one with no price.
const HELD = [undefined, "1.00", "2.00", null];
const everyCard = sequences(HELD, 4).map((held, i): Card => {
  const [firstNear, firstFurther, secondNear, secondFurther] = held;
  const copies = (near: (typeof held)[0], further: (typeof held)[0], finish: Finish): Copy[] => [
    ...(near === undefined ? [] : [{ shop: NEAR, finish, price: near }]),
    ...(further === undefined
      ? []
      : [{ shop: FURTHER, finish: "nonfoil" as const, price: further }]),
  ];
  // No two printings came out the same day, so a result has one newest.
  const released = (year: number) => new Date(Date.UTC(year, 0, 1 + i)).toISOString().slice(0, 10);
  // Half the cards have one picture for both printings. Of the rest, half share the second
  // printing's picture with other cards.
  const art = 20_000 + i;
  const secondArt = i % 2 === 0 ? art : i % 4 === 1 ? 30_000 + i : 40_000 + (i % 16);
  return {
    key: syntheticId(10_000 + i),
    name: `World ${String(i).padStart(3, "0")}`,
    hidden: syntheticId(50_000 + i),
    printings: [
      {
        id: syntheticId(2 * i + 1),
        number: 1,
        released: released(2001),
        finishes: ["nonfoil", "foil"],
        art: syntheticId(art),
        copies: copies(firstNear, firstFurther, "foil"),
      },
      {
        id: syntheticId(2 * i + 2),
        number: 2,
        released: released(2002),
        finishes: ["nonfoil"],
        art: syntheticId(secondArt),
        copies: [
          ...copies(secondNear, secondFurther, "nonfoil"),
          // Outside the search area, on one card in three.
          ...(i % 3 ? [] : [{ shop: AWAY, finish: "nonfoil" as const, price: "0.50" }]),
        ],
      },
    ],
  };
});
const cards = everyCard.filter((_, i) => FULL || i % 5 === 0);
const printings = cards.flatMap((card) => card.printings);

let database: TestDatabase;
beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  const shock = searchLine("Shock");
  await loadPrintings(
    database,
    cards.flatMap(({ key, name, printings: [first, second], hidden }, i) => {
      const own = { name, oracle_id: key };
      return [
        ...[first!, second!].map(({ id, number, finishes, art, released }) =>
          editedLine(shock, 1, {
            ...{ ...own, id, finishes, illustration_id: art, released_at: released },
            collector_number: String(number),
          }),
        ),
        // The missing half are marked below.
        editedLine(shock, 1, {
          ...{ ...own, id: hidden, illustration_id: first!.art, content_warning: i % 2 === 0 },
          ...{ finishes: ["nonfoil", "foil"], collector_number: "1", released_at: "2003-01-01" },
        }),
      ];
    }),
  );
  await markMissing(
    database,
    cards.filter((_, i) => i % 2).map(({ hidden }) => hidden),
  );
  await loadShops(database.db, testShops);
  await loadStock(database, [
    ...printings.flatMap(({ id, copies }) =>
      copies.map(({ shop, finish, price }): TestStockLine => ({
        shop,
        scryfallId: id,
        finish,
        shopPrice: price,
      })),
    ),
    // Cheaper lines no search may read: sold out, and at a shop we don't list.
    ...printings.flatMap(({ id: scryfallId }) => [
      { shop: NEAR, scryfallId, condition: "damaged" as const, quantity: 0, shopPrice: "0.01" },
      { shop: UNLISTED, scryfallId, shopPrice: "0.01" },
    ]),
    ...cards.flatMap(({ hidden: scryfallId }) => [
      { shop: NEAR, scryfallId, finish: "foil" as const, shopPrice: "0.10" },
      { shop: FURTHER, scryfallId, shopPrice: "0.10" },
    ]),
  ]);
}, 60_000);
afterAll(async () => {
  await database.close();
});

// Every tree of and, or and minus over the leaves, as a player types it and as it reads.
type Truth = boolean | null;
interface Search {
  text: string;
  ofPrinting(printing: Printing): Truth;
  ofCopy(printing: Printing, copy: Copy): Truth;
  asksForCopies: boolean;
}
const LEAVES: Search[] = [
  {
    text: "cn=1",
    ofPrinting: ({ number }) => number === 1,
    ofCopy: ({ number }) => number === 1,
    asksForCopies: false,
  },
  {
    text: "is:foil",
    ofPrinting: ({ finishes }) => finishes.includes("foil"),
    ofCopy: (_, { finish }) => finish === "foil",
    asksForCopies: true,
  },
  {
    text: "shop:midtown",
    ofPrinting: () => null,
    ofCopy: (_, { shop }) => shop === FURTHER,
    asksForCopies: true,
  },
  {
    text: "shopprice<=1",
    ofPrinting: () => null,
    ofCopy: (_, { price }) => price !== null && Number(price) <= 1,
    asksForCopies: true,
  },
];
const not = (truth: Truth): Truth => (truth === null ? null : !truth);
const both = (a: Truth, b: Truth): Truth =>
  a === false || b === false ? false : a === null || b === null ? null : true;
const minus = (inner: Search, brackets: boolean): Search => ({
  ...inner,
  text: brackets ? `-(${inner.text})` : `-${inner.text}`,
  ofPrinting: (printing) => not(inner.ofPrinting(printing)),
  ofCopy: (printing, copy) => not(inner.ofCopy(printing, copy)),
});
const joined = (a: Search, join: "and" | "or", b: Search): Search => {
  const either = (x: Truth, y: Truth) => not(both(not(x), not(y)));
  const test = join === "and" ? both : either;
  return {
    text: `${a.text} ${join} ${b.text}`,
    ofPrinting: (printing) => test(a.ofPrinting(printing), b.ofPrinting(printing)),
    ofCopy: (printing, copy) => test(a.ofCopy(printing, copy), b.ofCopy(printing, copy)),
    asksForCopies: a.asksForCopies || b.asksForCopies,
  };
};
const signed = (leaves: Search[]) => leaves.flatMap((leaf) => [leaf, minus(leaf, false)]);
const pairsOf = (left: Search[], right: Search[]) =>
  left.flatMap((a) =>
    right.flatMap((b) => (["and", "or"] as const).map((join) => joined(a, join, b))),
  );
const inBrackets = (searches: Search[]) =>
  searches.flatMap((inner) => [{ ...inner, text: `(${inner.text})` }, minus(inner, true)]);

const ONE_LEAF = signed(LEAVES);
const TWO_LEAVES = pairsOf(ONE_LEAF, ONE_LEAF);
const UP_TO_TWO = [...ONE_LEAF, ...TWO_LEAVES, ...inBrackets(TWO_LEAVES)];
const withThird = (thirds: Search[]) => pairsOf(inBrackets(TWO_LEAVES), thirds);

describe("a search of and, or and minus signs", () => {
  const trees = FULL
    ? [...UP_TO_TWO, ...inBrackets(withThird(ONE_LEAF))]
    : [...UP_TO_TWO, ...withThird([LEAVES[2]!])].filter((_, i) => i % 5 === 0);

  // A shop's word has no answer for a printing no shop holds, which reads as "unknown":
  // it decides nothing by itself, with a minus sign or without.
  it(`means what it says of a printing and of a copy (${trees.length} searches)`, async () => {
    const context = { ...NOWHERE };
    const read = readsBefore(database.db, performance.now() + 600_000);
    const some = cards.slice(0, 64).flatMap((card) => card.printings);
    const copies = some.flatMap((printing) =>
      printing.copies.filter(({ shop }) => shop !== AWAY).map((copy) => ({ printing, copy })),
    );
    const BATCH = 200;
    let nulls = 0;
    for (let from = 0; from < trees.length; from += BATCH) {
      const batch = trees.slice(from, from + BATCH);
      const prepared: { printing: SQL; pair: SQL | undefined }[] = [];
      for (const { text } of batch) {
        const ready = await prepareSqlSearch(read, text, context);
        if (!ready.ok) throw new Error(text);
        prepared.push(ready);
      }
      const tests = (side: SQL[]) =>
        sql.join(
          side.map((test) => sql`(${test})`),
          sql`, `,
        );
      const printingTests = tests(prepared.map(({ printing }) => printing));
      const copyTests = tests(prepared.map(({ pair, printing }) => pair ?? printing));
      const ofPrintings = await database.rows<{ id: string; found: Truth[] }>(sql`
        SELECT scryfall_id AS id, to_json(ARRAY[${printingTests}]) AS found
        FROM card_printing`);
      const foundOf = new Map(ofPrintings.map(({ id, found }) => [id, found]));
      const ofCopies = await database.rows<{ id: string; shop: string; found: Truth[] }>(sql`
        SELECT card_printing.scryfall_id AS id, shop.slug AS shop,
          to_json(ARRAY[${copyTests}]) AS found
        FROM card_printing JOIN stock_line AS stock_copy USING (scryfall_id)
        JOIN shop ON shop.id = stock_copy.shop_id WHERE stock_copy.in_stock`);
      const foundOfCopy = new Map(ofCopies.map(({ id, shop, found }) => [`${id} ${shop}`, found]));
      batch.forEach((tree, k) => {
        expect(prepared[k]!.pair !== undefined, tree.text).toBe(tree.asksForCopies);
        for (const printing of some) {
          const expected = tree.ofPrinting(printing);
          if (expected === null) nulls++;
          if (foundOf.get(printing.id)![k] !== expected) {
            expect({ text: tree.text, printing }).toBe(expected);
          }
        }
        for (const { printing, copy } of copies) {
          const found = foundOfCopy.get(`${printing.id} ${copy.shop}`)![k];
          if (found !== tree.ofCopy(printing, copy)) {
            expect({ text: tree.text, copy, found }).toBe(tree.ofCopy(printing, copy));
          }
        }
      });
    }
    expect(nulls).toBeGreaterThan(0);
  }, 600_000);
});

interface Asked {
  unique: "cards" | "prints" | "art";
  includeUnstocked: boolean;
  nearby: boolean;
}

// What a search answers, worked out from the rules: the printings that match or have a
// fitting copy, in results, each with the counted shops that hold one.
function answerOf(tree: Search, { unique, includeUnstocked, nearby }: Asked) {
  const results = new Map<string, { printing: Printing; name: string; fitting: Copy[] }[]>();
  for (const { key, name, printings } of cards) {
    for (const printing of printings) {
      const counted = printing.copies.filter(({ shop }) => !nearby || shop !== AWAY);
      const matches = tree.ofPrinting(printing) === true;
      const fitting = tree.asksForCopies
        ? counted.filter((copy) => tree.ofCopy(printing, copy) === true)
        : counted.filter(() => matches);
      if (!matches && fitting.length === 0) continue;
      const result = { cards: key, prints: printing.id, art: printing.art }[unique];
      results.set(result, [...(results.get(result) ?? []), { printing, name, fitting }]);
    }
  }
  const all = [...results.values()].map((found) => {
    const fitting = found.flatMap((each) => each.fitting);
    const inStock = fitting.length > 0;
    // The printing shown has a fitting copy if any has, and is the newest of those.
    const able = inStock ? found.filter((each) => each.fitting.length > 0) : found;
    const shown = able.reduce((a, b) => (b.printing.released > a.printing.released ? b : a));
    const shops = (nearby ? [NEAR, FURTHER] : [NEAR, FURTHER, AWAY].sort()).flatMap((shop) => {
      const prices = fitting.filter((copy) => copy.shop === shop).map(({ price }) => price);
      if (prices.length === 0) return [];
      const lowest = prices.filter((price) => price !== null).sort()[0] ?? null;
      return [{ slug: shop, lowestShopPrice: lowest }];
    });
    return { name: shown.name, printing: shown.printing.id, inStock, shops };
  });
  const kept = all.filter(({ inStock }) => inStock || includeUnstocked);
  return { total: kept.length, leftOut: all.length - kept.length, cards: kept };
}

async function answered(
  text: string,
  asked: Asked,
  { sort = "", ...page }: { sort?: string; page?: number; pageSize?: number } = {},
) {
  const { unique, includeUnstocked, nearby } = asked;
  const found = await search(database.db, {
    text: `(${text}) unique:${unique} ${sort}`,
    includeUnstocked,
    ...(nearby && { area: testArea }),
    pageSize: 1_000,
    ...page,
  });
  if (!found.ok) throw new Error(`${text}: ${found.message}`);
  expect(found.warnings, text).toEqual([]);
  const { total, leftOut } = found;
  const shown = found.cards.map(({ name, printing, inStock, shops }) => ({
    name,
    printing: printing.scryfallId,
    inStock,
    shops: shops.map(({ slug, lowestShopPrice }) => ({ slug, lowestShopPrice })),
  }));
  return { total, leftOut, cards: shown };
}

const byPlace = (a: { name: string; printing: string }, b: { name: string; printing: string }) =>
  a.name === b.name ? (a.printing < b.printing ? -1 : 1) : a.name < b.name ? -1 : 1;

const UNIQUES = ["cards", "prints", "art"] as const;
const everyAsked = UNIQUES.flatMap((unique) =>
  [false, true].flatMap((includeUnstocked) =>
    [false, true].map((nearby): Asked => ({ unique, includeUnstocked, nearby })),
  ),
);

describe("a search's answer", () => {
  const asks = UP_TO_TWO.flatMap((tree, i) =>
    (FULL ? everyAsked : i % 11 ? [] : [everyAsked[(i / 11) % 12]!]).map((asked) => ({
      tree,
      asked,
    })),
  );

  // Its shops, prices, counts and printings all come from the same fitting copies.
  it(`lists the shops that hold a fitting copy, and counts every result once (${asks.length} searches of ${printings.length} printings)`, async () => {
    for (const { tree, asked } of asks) {
      const found = await answered(tree.text, asked);
      const expected = answerOf(tree, asked);
      expect(
        { ...found, cards: found.cards.toSorted(byPlace) },
        `${tree.text} ${JSON.stringify(asked)}`,
      ).toEqual({ ...expected, cards: expected.cards.toSorted(byPlace) });
    }
  }, 600_000);

  it("goes by the lowest price it shows with order:shopprice", async () => {
    for (const direction of ["asc", "desc"] as const) {
      const sort = `order:shopprice direction:${direction}`;
      const { cards: found } = await answered("-is:foil", everyAsked[0]!, { sort });
      const lowest = found.map(({ shops }) =>
        Math.min(...shops.map(({ lowestShopPrice }) => Number(lowestShopPrice ?? Infinity))),
      );
      const sign = direction === "asc" ? 1 : -1;
      // A result with no price comes last either way.
      const place = (price: number) => (price === Infinity ? Infinity : sign * price);
      expect(new Set(lowest)).toEqual(new Set([0.5, 1, 2, Infinity]));
      expect(lowest.map(place)).toEqual(lowest.map(place).sort((a, b) => (a === b ? 0 : a - b)));
    }
  });

  const orders = Object.entries(searchWords.order!.values ?? {})
    .filter(([, { built }]) => built)
    .map(([order]) => order);
  it("splits into pages that repeat and skip nothing, in every order", async () => {
    expect(orders).toHaveLength(14);
    // Every order ends with the printing's ID (search-sql.test.ts).
    for (const [i, order] of orders.entries()) {
      if (!FULL && i % 3) continue;
      for (const direction of FULL ? ["asc", "desc"] : [defaultDirection(order)]) {
        for (const unique of FULL ? UNIQUES : [UNIQUES[i % 3]!]) {
          const asked = { unique, includeUnstocked: true, nearby: false };
          const sort = `order:${order} direction:${direction}`;
          const whole = await answered("World", asked, { sort });
          const pageSize = FULL ? 97 : 31;
          const pages = [];
          for (let page = 1; page <= lastPage({ total: whole.total, pageSize }) + 1; page++) {
            const {
              total,
              leftOut,
              cards: shown,
            } = await answered("World", asked, { sort, page, pageSize });
            expect({ total, leftOut }).toEqual({ total: whole.total, leftOut: whole.leftOut });
            expect(shown).toHaveLength(
              Math.min(pageSize, Math.max(0, total - (page - 1) * pageSize)),
            );
            pages.push(...shown);
          }
          expect(whole.cards).toHaveLength(whole.total);
          expect(new Set(whole.cards.map(({ printing }) => printing)).size).toBe(whole.total);
          expect(pages, `${sort} ${unique}`).toEqual(whole.cards);
        }
      }
    }
  }, 600_000);
});

describe("a page past the last", () => {
  it("is empty and still counts the results, up to the largest the site takes", async () => {
    const page = Number.MAX_SAFE_INTEGER;
    const asked = { unique: "cards", includeUnstocked: true, nearby: false } as const;
    const found = await answered("World", asked, { page, pageSize: 175 });
    expect(found).toEqual({ total: cards.length, leftOut: 0, cards: [] });
  });

  it("is refused past that, before Postgres is asked to skip more than it can", async () => {
    const asked = search(database.db, { text: "World", page: 1e18 });
    await expect(asked).rejects.toBeInstanceOf(RangeError);
  });
});

describe("the shops of a card", () => {
  // The daemon sorts slugs byte by byte. Postgres sorts them by its database's locale, which
  // can pass over a hyphen and put board-wipe after boardwalk.
  it("sort the same in any locale, for today's shop list", () => {
    const bytes = shopList.map(({ slug }) => slug).sort();
    const lettersOf = (slug: string) => slug.replaceAll("-", "");
    const hyphensLast = bytes.toSorted((a, b) => (lettersOf(a) < lettersOf(b) ? -1 : 1));
    expect(hyphensLast).toEqual(bytes);
    expect(bytes.toSorted((a, b) => a.localeCompare(b, "en-US"))).toEqual(bytes);
  });
});

describe("a card's shop price", () => {
  const texts = ["cn=1", "is:foil or shopprice<=1", "-shopprice<=1", "-(is:foil or shop:midtown)"];

  const cardsWith = (picture: string) =>
    cards.filter((card) => card.printings.some(({ art }) => art === picture)).length;

  it("is the price its search result showed for that shop", async () => {
    let compared = 0;
    for (const [i, text] of texts.entries()) {
      for (const unique of FULL ? UNIQUES : [UNIQUES[i % 3]!]) {
        const typed = `(${text}) unique:${unique}`;
        const { cards: found } = await answered(text, { ...everyAsked[0]!, unique });
        for (const [k, { name, printing, shops }] of found.entries()) {
          if (!FULL && k % 7) continue;
          const card = cards.find((each) => each.name === name)!;
          // One result for two cards can show the other's price (docs/api/cards.md).
          const picture = card.printings.find(({ id }) => id === printing)!.art;
          if (unique === "art" && cardsWith(picture) > 1) continue;
          for (const { slug, lowestShopPrice: price } of shops) {
            if (price === null) continue;
            const params = new URLSearchParams({ printing, q: typed, shop: slug, price });
            const request = new Request(`http://localhost/?${params}`);
            const { response } = await answerCard(
              database.db,
              request,
              { cardKey: card.key },
              5_000,
            );
            const body = (await response.json()) as CardResponse;
            if (!body.ok) throw new Error(`${typed}: ${body.message}`);
            expect(body.offer, `${typed} ${name} ${slug}`).toMatchObject({
              status: "unchanged",
              currentPrice: price,
            });
            compared++;
          }
        }
      }
    }
    expect(compared).toBeGreaterThan(20);
  }, 600_000);
});

describe("a printing's market price", () => {
  // Every list of finishes with every price of each: none, $1 or $3.
  const FINISHES: Finish[] = ["nonfoil", "foil", "etched"];
  const kindsOfPrinting = sequences([true, false], 3).flatMap((listed) =>
    sequences([null, "1.00", "3.00"], 3).map((prices) => ({
      finishes: FINISHES.filter((_, i) => listed[i]),
      prices,
    })),
  );
  const id = (i: number) => syntheticId(i + 1);
  const priceTable = (each: { prices: (string | null)[] }[]): MadeUpTable => ({
    name: "card_price",
    columns: { scryfall_id: "uuid", provider: "text", finish: "text", price: "numeric" },
    rows: each.flatMap(({ prices }, i) =>
      prices.flatMap((price, k) => [
        ...(price
          ? [{ scryfall_id: id(i), provider: "tcgplayer", finish: FINISHES[k], price }]
          : []),
        // Another provider's price is never read.
        { scryfall_id: id(i), provider: "other", finish: FINISHES[k], price: "2.00" },
      ]),
    ),
  });
  const printingTable: MadeUpTable = {
    name: "card_printing",
    columns: { scryfall_id: "uuid", finishes: "jsonb" },
    rows: kindsOfPrinting.map(({ finishes }, i) => ({ scryfall_id: id(i), finishes })),
  };
  const tables: [MadeUpTable, MadeUpTable] = [printingTable, priceTable(kindsOfPrinting)];
  const relations = sql.join(tables.map(madeUp), sql`, `);
  const priceIn = ({ finishes, prices }: (typeof kindsOfPrinting)[number], finish: Finish) =>
    finishes.includes(finish) ? prices[FINISHES.indexOf(finish)]! : null;
  const priceOf = (kind: (typeof kindsOfPrinting)[number]) =>
    FINISHES.map((finish) => priceIn(kind, finish)).find((price) => price !== null) ?? null;
  const meets = (price: string | null, comparison: Comparison, n: number) =>
    price !== null && compare(Number(price), comparison, n);

  it("is one price, whichever way a search reads it (216 printings)", async () => {
    const joinable = joinableMarketPrice(cardPrinting, {});
    const found = await database.rows<{ alone: string | null; joined: string | null }>(sql`
      WITH ${relations}
      SELECT ${printingMarketPrice(cardPrinting)}::text AS alone, ${joinable.price}::text AS joined
      FROM card_printing LEFT JOIN ${joinable.prices} ORDER BY card_printing.scryfall_id`);
    const expected = kindsOfPrinting.map(priceOf);
    expect(found).toEqual(expected.map((price) => ({ alone: price, joined: price })));
  });

  const usdCases = COMPARISONS.flatMap((comparison) =>
    (FULL ? [1, 2, 3] : [1, 2]).map((number) => ({ comparison, number })),
  );
  it(`is what usd: and usdfoil: compare, a printing's and a copy's (216 printings by ${usdCases.length} tests)`, async () => {
    const usd = usdCases.map(({ comparison, number }) => termOf(`usd${comparison}${number}`));
    const usdFoil = usdCases.map(({ comparison, number }) =>
      conditionOf(`usdfoil${comparison}${number}`),
    );
    const found = await truths(database, tables, [
      ...usd.map((term) => termCondition(term, "printing", NOWHERE)),
      ...usdFoil,
    ]);
    expect(found).toEqual(
      kindsOfPrinting.map((kind) =>
        [priceOf(kind), priceIn(kind, "foil")].flatMap((price) =>
          usdCases.map(({ comparison, number }) => meets(price, comparison, number)),
        ),
      ),
    );
    const tests = usd.map((term) => sql`(${termCondition(term, "pair", NOWHERE)})`);
    const ofCopies = await database.rows<{ id: string; finish: Finish; found: boolean[] }>(sql`
      WITH ${relations}
      SELECT card_printing.scryfall_id AS id, stock_copy.finish,
        to_json(ARRAY[${sql.join(tests, sql`, `)}]) AS found
      FROM card_printing JOIN (
        SELECT scryfall_id, finish FROM card_printing, unnest(ARRAY['nonfoil', 'foil', 'etched']) AS finish
      ) AS stock_copy USING (scryfall_id)`);
    expect(ofCopies).toHaveLength(3 * 216);
    const kindOf = new Map(kindsOfPrinting.map((kind, i) => [id(i), kind]));
    for (const { id: scryfallId, finish, found: truth } of ofCopies) {
      const price = priceIn(kindOf.get(scryfallId)!, finish);
      expect(truth).toEqual(
        usdCases.map(({ comparison, number }) => meets(price, comparison, number)),
      );
    }
  });

  it("compares usd and usdfoil against a stat across every finish and price state (216 printings)", async () => {
    const POWERS: (number | null)[][] = [
      [2, null, null],
      [1, 3, null],
      [null, null, null],
    ];
    const powerOf = (i: number) => POWERS[i % POWERS.length]!;
    const statPrintingTable: MadeUpTable = {
      name: "card_printing",
      columns: { scryfall_id: "uuid", finishes: "jsonb", face_power: "numeric[]" },
      rows: kindsOfPrinting.map(({ finishes }, i) => ({
        scryfall_id: id(i),
        finishes,
        face_power: powerOf(i),
      })),
    };
    const statTables: [MadeUpTable, MadeUpTable] = [statPrintingTable, tables[1]];
    const statRelations = sql.join(statTables.map(madeUp), sql`, `);
    const meetsStat = (price: string | null, comparison: Comparison, stats: (number | null)[]) =>
      price !== null && stats.some((n) => n !== null && compare(Number(price), comparison, n));
    const usd = COMPARISONS.map((comparison) => termOf(`usd${comparison}pow`));
    const usdFoil = COMPARISONS.map((comparison) => conditionOf(`usdfoil${comparison}pow`));
    const found = await truths(database, statTables, [
      ...usd.map((term) => termCondition(term, "printing", NOWHERE)),
      ...usdFoil,
    ]);
    expect(found).toEqual(
      kindsOfPrinting.map((kind, i) =>
        [priceOf(kind), priceIn(kind, "foil")].flatMap((price) =>
          COMPARISONS.map((comparison) => meetsStat(price, comparison, powerOf(i))),
        ),
      ),
    );
    const tests = usd.map((term) => sql`(${termCondition(term, "pair", NOWHERE)})`);
    const ofCopies = await database.rows<{ id: string; finish: Finish; found: boolean[] }>(sql`
      WITH ${statRelations}
      SELECT card_printing.scryfall_id AS id, stock_copy.finish,
        to_json(ARRAY[${sql.join(tests, sql`, `)}]) AS found
      FROM card_printing JOIN (
        SELECT scryfall_id, finish FROM card_printing, unnest(ARRAY['nonfoil', 'foil', 'etched']) AS finish
      ) AS stock_copy USING (scryfall_id)`);
    expect(ofCopies).toHaveLength(3 * 216);
    const indexOf = new Map(kindsOfPrinting.map((_, i) => [id(i), i]));
    for (const { id: scryfallId, finish, found: truth } of ofCopies) {
      const i = indexOf.get(scryfallId)!;
      const price = priceIn(kindsOfPrinting[i]!, finish);
      expect(truth).toEqual(
        COMPARISONS.map((comparison) => meetsStat(price, comparison, powerOf(i))),
      );
    }
  });

  // cheapest:usd reads the nonfoil price, else the foil, and leaves out printings in a
  // memorabilia set when it looks for the lowest, but finds one at that price.
  const kindsForUsd = STATES.flatMap((state) =>
    (state === "shown" ? sequences([null, "1.00", "3.00"], 2) : [["1.00"], ["3.00"]]).flatMap(
      ([nonfoil = null, foil = null]) =>
        [false, true].map((memorabilia) => ({
          ...{ state, memorabilia },
          prices: [nonfoil, foil, "0.50"],
        })),
    ),
  );
  const mostPrinted = FULL ? 3 : 2;
  it(`is a card's lowest for cheapest:usd (every card of up to ${mostPrinted} of ${kindsForUsd.length} printings)`, async () => {
    const every = upTo(kindsForUsd, mostPrinted).filter((printed) => printed.length > 0);
    const setOf = (memorabilia: boolean) => syntheticId(memorabilia ? 900_001 : 900_002);
    const usd = ({ prices }: { prices: (string | null)[] }) => prices[0] ?? prices[1] ?? null;
    // A made-up table has no index, so a query of many cards is slow.
    const CARDS_A_QUERY = 100;
    for (let from = 0; from < every.length; from += CARDS_A_QUERY) {
      const group = every.slice(from, from + CARDS_A_QUERY);
      const each = group.flatMap((printed, card) => printed.map((kind) => ({ ...kind, card })));
      const found = await truths(
        database,
        [
          {
            name: "card_printing",
            columns: {
              ...{ scryfall_id: "uuid", oracle_id: "uuid", finishes: "jsonb", set_id: "uuid" },
              ...{ set_code: "text", ...stateColumns },
            },
            rows: each.map(({ card, memorabilia, state }, i) => ({
              ...inState(state),
              scryfall_id: id(i),
              oracle_id: syntheticId(1_000_000 + card),
              finishes: FINISHES,
              set_id: setOf(memorabilia),
              set_code: memorabilia ? "mem" : "exp",
            })),
          },
          priceTable(each),
          {
            name: "card_set",
            columns: {
              ...{ scryfall_id: "uuid", code: "text", former_codes: "text[]", set_type: "text" },
            },
            rows: [true, false].map((memorabilia) => ({
              scryfall_id: setOf(memorabilia),
              code: memorabilia ? "mem" : "exp",
              former_codes: [],
              set_type: memorabilia ? "memorabilia" : "expansion",
            })),
          },
        ],
        [conditionOf("cheapest:usd")],
      );
      const lowestOf = group.map((printed) =>
        printed
          .filter(({ memorabilia, state }) => !memorabilia && state === "shown")
          .map(usd)
          .filter((price) => price !== null)
          .sort()
          .at(0),
      );
      const wrong = each.filter((printing, i) => {
        const price = usd(printing);
        const lowest = price !== null && price === lowestOf[printing.card];
        return found[i]![0] !== (lowest && printing.state === "shown");
      });
      expect(wrong).toEqual([]);
    }
  }, 300_000);
});
