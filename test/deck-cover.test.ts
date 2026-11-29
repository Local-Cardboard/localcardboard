import { describe, expect, it } from "vitest";
import { type Copies, coverDeck, type Need, type PrintingMode } from "@/lib/deck/cover";

const BOLT = "bolt-card";
const SHOCK = "shock-card";
const M11 = "bolt-m11";
const LEA = "bolt-lea";
const M21 = "shock-m21";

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
): Copies => ({
  shop,
  cardKey: scryfallId.startsWith("bolt") ? BOLT : SHOCK,
  scryfallId,
  quantity,
  shopPriceCents,
});

const downtown = { slug: "downtown", distanceMiles: 0.7 };
const midtown = { slug: "midtown", distanceMiles: 5.6 };

function coverAt(needs: Need[], lines: Copies[], mode: PrintingMode = "any") {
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
    expect(named.shops[0]!.needs[0]).toMatchObject({ covered: 1, hasExactPrinting: true });
    // Two needs share the shop's copies of the card: the one naming m11 gets m11 though
    // it comes second, so the one naming nothing gets lea at the same price.
    const shared = coverAt([need(BOLT, 1), need(BOLT, 1, M11)], lines);
    expect(shared.covered).toBe(2);
    expect(shared.needs.map(({ hasExactPrinting }) => hasExactPrinting)).toEqual([false, true]);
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
      { slug: "nearest", distanceMiles: 1 },
    ];
    const lines = [
      copies("far", M11, 2, 100),
      copies("near-a", M11, 1, 100),
      copies("near-b", M11, 1, 100),
    ];
    const ranked = coverDeck([need(BOLT, 2)], lines, shops, "any").shops;
    expect(ranked.map(({ shop, covered }) => `${shop.slug} ${covered}`)).toEqual([
      "far 2",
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
