import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Area } from "@/db/geography";
import { printingMarketPrices } from "@/db/prices";
import type { Db } from "@/db/query";
import type { Finish } from "@/db/schema";
import {
  emptyCatalogue,
  fill,
  found,
  idsOf,
  madePrinting,
  pictureIdOf,
  printingIdOf,
  undone,
  type Catalogue,
  type MadePrinting,
  type MadeSet,
  type MadeStock,
} from "./sql-results-catalogue";
import {
  byEach,
  cardOf,
  databaseRuns,
  groupBy,
  inDirection,
  inOrderOf,
  marketPrice,
  pickOrder,
  PREFERENCES,
  priceIn,
} from "./sql-results-model";

const here = emptyCatalogue();

const inCatalogue = <T>(catalogue: Catalogue, work: (tx: Db) => Promise<T>) =>
  undone(here.database, async (tx) => {
    await fill(tx, catalogue);
    return work(tx);
  });

const FINISHES: Finish[] = ["nonfoil", "foil", "etched"];
const SHOPS = ["test-downtown", "test-midtown", "test-oklahoma-city", "test-unlisted"];
const SETS: MadeSet[] = [
  { code: "aaa", type: "expansion" },
  { code: "bbb", type: "promo" },
  { code: "ust", type: "funny" },
  { code: "hho", type: "funny" },
];

const copySpec = fc.record({
  shop: fc.constantFrom(...SHOPS),
  finish: fc.constantFrom(...FINISHES),
  condition: fc.constantFrom("near_mint", "damaged"),
  lang: fc.constantFrom("en", "en", "ja"),
  shopPrice: fc.constantFrom(null, "0.50", "2.00", "10.00"),
  inStock: fc.constantFrom(true, true, true, false),
});
const copiesSpec = fc.uniqueArray(copySpec, {
  maxLength: 5,
  selector: ({ shop, finish, condition, lang }) => `${shop} ${finish} ${condition} ${lang}`,
});
const pricesSpec = fc.record(
  Object.fromEntries(
    FINISHES.map((finish) => [finish, fc.constantFrom(null, "0.01", "2.00", "2.00", "10.00")]),
  ) as Record<Finish, fc.Arbitrary<string | null>>,
);
const pricesOf = (scryfallId: string, prices: Record<Finish, string | null>) =>
  FINISHES.flatMap((finish) => {
    const price = prices[finish];
    return price === null ? [] : [{ scryfallId, finish, price }];
  });

