import { describe, expect, it } from "vitest";
import type { CopiesAtShop } from "@/db/stock";
import {
  coverDeck,
  PRINTING_MODES,
  type Need,
  type PrintingMode,
  type TakenLine,
} from "@/lib/deck/cover";

const BOLT = "bolt-card";
const SHOCK = "shock-card";
const M11 = "bolt-m11";
const LEA = "bolt-lea";
const M21 = "shock-m21";
const ARRIVED = new Date("2026-11-03T08:00:00Z");

const need = (cardKey: string, quantity: number, printing: string | null = null): Need => ({
  entry: { section: "main", quantity, name: cardKey },
  cardKey,
  printing,
});

const copies = (
  shop: string,
  scryfallId: string,
  quantity: number | null,
  shopPriceCents: number | null,
  line: Partial<CopiesAtShop> = {},
): CopiesAtShop => ({
  shop,
  cardKey: scryfallId.startsWith("bolt") ? BOLT : SHOCK,
  scryfallId,
  setCode: scryfallId.split("-")[1]!,
  collectorNumber: "7",
  finish: "nonfoil",
  condition: "near_mint",
  lang: "en",
  quantity,
  shopPriceCents,
  lastUpdated: ARRIVED,
  madeUp: false,
  ...line,
});

const taken = (
  scryfallId: string,
  takenCopies: number,
  shopPriceCents: number | null,
  line: Partial<TakenLine> = {},
): TakenLine => ({
  scryfallId,
  setCode: scryfallId.split("-")[1]!,
  collectorNumber: "7",
  finish: "nonfoil",
  condition: "near_mint",
  lang: "en",
  shopPriceCents,
  lastUpdated: ARRIVED,
  madeUp: false,
  copies: takenCopies,
  ...line,
});

const downtown = { slug: "downtown", distanceMiles: 0.7 };
const midtown = { slug: "midtown", distanceMiles: 5.6 };

function coverAt(needs: Need[], lines: CopiesAtShop[], mode: PrintingMode = "any") {
  const [cover] = coverDeck(needs, lines, [downtown], mode).shops;
  const { covered, mayHaveMore, pricedSubtotalCents, unpricedCopies } = cover!;
  const needCovers = cover!.needs.map(({ covered, mayHaveMore, hasExactPrinting }) => ({
    covered,
    mayHaveMore,
    hasExactPrinting,
  }));
  return { covered, mayHaveMore, pricedSubtotalCents, unpricedCopies, needs: needCovers };
}

