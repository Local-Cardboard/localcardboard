import type { CopiesAtShop } from "@/db/stock";
import type { DeckEntry } from "./deck-list";

// Which counted shops cover a deck list's copies, and how well: code with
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

// A stock line a shop's cover took copies from for one entry, and how many.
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
  const ordered = needsNamingAPrintingFirst(needs);
  const copiesAt = grouped(copies, (line) => line.shop);
  const covers = shops.map((shop) =>
    coverAtShop(shop, needs, ordered, copiesAt.get(shop.slug) ?? [], mode),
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
  ordered: readonly number[],
  lines: readonly CopiesAtShop[],
  mode: PrintingMode,
): ShopCover<S> {
  // Sort and group the lines once, not again for each entry: every other request waits while a
  // cover is worked out. Each group has its cheapest line last, to drop once it is used up.
  const poolKey = (line: CopiesAtShop) => (mode === "exact" ? line.scryfallId : line.cardKey);
  const left = lines.map((line) => ({ line, left: line.quantity ?? 1 }));
  left.sort(cheapestFirst).reverse();
  const pools = grouped(left, ({ line }) => poolKey(line));
  const byPrinting = grouped(left, ({ line }) => line.scryfallId);
  const uncounted = new Set(lines.filter(({ quantity }) => quantity === null).map(poolKey));
  const covers: NeedCover[] = Array.from({ length: needs.length });
  let pricedSubtotalCents = 0n;
  let unpricedCopies = 0;
  for (const place of ordered) {
    const need = needs[place]!;
    const key = mode === "exact" ? need.printing : need.cardKey;
    const pool = key === null ? undefined : pools.get(key);
    const named = need.printing === null ? undefined : byPrinting.get(need.printing);
    const { quantity } = need.entry;
    let covered = 0;
    const takenLines: TakenLine[] = [];
    while (covered < quantity) {
      const cheapest = lastWithCopies(pool);
      if (!cheapest) break;
      // Among copies at one shop price, the printing the entry names goes first.
      const own = lastWithCopies(named);
      const copies = own && cheapestFirst(own, cheapest) === 0 ? own : cheapest;
      const taken = Math.min(copies.left, quantity - covered);
      copies.left -= taken;
      covered += taken;
      const { shop: _shop, cardKey: _cardKey, quantity: _quantity, ...line } = copies.line;
      const { shopPriceCents } = line;
      takenLines.push({ ...line, copies: taken });
      if (shopPriceCents === null) unpricedCopies += taken;
      else pricedSubtotalCents += BigInt(taken) * BigInt(shopPriceCents);
    }
    covers[place] = {
      need,
      covered,
      mayHaveMore: covered < quantity && key !== null && uncounted.has(key),
      hasExactPrinting: named !== undefined,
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

const unpriced = ({ line }: LineLeft) => Number(line.shopPriceCents === null);
const price = ({ line }: LineLeft) => line.shopPriceCents ?? 0;
const cheapestFirst = (a: LineLeft, b: LineLeft) =>
  unpriced(a) - unpriced(b) || price(a) - price(b);

function lastWithCopies(lines: LineLeft[] | undefined): LineLeft | undefined {
  while (lines?.at(-1)?.left === 0) lines.pop();
  return lines?.at(-1);
}

function grouped<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

function byCover<S extends Shop>(a: ShopCover<S>, b: ShopCover<S>): number {
  const distance = (cover: ShopCover<S>) => cover.shop.distanceMiles ?? 0;
  const slug = (cover: ShopCover<S>) => cover.shop.slug;
  return b.covered - a.covered || distance(a) - distance(b) || (slug(a) < slug(b) ? -1 : 1);
}