describe("a printing Scryfall no longer lists", () => {
  const spec = fc.record({
    card: fc.nat(5),
    missing: fc.constantFrom(true, false, false),
    set: fc.constantFrom("aaa", "bbb", "hho"),
    joke: fc.boolean(),
    released_at: fc.constantFrom("2001-01-01", "2015-01-01"),
    rarity: fc.constantFrom("common", "rare"),
    promo: fc.boolean(),
    related: fc.boolean(),
    art: fc.nat(2),
    prices: pricesSpec,
    copies: copiesSpec,
  });
  const words = [
    ...["game:paper", "prints=1", "prints>1", "sets=1", "paperprints=2", "papersets=1"],
    ...["in:aaa", "in:rare", "is:unique", "is:reprint", "new:rarity", "new:art", "cheapest:usd"],
    ...["illustrations>1", "s:bbb", "usd<5", "is:foil", "lang:ja", "shopprice<5", "is:promo"],
    ...["is:related", "is:funny", "is:extra"],
  ];
  const term = fc
    .tuple(fc.constantFrom("", "", "-"), fc.constantFrom(...words))
    .map((parts) => parts.join(""));
  // Naming a set shows its extras, by a missing printing too (test/search-extras.test.ts),
  // so those searches ask for every extra.
  const text = fc
    .record({
      terms: fc.array(term, { minLength: 1, maxLength: 2 }),
      join: fc.constantFrom(" ", " or "),
      unique: fc.constantFrom("cards", "prints", "art"),
      prefer: fc.constantFrom(...PREFERENCES),
      order: fc.constantFrom("name", "usd", "shopprice", "released"),
    })
    .map(
      ({ terms, join, unique, prefer, order }) =>
        `(${terms.join(join)}) unique:${unique} prefer:${prefer} order:${order} include:unstocked${terms.some((each) => each.endsWith("s:bbb")) ? " include:extras" : ""}`,
    );

  it("changes no search: every answer is as if it and its copies had never been here (#82)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(spec, { minLength: 1, maxLength: 20, size: "max" }),
        fc.array(text, { minLength: 4, maxLength: 4 }),
        async (specs, texts) => {
          const printings = specs.map((each, n) =>
            madePrinting(printingIdOf(n), each.card, {
              ...{ set: each.set, released_at: each.released_at, rarity: each.rarity },
              ...{ promo: each.promo, reprint: n % 2 === 0, finishes: FINISHES },
              ...{ illustration_id: pictureIdOf(each.art), collector_number: String(n) },
              legalities: { vintage: each.joke ? "not_legal" : "legal" },
              ...(each.related && {
                all_parts: [{ id: printingIdOf(9_999), name: "Elf", component: "token" }],
              }),
            }),
          );
          const missing = printings.filter((_, n) => specs[n]!.missing).map(({ id }) => id);
          const gone = new Set(missing);
          const stock = specs.flatMap(({ copies }, n) =>
            copies.map((copy) => ({ ...copy, scryfallId: printings[n]!.id })),
          );
          const prices = specs.flatMap((each, n) => pricesOf(printings[n]!.id, each.prices));
          const answers = (catalogue: Catalogue) =>
            inCatalogue({ sets: SETS, ...catalogue }, async (tx) => {
              const all = [];
              for (const each of texts) all.push(await found(tx, each));
              return all;
            });
          const kept = <T extends { scryfallId: string }>(rows: T[]) =>
            rows.filter(({ scryfallId }) => !gone.has(scryfallId));
          const marked = await answers({ printings, missing, stock, prices });
          const deleted = await answers({
            printings: printings.filter(({ id }) => !gone.has(id)),
            stock: kept(stock),
            prices: kept(prices),
          });
          texts.forEach((each, n) => expect(marked[n], each).toEqual(deleted[n]));
        },
      ),
      databaseRuns(12),
    );
  });
});

