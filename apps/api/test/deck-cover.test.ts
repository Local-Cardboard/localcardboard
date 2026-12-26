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
});

describe("the stock lines a shop's cover takes", () => {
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
});
