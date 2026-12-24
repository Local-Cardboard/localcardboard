import { describe, expect, it } from "vitest";
import type { CopiesAtShop } from "@/db/stock";
import { coverDeck, type Need, type PrintingMode, type ShopCover } from "@/lib/deck/cover";
import { moneyFromCents } from "@/lib/money";
import { full, lists } from "./deck-cases";

// Runs the real coverDeck (src/lib/deck/cover.ts) on every small shop and deck list and
// compares each cover with the answer worked out from the definition.
//
// A listing belongs to one pool: its card, or its printing in exact mode. A pool can hand
// over min(copies asked for, copies held). The best hand-out is then the cheapest that many
// copies, with unpriced ones last. `bestHandOut` is checked against every subset of copies
// first, so the comparison rests on the definition and not on a second greedy rule.
//
// Bounds: up to 3 listings (4 printings of 2 cards, count null, 1 or 2, price null, 1 or 2
// cents) and up to 3 entries (count 1 to 3, naming no printing or one). A normal run stops at
// 2 listings and 2 entries of one card.

const PRINTINGS = ["bolt-a", "bolt-b", "shock-a", "shock-b"] as const;
const cardOf = (printing: string) => printing.split("-")[0]!;
const MODES: PrintingMode[] = ["any", "exact"];
const AT = new Date("2026-11-03T08:00:00Z");
const SHOP = { slug: "shop" };

interface Listing {
  printing: string;
  quantity: number | null;
  cents: number | null;
}
interface Asked {
  quantity: number;
  card: string;
  printing: string | null;
}

// The place in the shop is the collector number, so a taken line names its listing.
const copiesOf = ({ printing, quantity, cents }: Listing, place: number): CopiesAtShop => ({
  shop: SHOP.slug,
  cardKey: cardOf(printing),
  scryfallId: printing,
  setCode: "tst",
  collectorNumber: String(place),
  finish: "nonfoil",
  condition: "near_mint",
  lang: "en",
  quantity,
  shopPriceCents: cents,
  lastUpdated: AT,
  madeUp: false,
});

const needOf = ({ quantity, card, printing }: Asked): Need => ({
  entry: { section: "main", quantity, name: card },
  cardKey: card,
  printing,
});

const listings: Listing[] = PRINTINGS.flatMap((printing) =>
  [null, 1, 2].flatMap((quantity) => [null, 1, 2].map((cents) => ({ printing, quantity, cents }))),
);
const asked = (most: number): Asked[] =>
  Array.from({ length: most }, (_, index) => index + 1).flatMap((quantity) =>
    ["bolt", "shock"].flatMap((card) =>
      [null, `${card}-a`, `${card}-b`].map((printing) => ({ quantity, card, printing })),
    ),
  );

// Every multiset of up to `most` items: one order for each.
function* bags<T>(items: readonly T[], most: number, start = 0, from: T[] = []): Generator<T[]> {
  yield from;
  if (from.length === most) return;
  for (let at = start; at < items.length; at++) {
    yield* bags(items, most, at, [...from, items[at]!]);
  }
}

interface HandOut {
  covered: number;
  unpriced: number;
  cents: number;
}

// Unpriced copies are Infinity here, so a plain sort puts them last.
function bestHandOut(asks: number, supply: readonly number[]): HandOut {
  const given = supply.toSorted((a, b) => (a === b ? 0 : a < b ? -1 : 1)).slice(0, asks);
  const priced = given.filter(Number.isFinite);
  return {
    covered: given.length,
    unpriced: given.length - priced.length,
    cents: priced.reduce((sum, cents) => sum + cents, 0),
  };
}

const isBetter = (a: HandOut, b: HandOut) =>
  (b.covered - a.covered || a.unpriced - b.unpriced || a.cents - b.cents) < 0;

const fail = (law: string, lines: CopiesAtShop[], needs: Need[], mode: PrintingMode): never => {
  const shop = lines.map((line) => [line.scryfallId, line.quantity, line.shopPriceCents]);
  const list = needs.map(({ entry, cardKey, printing }) => [entry.quantity, cardKey, printing]);
  throw new Error(`${law}: ${JSON.stringify({ mode, list, shop })}`);
};