describe("a market price stored for a finish the printing no longer comes in", () => {
  const spec = fc.record({
    card: fc.nat(6),
    finishes: fc.subarray(FINISHES),
    prices: pricesSpec,
    copies: copiesSpec,
  });
  type Test = (printing: MadePrinting, catalogue: Catalogue) => boolean;
  const under = (price: number | null) => price !== null && price < 5;
  const words: [string, Test][] = [
    ["usdfoil<5", (printing, { prices }) => under(priceIn(printing, "foil", prices))],
    ["-usdfoil<5", (printing, { prices }) => !under(priceIn(printing, "foil", prices))],
    [
      "cheapest:usd",
      // As on Scryfall, it never reads an etched price.
      (printing, { printings, prices }) => {
        const price = (each: MadePrinting) => marketPrice(each, prices, ["nonfoil", "foil"]);
        const own = price(printing);
        const others = printings.filter((other) => cardOf(other) === cardOf(printing));
        return own !== null && others.every((other) => own <= (price(other) ?? own));
      },
    ],
  ];

  it("is never read: every price is one in a finish it lists, its nonfoil before its foil before its etched (LCB-360, #895)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(spec, { minLength: 1, maxLength: 24, size: "max" }),
        async (specs) => {
          const printings = specs.map(({ card, finishes }, n) =>
            madePrinting(printingIdOf(n), card, { finishes, collector_number: String(n) }),
          );
          const prices = specs.flatMap((each, n) => pricesOf(printings[n]!.id, each.prices));
          const stock = specs.flatMap(({ copies }, n) =>
            copies.map((copy) => ({ ...copy, scryfallId: printings[n]!.id })),
          );
          const catalogue = { sets: SETS, printings, prices, stock };
          const price = (printing: MadePrinting) => marketPrice(printing, prices);
          const counted = ({ shop, inStock }: MadeStock) => shop !== "test-unlisted" && inStock;
          await inCatalogue(catalogue, async (tx) => {
            const finds = async (text: string) =>
              idsOf(await found(tx, `${text} include:unstocked unique:prints`));
            for (const [text, holds] of words) {
              const expected = printings.filter((each) => holds(each, catalogue));
              expect((await finds(text)).sort(), text).toEqual(expected.map(({ id }) => id));
            }

            // usd reads a copy's price in its own finish, else the printing's one price.
            const cheap = printings.filter((printing) => {
              const copies = stock.filter(
                (copy) => copy.scryfallId === printing.id && counted(copy),
              );
              return (
                under(price(printing)) ||
                copies.some(({ finish }) => under(priceIn(printing, finish, prices)))
              );
            });
            expect((await finds("usd<5")).sort()).toEqual(cheap.map(({ id }) => id));

            for (const direction of ["asc", "desc"] as const) {
              const sorted = await finds(`game:paper order:usd direction:${direction}`);
              const shown = sorted.map((id) => price(printings.find((each) => each.id === id)!));
              // No price counts as below every one.
              const expected = printings
                .map(price)
                .sort(inDirection(direction, (each) => each ?? -1));
              expect(shown, direction).toEqual(expected);
            }

            for (const [prefer, step] of [
              ["usd-low", (each: MadePrinting) => price(each)],
              ["usd-high", (each: MadePrinting) => (price(each) === null ? null : -price(each)!)],
            ] as const) {
              const cards = groupBy(printings, cardOf);
              const shown = await found(tx, `game:paper prefer:${prefer} include:unstocked`);
              for (const id of idsOf(shown)) {
                const printing = printings.find((each) => each.id === id)!;
                const stocked = (each: MadePrinting) =>
                  stock.some((copy) => copy.scryfallId === each.id && counted(copy));
                const first = inOrderOf((each: MadePrinting) => !stocked(each), step);
                const best = cards.get(cardOf(printing))!.toSorted(first)[0]!;
                expect(price(printing), prefer).toEqual(price(best));
              }
            }

            const listed = await printingMarketPrices(
              tx,
              printings.map(({ id }) => id),
            );
            for (const printing of printings) {
              const own = Object.entries(listed.get(printing.id) ?? {});
              const read = own.map(([finish, { price: amount }]) => [finish, Number(amount)]);
              const expected = FINISHES.flatMap((finish) => {
                const amount = priceIn(printing, finish, prices);
                return amount === null ? [] : [[finish, amount]];
              });
              expect(Object.fromEntries(read)).toEqual(Object.fromEntries(expected));
            }
          });
        },
      ),
      databaseRuns(12),
    );
  });
});

