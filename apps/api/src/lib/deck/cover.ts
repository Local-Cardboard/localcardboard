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
  // The entries that share copies, the first to be served last, to drop once it is covered.
  // An entry naming a printing is served before those naming none.
  const lastServedFirst = [...needs.keys()].sort(
    (a, b) => namesOne(needs[a]!) - namesOne(needs[b]!) || b - a,
  );
  const sharing = grouped(lastServedFirst, (place) => {
    const { printing, cardKey } = needs[place]!;
    return mode === "exact" ? printing : cardKey;
  });
  const copiesAt = grouped(copies, (line) => line.shop);
  const covers = shops.map((shop) =>
    coverAtShop(shop, needs, sharing, copiesAt.get(shop.slug) ?? [], mode),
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
  sharing: ReadonlyMap<string | null, readonly number[]>,
  lines: readonly CopiesAtShop[],
  mode: PrintingMode,
): ShopCover<S> {
  // Sort and group the lines once, not again for each entry: every other request waits while a
  // cover is worked out.
  const poolOf = (line: CopiesAtShop) => (mode === "exact" ? line.scryfallId : line.cardKey);
  const left = lines.map((line) => ({ line, left: line.quantity ?? 1 })).sort(cheapestFirst);
  const pools = grouped(left, ({ line }) => poolOf(line));
  const uncounted = new Set(lines.filter(({ quantity }) => quantity === null).map(poolOf));
  const printings = new Set(lines.map(({ scryfallId }) => scryfallId));
  const covers = needs.map((need): NeedCover => {
    const hasExactPrinting = need.printing !== null && printings.has(need.printing);
    return { need, covered: 0, mayHaveMore: false, hasExactPrinting, lines: [] };
  });
  let pricedSubtotalCents = 0n;
  let unpricedCopies = 0;
  const giveTo = (short: NeedCover[] | undefined, copies: LineLeft) => {
    while (copies.left > 0) {
      const cover = nextShort(short);
      if (!cover) return;
      const taken = Math.min(copies.left, cover.need.entry.quantity - cover.covered);
      copies.left -= taken;
      cover.covered += taken;
      const { shop: _shop, cardKey: _cardKey, quantity: _quantity, ...line } = copies.line;
      const { shopPriceCents } = line;
      cover.lines.push({ ...line, copies: taken });
      if (shopPriceCents === null) unpricedCopies += taken;
      else pricedSubtotalCents += BigInt(taken) * BigInt(shopPriceCents);
    }
  };
  for (const [key, pool] of pools) {
    const short = sharing.get(key)?.map((place) => covers[place]!);
    const naming = grouped(short ?? [], ({ need }) => need.printing);
    for (let next = 0; next < pool.length && nextShort(short);) {
      const start = next;
      while (next < pool.length && cheapestFirst(pool[start]!, pool[next]!) === 0) next++;
      // Among copies at one shop price, every entry takes the printing it names before any
      // entry takes another.
      const samePrice = pool.slice(start, next);
      for (const copies of samePrice) giveTo(naming.get(copies.line.scryfallId), copies);
      for (const copies of samePrice) giveTo(short, copies);
    }
    for (const cover of short ?? []) cover.mayHaveMore = uncounted.has(key) && isShort(cover);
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

const namesOne = ({ printing }: Need) => Number(printing !== null);

const isShort = ({ covered, need }: NeedCover) => covered < need.entry.quantity;

function nextShort(covers: NeedCover[] | undefined): NeedCover | undefined {
  while (covers?.length && !isShort(covers.at(-1)!)) covers.pop();
  return covers?.at(-1);
}

const unpriced = ({ line }: LineLeft) => Number(line.shopPriceCents === null);
const price = ({ line }: LineLeft) => line.shopPriceCents ?? 0;
const cheapestFirst = (a: LineLeft, b: LineLeft) =>
  unpriced(a) - unpriced(b) || price(a) - price(b);

function grouped<T, K>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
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
