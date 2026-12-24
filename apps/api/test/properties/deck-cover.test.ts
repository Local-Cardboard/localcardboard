import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { CopiesAtShop } from "@/db/stock";
import { coverDeck, type Need, type PrintingMode } from "@/lib/deck/cover";
import { moneyFromCents } from "@/lib/money";
import { runs } from "./runs";

// A stock line, before its shop and dates: which of a few cards' printings, how many
// copies (null when the shop gives no count) and the shop price in cents.
interface Line {
  shop: string;
  card: number;
  printing: number;
  quantity: number | null;
  cents: number | null;
}
interface Entry {
  card: number;
  // The printing it names, or none.
  printing: number | null;
  quantity: number;
}

const idOf = (card: number, printing: number) => `card-${card}-printing-${printing}`;
const stock = (lines: readonly Line[]): CopiesAtShop[] =>
  lines.map(({ shop, card, printing, quantity, cents }, n) => ({
    shop,
    cardKey: `card-${card}`,
    scryfallId: idOf(card, printing),
    setCode: "tst",
    collectorNumber: String(n),
    finish: "nonfoil",
    condition: "near_mint",
    lang: "en",
    quantity,
    shopPriceCents: cents,
    lastUpdated: new Date(0),
    madeUp: false,
  }));
const needsOf = (entries: readonly Entry[]): Need[] =>
  entries.map(({ card, printing, quantity }) => ({
    entry: { section: "main", quantity, name: `Card ${card}` },
    cardKey: `card-${card}`,
    printing: printing === null ? null : idOf(card, printing),
  }));

const SHOPS = ["a", "b"].map((slug) => ({ slug }));
const card = fc.nat({ max: 2 });
const printing = fc.nat({ max: 2 });
const line = (cents: fc.Arbitrary<number | null>, quantity: fc.Arbitrary<number | null>) =>
  fc.record({ shop: fc.constantFrom("a", "b"), card, printing, quantity, cents });
const entry = (quantity: fc.Arbitrary<number>) =>
  fc.record({ card, printing: fc.option(printing, { freq: 1 }), quantity });
const mode = fc.constantFrom<PrintingMode>("any", "exact");

// One shop's cover, by the plain rule: for each entry, one naming a printing first, look
// through every copy again and take the cheapest left, a copy with no price last and, at
// one price, a copy of the printing the entry names first.
function plainCover(entries: readonly Entry[], lines: readonly Line[], mode: PrintingMode) {
  const left = lines.map(({ quantity }) => quantity ?? 1);
  const answers = entries.map(() => ({ covered: 0, cents: 0n, unpriced: 0 }));
  const places = entries.map((_, n) => n);
  const order = [
    ...places.filter((n) => entries[n]!.printing !== null),
    ...places.filter((n) => entries[n]!.printing === null),
  ];
  for (const n of order) {
    const { card, printing, quantity } = entries[n]!;
    for (let copy = 0; copy < quantity; copy++) {
      let best = -1;
      const rank = (at: number) => [
        lines[at]!.cents === null ? 1 : 0,
        lines[at]!.cents ?? 0,
        lines[at]!.printing === printing ? 0 : 1,
      ];
      for (const at of lines.keys()) {
        const fits =
          left[at]! > 0 &&
          lines[at]!.card === card &&
          (mode === "any" || lines[at]!.printing === printing);
        if (!fits) continue;
        const difference =
          best < 0
            ? -1
            : (rank(at)
                .map((part, i) => part - rank(best)[i]!)
                .find(Boolean) ?? 0);
        if (difference < 0) best = at;
      }
      if (best < 0) break;
      left[best]!--;
      answers[n]!.covered++;
      if (lines[best]!.cents === null) answers[n]!.unpriced++;
      else answers[n]!.cents += BigInt(lines[best]!.cents!);
    }
  }
  return answers;
}