describe("a search with words about copies", () => {
  // Null is SQL's: a word only a copy answers, asked of a printing alone.
  type Truth = boolean | null;
  interface Made {
    printings: MadePrinting[];
    prices: NonNullable<Catalogue["prices"]>;
  }
  interface Word {
    text: string;
    printing: (printing: MadePrinting, made: Made) => Truth;
    copy: (copy: MadeStock, printing: MadePrinting, made: Made) => Truth;
  }
  const ofPrinting = (text: string, holds: (printing: MadePrinting) => boolean): Word => ({
    text,
    printing: holds,
    copy: (_, printing) => holds(printing),
  });
  const ofCopy = (text: string, holds: (copy: MadeStock) => boolean): Word => ({
    text,
    printing: () => null,
    copy: holds,
  });
  const ofFinish = (finish: Finish): Word => ({
    text: `is:${finish}`,
    printing: ({ finishes }) => finishes.includes(finish),
    copy: (copy) => copy.finish === finish,
  });
  const ofPrice = (text: string, meets: (price: number) => boolean): Word => {
    const test = (price: number | null) => price !== null && meets(price);
    return {
      text,
      printing: (printing, { prices }) => test(marketPrice(printing, prices)),
      copy: (copy, printing, { prices }) => test(priceIn(printing, copy.finish, prices)),
    };
  };
  const atMost = (limit: number) => (copy: MadeStock) =>
    copy.shopPrice !== null && Number(copy.shopPrice) <= limit;
  const WORDS: Word[] = [
    ofPrinting('!"Card 1"', ({ name }) => name === "Card 1"),
    ofPrinting("s:aaa", ({ set }) => set === "aaa"),
    ofPrinting("cn:3", ({ collector_number }) => collector_number === "3"),
    ofPrinting("game:paper", () => true),
    ...FINISHES.map(ofFinish),
    ofPrice("usd<5", (price) => price < 5),
    ofPrice("usd>5", (price) => price > 5),
    ofPrice("usd>100", (price) => price > 100),
    ofCopy("shopprice<=2", atMost(2)),
    ofCopy("shopprice<=0.5", atMost(0.5)),
    ofCopy('shop:"Test Midtown Cards"', ({ shop }) => shop === "test-midtown"),
    {
      text: "lang:ja",
      printing: ({ lang }) => lang === "ja",
      copy: (copy) => copy.lang === "ja",
    },
  ];

  type Tree = { negated: boolean } & ({ word: number } | { join: "and" | "or"; parts: Tree[] });
  const { tree } = fc.letrec<{ tree: Tree }>((tie) => ({
    tree: fc.oneof(
      { maxDepth: 2, withCrossShrink: true },
      fc.record({ negated: fc.constantFrom(false, false, true), word: fc.nat(WORDS.length - 1) }),
      fc.record({
        negated: fc.constantFrom(false, false, true),
        join: fc.constantFrom("and" as const, "or" as const),
        parts: fc.array(tie("tree"), { minLength: 2, maxLength: 3 }),
      }),
    ),
  }));
  const textOf = (part: Tree): string => {
    const minus = part.negated ? "-" : "";
    if ("word" in part) return minus + WORDS[part.word]!.text;
    const inside = part.parts.map(textOf).join(part.join === "or" ? " or " : " ");
    return `${minus}(${inside})`;
  };
  const truthOf = (part: Tree, ask: (word: Word) => Truth): Truth => {
    const plain = (): Truth => {
      if ("word" in part) return ask(WORDS[part.word]!);
      const truths = part.parts.map((inner) => truthOf(inner, ask));
      const settles = part.join === "or";
      if (truths.includes(settles)) return settles;
      return truths.includes(null) ? null : !settles;
    };
    const truth = plain();
    return part.negated && truth !== null ? !truth : truth;
  };

  // Each place's shops from the nearest, and how many are within each distance.
  const TULSA = { lat: 36.16, lng: -95.98 };
  const OKLAHOMA_CITY = { lat: 35.4676, lng: -97.5164 };
  const areas: [Area | undefined, string[]][] = [
    [undefined, ["test-downtown", "test-midtown", "test-oklahoma-city"]],
    [{ place: TULSA, miles: 2 }, ["test-downtown"]],
    [{ place: TULSA, miles: 20 }, ["test-downtown", "test-midtown"]],
    [{ place: OKLAHOMA_CITY, miles: 200 }, ["test-oklahoma-city", "test-midtown", "test-downtown"]],
    [{ place: { lat: 0, lng: 0 }, miles: 5 }, []],
  ];

  const spec = fc.record({
    card: fc.nat(7),
    set: fc.constantFrom("aaa", "bbb"),
    lang: fc.constantFrom("en", "en", "ja"),
    finishes: fc.subarray(FINISHES, { minLength: 1 }),
    prices: pricesSpec,
    copies: copiesSpec,
  });
  const asked = fc.record({
    tree,
    unique: fc.constantFrom("cards", "prints"),
    area: fc.constantFrom(...areas),
    page: fc.integer({ min: 1, max: 3 }),
    pageSize: fc.constantFrom(1, 2, 3, 175),
    includeUnstocked: fc.boolean(),
  });

  it("finds a printing that fits or has a copy that does, and shows each result's fitting copies' shops, nearest first, with the lowest price of each (#98, #895)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(spec, { minLength: 1, maxLength: 16, size: "max" }),
        fc.array(asked, { minLength: 6, maxLength: 6 }),
        async (specs, questions) => {
          const printings = specs.map(({ card, set, lang, finishes }, n) =>
            madePrinting(printingIdOf(n), card, {
              ...{ set, lang, finishes, collector_number: String(n + 1) },
            }),
          );
          const prices = specs.flatMap((each, n) => pricesOf(printings[n]!.id, each.prices));
          const stock: MadeStock[] = specs.flatMap(({ copies }, n) =>
            copies.map((copy) => ({ ...copy, scryfallId: printings[n]!.id })),
          );
          const catalogue = { sets: SETS, printings, prices, stock };
          await inCatalogue(catalogue, async (tx) => {
            for (const { tree: filter, unique, area, page, pageSize, ...options } of questions) {
              const [within, shops] = area;
              const fitting = printings.map((printing) =>
                stock.filter(
                  (copy) =>
                    copy.scryfallId === printing.id &&
                    copy.inStock &&
                    shops.includes(copy.shop) &&
                    truthOf(filter, (word) => word.copy(copy, printing, catalogue)) === true,
                ),
              );
              const copiesOf = new Map(printings.map(({ id }, n) => [id, fitting[n]!]));
              const matching = printings.filter(
                (printing) =>
                  copiesOf.get(printing.id)!.length > 0 ||
                  truthOf(filter, (word) => word.printing(printing, catalogue)) === true,
              );
              const inStock = ({ id }: MadePrinting) => copiesOf.get(id)!.length > 0;
              const pick = byEach(
                inOrderOf<MadePrinting>((printing) => !inStock(printing)),
                pickOrder("best", catalogue),
              );
              const groups = groupBy(matching, unique === "prints" ? ({ id }) => id : cardOf);
              const results = [...groups.values()].map((group) => ({
                shown: group.toSorted(pick)[0]!,
                copies: group.flatMap(({ id }) => copiesOf.get(id)!),
              }));
              const kept = results
                .filter(({ copies }) => options.includeUnstocked || copies.length > 0)
                .sort((a, b) =>
                  byEach(
                    inOrderOf<MadePrinting>(({ name }) => name),
                    pick,
                  )(a.shown, b.shown),
                );
              const expected = kept.slice((page - 1) * pageSize, page * pageSize);

              const text = `${textOf(filter)} unique:${unique}`;
              const answer = await found(tx, text, { ...options, area: within, page, pageSize });
              const lowest = (copies: MadeStock[]) => {
                const known = copies.flatMap(({ shopPrice }) => shopPrice ?? []);
                return known.sort((a, b) => Number(a) - Number(b))[0] ?? null;
              };
              expect(
                answer.cards.map(({ printing, inStock: stocked, shops: shown }) => ({
                  ...{ id: printing.scryfallId, stocked },
                  shops: shown.map(({ slug, lowestShopPrice }) => [slug, lowestShopPrice]),
                })),
                text,
              ).toEqual(
                expected.map(({ shown, copies }) => ({
                  ...{ id: shown.id, stocked: copies.length > 0 },
                  shops: shops
                    .map((slug) => [slug, copies.filter(({ shop }) => shop === slug)] as const)
                    .filter(([, own]) => own.length > 0)
                    .map(([slug, own]) => [slug, lowest(own)]),
                })),
              );
              expect([answer.total, answer.leftOut], text).toEqual([
                kept.length,
                results.length - kept.length,
              ]);
            }
          });
        },
      ),
      databaseRuns(12),
    );
  });
});