function checkCover(lines: CopiesAtShop[], needs: Need[], mode: PrintingMode) {
  const { exactShortfall, shops } = coverDeck(needs, lines, [SHOP], mode);
  const cover = shops[0]!;
  const no = (law: string) => fail(law, lines, needs, mode);
  const keyOfLine = (line: CopiesAtShop) => (mode === "exact" ? line.scryfallId : line.cardKey);
  const keyOfNeed = (need: Need) => (mode === "exact" ? need.printing : need.cardKey);

  const best = { covered: 0, unpriced: 0, cents: 0 };
  for (const key of new Set(needs.map(keyOfNeed))) {
    if (key === null) continue;
    let asks = 0;
    for (const need of needs) if (keyOfNeed(need) === key) asks += need.entry.quantity;
    const supply: number[] = [];
    for (const line of lines) {
      if (keyOfLine(line) !== key) continue;
      for (let n = 0; n < (line.quantity ?? 1); n++) supply.push(line.shopPriceCents ?? Infinity);
    }
    const hand = bestHandOut(asks, supply);
    best.covered += hand.covered;
    best.unpriced += hand.unpriced;
    best.cents += hand.cents;
  }
  if (cover.covered !== best.covered) no("covers as many copies as it can");
  if (cover.unpricedCopies !== best.unpriced) no("leaves the fewest copies unpriced");
  if (cover.pricedSubtotalCents !== BigInt(best.cents)) no("asks the lowest total");
  checkCounts(cover, lines, needs, keyOfLine, keyOfNeed, no);

  let short = 0;
  if (mode === "exact") {
    for (const need of needs) if (need.printing === null) short += need.entry.quantity;
  }
  if (exactShortfall !== short) no("counts the copies with no printing named");
}

const costOf = (line: { shopPriceCents: number | null }) => line.shopPriceCents ?? Infinity;

function checkCounts(
  cover: ShopCover<typeof SHOP>,
  lines: CopiesAtShop[],
  needs: Need[],
  keyOfLine: (line: CopiesAtShop) => string,
  keyOfNeed: (need: Need) => string | null,
  no: (law: string) => never,
) {
  const used = lines.map(() => 0);
  let covered = 0;
  let unpriced = 0;
  let cents = 0;
  let anyMore = false;
  if (cover.needs.length !== needs.length) no("answers each entry");
  cover.needs.forEach((one, place) => {
    const need = needs[place]!;
    const key = keyOfNeed(need);
    if (one.need !== need) no("keeps the entries in order");
    let copies = 0;
    let last = -1;
    for (const taken of one.lines) {
      const at = Number(taken.collectorNumber);
      const line = lines[at]!;
      if (keyOfLine(line) !== key) no("takes a copy of the entry's own card");
      if (taken.copies < 1) no("takes at least one copy each time");
      const cost = costOf(taken);
      if (cost < last) no("takes the cheapest copies first");
      last = cost;
      used[at]! += taken.copies;
      copies += taken.copies;
      if (taken.shopPriceCents === null) unpriced += taken.copies;
      else cents += taken.copies * taken.shopPriceCents;
    }
    if (one.covered !== copies || copies > need.entry.quantity) no("counts the copies it took");
    covered += copies;
    const more =
      copies < need.entry.quantity &&
      lines.some((line) => line.quantity === null && keyOfLine(line) === key);
    if (one.mayHaveMore !== more) no("says when the shop may have more");
    anyMore ||= more;
    const exact = need.printing !== null && lines.some((l) => l.scryfallId === need.printing);
    if (one.hasExactPrinting !== exact) no("says when the shop has the printing named");
  });
  // At one price, an entry leaves each other printing to the entries that name it.
  for (const { need, lines: taken } of cover.needs) {
    for (const line of taken) {
      if (line.scryfallId === need.printing) continue;
      const passedOver = cover.needs.some(
        (other) =>
          other.need.printing === line.scryfallId &&
          (other.covered < other.need.entry.quantity ||
            other.lines.some(
              (one) => one.scryfallId !== line.scryfallId && costOf(one) >= costOf(line),
            )),
      );
      if (passedOver) no("serves the entries naming a printing first");
    }
  }
  if (used.some((copies, at) => copies > (lines[at]!.quantity ?? 1))) no("gives no copy twice");
  if (cover.covered !== covered) no("adds up its entries");
  if (cover.unpricedCopies !== unpriced) no("counts the unpriced copies it took");
  if (cover.pricedSubtotalCents !== BigInt(cents)) no("adds up the priced copies it took");
  if (cover.mayHaveMore !== anyMore) no("says when any entry may have more");
}

function checkAll(shops: Iterable<Listing[]>, decks: Iterable<Asked[]>): number {
  const needLists = [...decks].map((list) => list.map(needOf));
  let cases = 0;
  for (const shop of shops) {
    const lines = shop.map(copiesOf);
    for (const needs of needLists) {
      for (const mode of MODES) {
        checkCover(lines, needs, mode);
        cases++;
      }
    }
  }
  return cases;
}