describe("a shop's cover of a deck list's copies", () => {
  it("takes any printing's copies, cheapest first, in whole cents", () => {
    const cover = coverAt(
      [need(BOLT, 3)],
      [copies("downtown", LEA, 2, 50_000), copies("downtown", M11, 2, 125)],
    );
    expect(cover).toEqual({
      covered: 3,
      mayHaveMore: false,
      pricedSubtotalCents: 2n * 125n + 50_000n,
      unpricedCopies: 0,
      needs: [{ covered: 3, mayHaveMore: false, hasExactPrinting: false }],
    });
  });

  it("takes the printing the entry names first among copies at one shop price", () => {
    const lines = [copies("downtown", LEA, 1, 100), copies("downtown", M11, 1, 100)];
    const named = coverDeck([need(BOLT, 1, M11)], lines, [downtown], "any");
    expect(named.shops[0]!.needs[0]).toMatchObject({
      covered: 1,
      hasExactPrinting: true,
      lines: [{ scryfallId: M11 }],
    });
    // Two needs share the shop's copies of the card: the one naming m11 gets m11 though
    // it comes second, so the one naming nothing gets lea at the same price.
    const shared = coverAt([need(BOLT, 1), need(BOLT, 1, M11)], lines);
    expect(shared.covered).toBe(2);
    expect(shared.needs.map(({ hasExactPrinting }) => hasExactPrinting)).toEqual([false, true]);
  });

  it("gives each entry the printing it names when they cost the same, before any takes another", () => {
    // The first entry wants one m11 more than the shop has. It takes a copy the others can
    // spare: the 10e nobody names, then the second lea.
    const TENTH = "bolt-10e";
    const cases: { needs: Need[]; stock: [string, number][] }[] = [
      {
        needs: [need(BOLT, 2, M11), need(BOLT, 1, LEA)],
        stock: [
          [LEA, 1],
          [TENTH, 1],
          [M11, 1],
        ],
      },
      {
        needs: [need(BOLT, 2, M11), need(BOLT, 1, LEA), need(BOLT, 1, TENTH)],
        stock: [
          [M11, 1],
          [LEA, 2],
          [TENTH, 1],
        ],
      },
    ];
    for (const { needs, stock } of cases) {
      for (const order of [stock, stock.toReversed()]) {
        const lines = order.map(([printing, count]) => copies("downtown", printing, count, 100));
        const [first, ...others] = coverDeck(needs, lines, [downtown], "any").shops[0]!.needs;
        expect(first).toMatchObject({ covered: 2, lines: [{ scryfallId: M11, copies: 1 }, {}] });
        for (const { need, lines } of others) {
          expect(lines).toEqual([taken(need.printing!, 1, 100)]);
        }
      }
    }
  });

  it("shares one card's copies among the entries asking for it", () => {
    const cover = coverAt(
      [need(BOLT, 2, M11), need(BOLT, 2, LEA)],
      [copies("downtown", M11, 3, 100)],
    );
    expect(cover.needs.map(({ covered }) => covered)).toEqual([2, 1]);
    expect(cover.covered).toBe(3);
  });

  it("counts a line with no count as one copy that may be more, only when short", () => {
    const lines = [copies("downtown", M11, null, 100)];
    expect(coverAt([need(BOLT, 1)], lines)).toMatchObject({ covered: 1, mayHaveMore: false });
    expect(coverAt([need(BOLT, 4)], lines)).toMatchObject({
      covered: 1,
      mayHaveMore: true,
      pricedSubtotalCents: 100n,
      needs: [{ covered: 1, mayHaveMore: true }],
    });
  });

  it("counts copies with no shop price apart, after every priced copy", () => {
    const lines = [copies("downtown", LEA, 5, null), copies("downtown", M11, 1, 9_999)];
    expect(coverAt([need(BOLT, 3)], lines)).toMatchObject({
      covered: 3,
      pricedSubtotalCents: 9_999n,
      unpricedCopies: 2,
    });
  });

  it("keeps the subtotal exact to the cent for the largest deck list at the dearest shop price", () => {
    // 903 entries of 999 copies at $99,999,999.99, the most a stock line's shop price
    // holds: past 2^53 cents, where a number rounds to an even neighbour.
    const needs = Array.from({ length: 903 }, () => need(BOLT, 999));
    const cover = coverAt(needs, [copies("downtown", M11, 903 * 999, 9_999_999_999)]);
    expect(cover.covered).toBe(903 * 999);
    expect(cover.pricedSubtotalCents).toBe(9_020_969_999_097_903n);
    // The deck list's most entries, each of its most copies.
    const most = Array.from({ length: 1_000 }, () => need(BOLT, 999));
    const mostCover = coverAt(most, [copies("downtown", M11, 1_000 * 999, 9_999_999_999)]);
    expect(mostCover.pricedSubtotalCents).toBe(9_989_999_999_001_000n);
  });

  it("costs nothing when no copy it covers has a shop price", () => {
    expect(coverAt([need(BOLT, 3)], [copies("downtown", LEA, 5, null)])).toMatchObject({
      covered: 3,
      pricedSubtotalCents: 0n,
      unpricedCopies: 3,
    });
  });

  it("covers nothing of a card the shop has no copies of", () => {
    expect(coverAt([need(SHOCK, 2)], [copies("downtown", M11, 4, 100)])).toEqual({
      covered: 0,
      mayHaveMore: false,
      pricedSubtotalCents: 0n,
      unpricedCopies: 0,
      needs: [{ covered: 0, mayHaveMore: false, hasExactPrinting: false }],
    });
  });
});