describe("a shop's cover of a deck", () => {
  it("is what looking through every copy again for each entry gives", () => {
    const lines = fc.array(
      line(
        fc.constantFrom(null, 0, 25, 25, 100, 101),
        fc.oneof(fc.constant(null), fc.constant(0), fc.integer({ min: 1, max: 9 })),
      ),
      { maxLength: 14 },
    );
    const entries = fc.array(entry(fc.integer({ min: 1, max: 6 })), { maxLength: 10 });
    fc.assert(
      fc.property(entries, lines, mode, (entries, lines, mode) => {
        const cover = coverDeck(needsOf(entries), stock(lines), SHOPS, mode);
        for (const { shop, needs, ...total } of cover.shops) {
          const own = lines.filter((each) => each.shop === shop.slug);
          const plain = plainCover(entries, own, mode);
          const sum = (of: (one: (typeof plain)[number]) => number) =>
            plain.reduce((all, one) => all + of(one), 0);
          expect(needs.map(({ covered }) => covered)).toEqual(plain.map(({ covered }) => covered));
          expect(
            needs.map(({ lines: taken }) =>
              taken.reduce(
                (cents, one) => cents + BigInt(one.copies) * BigInt(one.shopPriceCents ?? 0),
                0n,
              ),
            ),
          ).toEqual(plain.map(({ cents }) => cents));
          expect(total).toMatchObject({
            covered: sum(({ covered }) => covered),
            unpricedCopies: sum(({ unpriced }) => unpriced),
            pricedSubtotalCents: plain.reduce((all, { cents }) => all + cents, 0n),
          });
        }
      }),
      runs(400),
    );
  });

  it("reads each stock line a few times at most, however many entries want its card", () => {
    const sizes = fc.record({
      entries: fc.integer({ min: 300, max: 1_000 }),
      lines: fc.integer({ min: 300, max: 1_500 }),
      cards: fc.constantFrom(1, 1, 3, 500),
      copies: fc.constantFrom(1, 4, 99),
      mode,
      named: fc.boolean(),
    });
    fc.assert(
      fc.property(sizes, ({ entries, lines, cards, copies, mode, named }) => {
        let reads = 0;
        const counted = stock(
          Array.from({ length: lines }, (_, n) => ({
            shop: "a",
            card: n % cards,
            printing: n % 2,
            quantity: 1 + (n % 3),
            cents: (n * 7_919) % 1_000,
          })),
        ).map(
          (one) =>
            new Proxy(one, {
              get(target, key, receiver) {
                reads++;
                return Reflect.get(target, key, receiver);
              },
            }),
        );
        const wanted = needsOf(
          Array.from({ length: entries }, (_, n) => ({
            card: n % cards,
            printing: named ? n % 2 : null,
            quantity: copies,
          })),
        );
        coverDeck(wanted, counted, SHOPS, mode);
        // A sort reads each line about log2(lines) times over, and taking a copy reads a few.
        expect(reads).toBeLessThan(12 * lines * Math.log2(lines) + 40 * entries);
      }),
      {
        ...runs(30),
        examples: [
          [{ entries: 1_000, lines: 1_500, cards: 1, copies: 4, mode: "any", named: false }],
        ],
      },
    );
  });

  it("adds up its shop prices exactly, past what a number holds", () => {
    // $99,999,999.99, the most a stock line's shop price holds.
    const DEAREST = 9_999_999_999;
    const cents = fc.oneof(
      { weight: 3, arbitrary: fc.integer({ min: DEAREST - 9, max: DEAREST }) },
      { weight: 1, arbitrary: fc.integer({ min: 1, max: DEAREST }) },
    );
    const quantity = fc.oneof(
      fc.integer({ min: 1, max: 400_000 }),
      fc.integer({ min: 900_000, max: 1_000_000 }),
    );
    const lines = fc.array(fc.tuple(cents, quantity), { minLength: 1, maxLength: 4 });
    let pastExact = 0;
    fc.assert(
      fc.property(fc.integer({ min: 850, max: 1_000 }), lines, (entries, prices) => {
        const { shops } = coverDeck(
          needsOf(
            Array.from({ length: entries }, () => ({ card: 0, printing: null, quantity: 999 })),
          ),
          stock(
            prices.map(([cents, quantity], n) => ({
              shop: "a",
              card: 0,
              printing: n,
              quantity,
              cents,
            })),
          ),
          [{ slug: "a" }],
          "any",
        );
        // Buy the cheapest first until the deck is full.
        let wanted = BigInt(entries * 999);
        let total = 0n;
        for (const [price, quantity] of prices.toSorted(([a], [b]) => a - b)) {
          const bought = wanted < BigInt(quantity) ? wanted : BigInt(quantity);
          total += bought * BigInt(price);
          wanted -= bought;
        }
        if (total > BigInt(Number.MAX_SAFE_INTEGER)) pastExact++;
        const subtotal = shops[0]!.pricedSubtotalCents;
        expect(subtotal).toBe(total);
        const printed = moneyFromCents(subtotal);
        expect(printed).toMatch(/^\d+\.\d\d$/);
        expect(BigInt(printed.replace(".", ""))).toBe(total);
      }),
      { ...runs(60), examples: [[903, [[DEAREST, 903 * 999]]]] },
    );
    expect(pastExact).toBeGreaterThan(0);
  });
});