describe("the best cover of a deck list at one shop", () => {
  it("is the cheapest copies: no other way to hand them out covers more or costs less", () => {
    // Every pool of up to 5 copies, and every subset of it an entry could be given.
    let handOuts = 0;
    for (const supply of bags([1, 2, 3, Infinity], 5)) {
      for (let asks = 1; asks <= 6; asks++) {
        const best = bestHandOut(asks, supply);
        for (let subset = 0; subset < 2 ** supply.length; subset++) {
          const given = supply.filter((_, at) => subset & (1 << at));
          if (given.length > asks) continue;
          handOuts++;
          if (isBetter(bestHandOut(asks, given), best)) throw new Error(`${given} of ${supply}`);
        }
      }
    }
    expect(handOuts).toBeGreaterThan(10_000);
  });

  it("covers the most copies at the lowest total, gives no copy twice and flags what is left, for every small shop and list", () => {
    if (!full) {
      const ofBolt = listings.filter(({ printing }) => cardOf(printing) === "bolt");
      const askingBolt = asked(2).filter(({ card }) => card === "bolt");
      expect(checkAll(lists(ofBolt, 2), lists(askingBolt, 2))).toBe(343 * 43 * 2);
      return;
    }
    // Listing order matters only among equal prices, so three entries meet each shop in one
    // order and two entries meet it in every order.
    expect(checkAll(bags(listings, 3), lists(asked(2), 3))).toBe(9_139 * 1_885 * 2);
    expect(checkAll(lists(listings, 3), lists(asked(3), 2))).toBe(47_989 * 343 * 2);
  }, 1_800_000);

  it("does so for random large shops and lists", () => {
    const random = randomFrom(20_261_223);
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
    for (let round = 0; round < (full ? 100_000 : 500); round++) {
      const lines = Array.from({ length: Math.floor(random() * 25) }, (_, place) =>
        copiesOf(
          {
            printing: pick(PRINTINGS),
            quantity: pick([null, 1, 2, 7, 40]),
            cents: pick([null, 1, 5, 99, 100, 9_999_999_999]),
          },
          place,
        ),
      );
      const needs = Array.from({ length: Math.floor(random() * 12) }, () =>
        needOf({ ...pick(asked(1)), quantity: pick([1, 2, 4, 60, 999]) }),
      );
      for (const mode of MODES) checkCover(lines, needs, mode);
    }
  }, 300_000);
});

describe("the order of the counted shops", () => {
  it("is by copies covered, then distance, then slug, whatever order they came in", () => {
    const options = [0, 1, 2].flatMap((covered) =>
      [0, 1, 2.5].map((miles) => ({ covered, miles })),
    );
    const need = needOf({ quantity: 2, card: "bolt", printing: null });
    let orders = 0;
    for (const chosen of lists(options, 3)) {
      if (chosen.length < 3) continue;
      for (const withMiles of [true, false]) {
        const shops = chosen.map(({ covered, miles }, at) => ({
          slug: "abc"[at]!,
          covered,
          ...(withMiles && { distanceMiles: miles }),
        }));
        const lines = shops.flatMap(({ slug, covered }) =>
          covered > 0
            ? [{ ...copiesOf({ printing: "bolt-a", quantity: covered, cents: 1 }, 0), shop: slug }]
            : [],
        );
        const before = (a: (typeof shops)[number], b: (typeof shops)[number]) => {
          if (a.covered !== b.covered) return a.covered > b.covered;
          if (withMiles && a.distanceMiles !== b.distanceMiles) {
            return a.distanceMiles! < b.distanceMiles!;
          }
          return a.slug < b.slug;
        };
        const expected = shops
          .toSorted((a, b) => (before(a, b) ? -1 : 1))
          .map(({ slug }) => slug)
          .join("");
        for (const [a, b, c] of [
          [0, 1, 2],
          [0, 2, 1],
          [1, 0, 2],
          [1, 2, 0],
          [2, 0, 1],
          [2, 1, 0],
        ]) {
          const given = [shops[a!]!, shops[b!]!, shops[c!]!];
          const { shops: ranked } = coverDeck([need], lines, given, "any");
          const found = ranked.map(({ shop }) => shop.slug).join("");
          if (found !== expected) throw new Error(`${found}: ${JSON.stringify(given)}`);
          orders++;
        }
      }
    }
    expect(orders).toBe(9 ** 3 * 2 * 6);
  });
});

describe("a shop price or total as text", () => {
  // The same formula is proved for every amount in smt/deck.py. This ties it to the code.
  it("keeps the exact number of cents, with two decimals and no extra zero", () => {
    const amounts = function* () {
      for (let cents = 0; cents <= (full ? 5_000_000 : 20_000); cents++) yield BigInt(cents);
      for (let power = 0n; power <= 60n; power++) {
        for (const near of [-1n, 0n, 1n, 99n])
          if (10n ** power + near >= 0n) yield 10n ** power + near;
      }
    };
    for (const cents of amounts()) {
      const text = moneyFromCents(cents);
      const whole = String(cents / 100n);
      const rest = String(cents % 100n);
      if (text !== `${whole}.${rest.length === 1 ? "0" : ""}${rest}`) throw new Error(text);
      if (!/^(?:0|[1-9]\d*)\.\d{2}$/.test(text)) throw new Error(text);
      if (BigInt(text.replace(".", "")) !== cents) throw new Error(text);
    }
  }, 300_000);
});

function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}