describe("the stock lines a shop's cover takes", () => {
  const linesAt = (needs: Need[], lines: CopiesAtShop[], mode: PrintingMode = "any") =>
    coverDeck(needs, lines, [downtown], mode).shops[0]!.needs.map((cover) => cover.lines);
  const copiesIn = (lines: TakenLine[]) => lines.reduce((sum, line) => sum + line.copies, 0);

  it("are listed for each entry, cheapest first, their copies summing to the copies covered", () => {
    const lines = [
      copies("downtown", LEA, 2, 50_000),
      copies("downtown", M11, 1, 300, { finish: "foil", lang: "ja" }),
      copies("downtown", M11, 2, 125, { condition: "lightly_played", collectorNumber: "149" }),
    ];
    const [cover] = coverDeck([need(BOLT, 4), need(SHOCK, 1)], lines, [downtown], "any").shops;
    const [bolt, shock] = cover!.needs;
    expect(bolt!.lines).toEqual([
      taken(M11, 2, 125, { condition: "lightly_played", collectorNumber: "149" }),
      taken(M11, 1, 300, { finish: "foil", lang: "ja" }),
      taken(LEA, 1, 50_000),
    ]);
    expect(copiesIn(bolt!.lines)).toBe(bolt!.covered);
    expect(bolt!.covered).toBe(4);
    expect(shock!.lines).toEqual([]);
  });

  it("each list the copies they took of a line two entries share", () => {
    const lines = [copies("downtown", M11, 3, 100)];
    expect(linesAt([need(BOLT, 2), need(BOLT, 2)], lines)).toEqual([
      [taken(M11, 2, 100)],
      [taken(M11, 1, 100)],
    ]);
  });

  it("price their copies to the shop's subtotal, and count the unpriced ones apart", () => {
    const lines = [
      copies("downtown", M11, 2, 125),
      copies("downtown", LEA, 5, null),
      copies("downtown", M21, 4, 40),
      copies("downtown", M21, 1, 35, { condition: "damaged" }),
    ];
    const [cover] = coverDeck([need(BOLT, 3), need(SHOCK, 3)], lines, [downtown], "any").shops;
    const takenLines = cover!.needs.flatMap((need) => need.lines);
    const priced = takenLines.filter((line) => line.shopPriceCents !== null);
    const pricedCents = priced.reduce(
      (sum, line) => sum + BigInt(line.copies) * BigInt(line.shopPriceCents!),
      0n,
    );
    expect(pricedCents).toBe(cover!.pricedSubtotalCents);
    expect(cover!.pricedSubtotalCents).toBe(2n * 125n + 35n + 2n * 40n);
    expect(copiesIn(takenLines.filter((line) => line.shopPriceCents === null))).toBe(
      cover!.unpricedCopies,
    );
    expect(cover!.unpricedCopies).toBe(1);
  });

  it("say when a line has no shop price, listing it after every priced line", () => {
    const lines = [copies("downtown", LEA, 5, null), copies("downtown", M11, 1, 9_999)];
    expect(linesAt([need(BOLT, 3)], lines)).toEqual([[taken(M11, 1, 9_999), taken(LEA, 2, null)]]);
  });

  it("with exact printings, are only of the printing the entry names", () => {
    const lines = [
      copies("downtown", LEA, 4, 100),
      copies("downtown", M11, 1, 500),
      copies("downtown", M11, 2, 700, { finish: "foil" }),
    ];
    expect(linesAt([need(BOLT, 3, M11)], lines, "exact")).toEqual([
      [taken(M11, 1, 500), taken(M11, 2, 700, { finish: "foil" })],
    ]);
    expect(linesAt([need(BOLT, 3, M11)], lines, "any")).toEqual([[taken(LEA, 3, 100)]]);
  });

  it("give one copy from a line with no count", () => {
    const lines = [copies("downtown", M11, null, 100), copies("downtown", LEA, null, 200)];
    expect(linesAt([need(BOLT, 4)], lines)).toEqual([[taken(M11, 1, 100), taken(LEA, 1, 200)]]);
  });
});

