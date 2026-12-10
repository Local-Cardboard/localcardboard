import type { CopiesAtShop } from "@/db/stock";
import type { DeckEntry } from "./deck-list";

// Which counted shops cover a deck list's copies, and how well (decision 127): code with
// no database, given the deck's found cards and their stock lines that count. Shop prices
// are whole cents, and a subtotal is a bigint: the largest deck list at the dearest shop
// price a stock line holds costs more cents than a number keeps exact.

export const PRINTING_MODES = ["any", "exact"] as const;
export type PrintingMode = (typeof PRINTING_MODES)[number];

export interface Need {
  entry: DeckEntry;
  cardKey: string;
  printing: string | null;
}

// A stock line a shop's cover took copies from for one entry, and how many. The shop and
// the card are the cover's own, so the line leaves them out.
export interface TakenLine extends Omit<CopiesAtShop, "shop" | "cardKey" | "quantity"> {
  copies: number;
}

interface Shop {
  slug: string;
  distanceMiles?: number;
}

export interface NeedCover {
  need: Need;
  covered: number;
  mayHaveMore: boolean;
  hasExactPrinting: boolean;
  lines: TakenLine[];
}

export interface ShopCover<S extends Shop> {
  shop: S;
  covered: number;
  mayHaveMore: boolean;
  pricedSubtotalCents: bigint;
  unpricedCopies: number;
  needs: NeedCover[];
}

export interface DeckCover<S extends Shop> {
  exactShortfall: number;
  shops: ShopCover<S>[];
}

export function coverDeck<S extends Shop>(
  needs: readonly Need[],
  copies: readonly CopiesAtShop[],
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

interface LineLeft {
  line: CopiesAtShop;
  left: number;
}

function coverAtShop<S extends Shop>(
  shop: S,
  needs: readonly Need[],
  lines: readonly CopiesAtShop[],
  mode: PrintingMode,
): ShopCover<S> {
  const pools = new Map<string, LineLeft[]>();
  const poolOf = (need: Need): LineLeft[] => {
    const key = mode === "exact" ? need.printing : need.cardKey;
    if (key === null) return [];
    let pool = pools.get(key);
    if (!pool) {
      const accepts = (line: CopiesAtShop) =>
        mode === "exact" ? line.scryfallId === key : line.cardKey === key;
      pool = lines.filter(accepts).map((line) => ({ line, left: line.quantity ?? 1 }));
      pools.set(key, pool);
    }
    return pool;
  };
  const covers: NeedCover[] = Array.from({ length: needs.length });
  let pricedSubtotalCents = 0n;
  let unpricedCopies = 0;
  for (const place of needsNamingAPrintingFirst(needs)) {
    const need = needs[place]!;
    const pool = poolOf(need);
    const { quantity } = need.entry;
    let covered = 0;
    const takenLines: TakenLine[] = [];
    for (const copies of pool.toSorted(cheapestFor(need.printing))) {
      const taken = Math.min(copies.left, quantity - covered);
      if (taken === 0) continue;
      copies.left -= taken;
      covered += taken;
      const { scryfallId, setCode, collectorNumber, finish, condition, lang, shopPriceCents } =
        copies.line;
      takenLines.push({
        scryfallId,
        setCode,
        collectorNumber,
        finish,
        condition,
        lang,
        shopPriceCents,
        copies: taken,
      });
      if (shopPriceCents === null) unpricedCopies += taken;
      else pricedSubtotalCents += BigInt(taken) * BigInt(shopPriceCents);
    }
    covers[place] = {
      need,
      covered,
      mayHaveMore: covered < quantity && pool.some(({ line }) => line.quantity === null),
      hasExactPrinting: pool.some(({ line }) => line.scryfallId === need.printing),
      lines: takenLines,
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

function needsNamingAPrintingFirst(needs: readonly Need[]): number[] {
  const namesNone = (place: number) => Number(needs[place]!.printing === null);
  return [...needs.keys()].sort((a, b) => namesNone(a) - namesNone(b));
}

function cheapestFor(printing: string | null) {
  const unpriced = ({ line }: LineLeft) => Number(line.shopPriceCents === null);
  const price = ({ line }: LineLeft) => line.shopPriceCents ?? 0;
  const otherPrinting = ({ line }: LineLeft) => Number(line.scryfallId !== printing);
  return (a: LineLeft, b: LineLeft): number =>
    unpriced(a) - unpriced(b) || price(a) - price(b) || otherPrinting(a) - otherPrinting(b);
}

function byCover<S extends Shop>(a: ShopCover<S>, b: ShopCover<S>): number {
  const distance = (cover: ShopCover<S>) => cover.shop.distanceMiles ?? 0;
  const slug = (cover: ShopCover<S>) => cover.shop.slug;
  return b.covered - a.covered || distance(a) - distance(b) || (slug(a) < slug(b) ? -1 : 1);
}
