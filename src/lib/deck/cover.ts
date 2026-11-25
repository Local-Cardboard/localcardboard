import type { DeckEntry } from "./deck-list";

// Which counted shops cover a deck list's copies, and how well (decision 127): code with
// no database, given the deck's found cards and their stock lines that count. Shop prices
// are whole cents.

// "any": any printing of a card counts, the cheapest copies first. "exact": only the
// printing the deck list names counts.
export const PRINTING_MODES = ["any", "exact"] as const;
export type PrintingMode = (typeof PRINTING_MODES)[number];

// A deck list's entry whose card was found: its quantity's copies of that card.
export interface Need {
  entry: DeckEntry;
  cardKey: string;
  // The Scryfall ID of the shown printing the entry names, when its ID or its set code
  // and collector number found one; null for a card found by name.
  printing: string | null;
}

// A counted shop's copies on one stock line, as cover reads them.
export interface Copies {
  // The shop's slug.
  shop: string;
  cardKey: string;
  scryfallId: string;
  // Null when the shop says only that it has the printing in stock: one copy, maybe more.
  quantity: number | null;
  shopPriceCents: number | null;
}

interface Shop {
  slug: string;
  distanceMiles?: number;
}

export interface NeedCover {
  need: Need;
  // Copies the shop covers: at least these, when mayHaveMore.
  covered: number;
  // Short of the need, but a stock line it could take from gives no count.
  mayHaveMore: boolean;
  // The shop has the printing the entry names in stock.
  hasExactPrinting: boolean;
}

export interface ShopCover<S extends Shop> {
  shop: S;
  covered: number;
  mayHaveMore: boolean;
  // What the covered copies with a shop price cost, and how many have none.
  pricedSubtotalCents: number;
  unpricedCopies: number;
  // In the needs' order.
  needs: NeedCover[];
}

export interface DeckCover<S extends Shop> {
  // With exact printings, the copies whose entry names no printing: no shop covers them.
  exactShortfall: number;
  // Most copies covered first, then nearest, then by slug.
  shops: ShopCover<S>[];
}

export function coverDeck<S extends Shop>(
  needs: readonly Need[],
  copies: readonly Copies[],
  shops: readonly S[],
  mode: PrintingMode,
): DeckCover<S> {
  const exactShortfall =
    mode === "exact"
      ? needs.reduce((sum, need) => sum + (need.printing === null ? need.entry.quantity : 0), 0)
      : 0;
  const covers = shops.map((shop) =>
    coverAtShop(
      shop,
      needs,
      copies.filter((line) => line.shop === shop.slug),
      mode,
    ),
  );
  return { exactShortfall, shops: covers.sort(byCover) };
}

// A stock line, with the copies left on it once earlier needs took theirs.
interface Pool {
  line: Copies;
  left: number;
}

function coverAtShop<S extends Shop>(
  shop: S,
  needs: readonly Need[],
  lines: readonly Copies[],
  mode: PrintingMode,
): ShopCover<S> {
  // Needs of one card share its copies, and with exact printings needs of one printing
  // share that printing's. A need naming a printing takes first, so it gets that
  // printing on a tie.
  const pools = new Map<string, Pool[]>();
  const poolOf = (need: Need): Pool[] => {
    const key = mode === "exact" ? need.printing : need.cardKey;
    if (key === null) return [];
    let pool = pools.get(key);
    if (!pool) {
      const accepts = (line: Copies) =>
        mode === "exact" ? line.scryfallId === key : line.cardKey === key;
      pool = lines.filter(accepts).map((line) => ({ line, left: line.quantity ?? 1 }));
      pools.set(key, pool);
    }
    return pool;
  };
  const namesNoPrinting = (place: number) => Number(needs[place]!.printing === null);
  const order = [...needs.keys()].sort((a, b) => namesNoPrinting(a) - namesNoPrinting(b));

  const covers: NeedCover[] = Array.from({ length: needs.length });
  let pricedSubtotalCents = 0;
  let unpricedCopies = 0;
  for (const place of order) {
    const need = needs[place]!;
    const pool = poolOf(need);
    const { quantity } = need.entry;
    let covered = 0;
    for (const copies of [...pool].sort(cheapestFor(need.printing))) {
      const taken = Math.min(copies.left, quantity - covered);
      if (taken === 0) continue;
      copies.left -= taken;
      covered += taken;
      if (copies.line.shopPriceCents === null) unpricedCopies += taken;
      else pricedSubtotalCents += taken * copies.line.shopPriceCents;
    }
    covers[place] = {
      need,
      covered,
      mayHaveMore: covered < quantity && pool.some(({ line }) => line.quantity === null),
      hasExactPrinting: pool.some(({ line }) => line.scryfallId === need.printing),
    };
  }
  return {
    shop,
    covered: covers.reduce((sum, cover) => sum + cover.covered, 0),
    mayHaveMore: covers.some((cover) => cover.mayHaveMore),
    pricedSubtotalCents,
    unpricedCopies,
    needs: covers,
  };
}

// Cheapest first, a copy with no shop price after every priced one, and the printing
// the entry names first among copies at one shop price.
function cheapestFor(printing: string | null) {
  const unpriced = (pool: Pool) => Number(pool.line.shopPriceCents === null);
  const price = (pool: Pool) => pool.line.shopPriceCents ?? 0;
  const otherPrinting = (pool: Pool) => Number(pool.line.scryfallId !== printing);
  return (a: Pool, b: Pool): number =>
    unpriced(a) - unpriced(b) || price(a) - price(b) || otherPrinting(a) - otherPrinting(b);
}

function byCover<S extends Shop>(a: ShopCover<S>, b: ShopCover<S>): number {
  const distance = (cover: ShopCover<S>) => cover.shop.distanceMiles ?? 0;
  const slug = (cover: ShopCover<S>) => cover.shop.slug;
  return b.covered - a.covered || distance(a) - distance(b) || (slug(a) < slug(b) ? -1 : 1);
}