// Every other request waits while a cover is worked out, so keep the work on each line small.
describe.each(PRINTING_MODES)("a deck of 1,000 entries, %s", (mode) => {
  it.each([
    { named: "cards", cardOf: (n: number) => `card-${n}` },
    { named: "printings of one card", cardOf: () => BOLT },
  ])("reads each stock line a few times when it names 1,000 $named", ({ cardOf }) => {
    let reads = 0;
    const get = (line: CopiesAtShop, field: string | symbol) => {
      reads++;
      return Reflect.get(line, field);
    };
    const numbers = Array.from({ length: 1_000 }, (_, n) => n);
    const lines = numbers.map((n) =>
      copies("downtown", `printing-${n}`, 1, 100, { cardKey: cardOf(n) }),
    );
    const needs = numbers.map((n) => need(cardOf(n), 1, `printing-${n}`));
    const counted = lines.map((line) => new Proxy(line, { get }));
    expect(coverAt(needs, counted, mode).covered).toBe(1_000);
    expect(reads / lines.length).toBeLessThan(200);
  });
});

describe("exact printings", () => {
  const lines = [
    copies("downtown", LEA, 4, 100),
    copies("downtown", M11, 1, 500),
    copies("downtown", M21, 3, 100),
  ];

  it("count only the printing each entry names", () => {
    const cover = coverAt([need(BOLT, 2, M11), need(SHOCK, 2, M21)], lines, "exact");
    expect(cover.needs).toEqual([
      { covered: 1, mayHaveMore: false, hasExactPrinting: true },
      { covered: 2, mayHaveMore: false, hasExactPrinting: true },
    ]);
    expect(cover.pricedSubtotalCents).toBe(500n + 2n * 100n);
  });

  it("cover none of an entry naming no printing, which is the deck's shortfall", () => {
    const deck = coverDeck([need(BOLT, 3), need(SHOCK, 1, M21)], lines, [downtown], "exact");
    expect(deck.exactShortfall).toBe(3);
    expect(deck.shops[0]!.covered).toBe(1);
    expect(coverDeck([need(BOLT, 3)], lines, [downtown], "any").exactShortfall).toBe(0);
  });

  it("share one printing's copies among the entries naming it", () => {
    const cover = coverAt([need(SHOCK, 2, M21), need(SHOCK, 2, M21)], lines, "exact");
    expect(cover.needs.map(({ covered }) => covered)).toEqual([2, 1]);
  });
});

describe("the counted shops", () => {
  it("come by copies covered, most first, then nearest, then by slug", () => {
    const shops = [
      { slug: "far", distanceMiles: 30 },
      { slug: "near-b", distanceMiles: 2 },
      { slug: "near-a", distanceMiles: 2 },
      { slug: "west", distanceMiles: 1.5 },
      { slug: "nearest", distanceMiles: 1 },
    ];
    const lines = [
      copies("far", M11, 2, 100),
      copies("near-a", M11, 1, 100),
      copies("near-b", M11, 1, 100),
      copies("west", M11, 1, 100),
    ];
    const ranked = coverDeck([need(BOLT, 2)], lines, shops, "any").shops;
    expect(ranked.map(({ shop, covered }) => `${shop.slug} ${covered}`)).toEqual([
      "far 2",
      "west 1",
      "near-a 1",
      "near-b 1",
      "nearest 0",
    ]);
  });

  it("come by slug on a tie without a search area", () => {
    const lines = [copies("midtown", M11, 1, 100), copies("downtown", M11, 1, 100)];
    const shops = [{ slug: "midtown" }, { slug: "downtown" }];
    const ranked = coverDeck([need(BOLT, 1)], lines, shops, "any").shops;
    expect(ranked.map(({ shop }) => shop.slug)).toEqual(["downtown", "midtown"]);
  });

  it("each count their own copies", () => {
    const lines = [copies("downtown", M11, 1, 100), copies("midtown", M11, 3, 200)];
    const ranked = coverDeck([need(BOLT, 2)], lines, [downtown, midtown], "any").shops;
    expect(
      ranked.map(({ shop, covered, pricedSubtotalCents }) => [
        shop.slug,
        covered,
        pricedSubtotalCents,
      ]),
    ).toEqual([
      ["midtown", 2, 400n],
      ["downtown", 1, 100n],
    ]);
  });
});
