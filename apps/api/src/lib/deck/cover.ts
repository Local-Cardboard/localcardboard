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
  let exactShortfall = 0;
  let hasNamedPrinting = false;
  for (let i = 0; i < needs.length; i++) {
    if (needs[i]!.printing !== null) hasNamedPrinting = true;
    else if (mode === "exact") exactShortfall += needs[i]!.entry.quantity;
  }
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
    coverAtShop(shop, needs, sharing, copiesAt.get(shop.slug) ?? [], mode, hasNamedPrinting),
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
  hasNamedPrinting: boolean,
): ShopCover<S> {
  if (lines.length === 0) {
    const covers = new Array<NeedCover>(needs.length);
    for (let i = 0; i < needs.length; i++) {
      covers[i] = {
        need: needs[i]!,
        covered: 0,
        mayHaveMore: false,
        hasExactPrinting: false,
        lines: [],
      };
    }
    return {
      shop,
      covered: 0,
      mayHaveMore: false,
      pricedSubtotalCents: 0n,
      unpricedCopies: 0,
      needs: covers,
    };
  }
  // Group lines per card/printing first and sort only the pools that have more than one
  // listing, avoiding a full-shop sort and unnecessary Sets when no entry names a printing.
  const isExact = mode === "exact";
  const pools = new Map<string, LineLeft[]>();
  let uncounted: Set<string> | undefined;
  let printings: Set<string> | undefined;
  if (hasNamedPrinting) printings = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const scryfallId = line.scryfallId;
    if (printings) printings.add(scryfallId);
    const key = isExact ? scryfallId : line.cardKey;
    const quantity = line.quantity;
    if (quantity === null) {
      uncounted ??= new Set<string>();
      uncounted.add(key);
    }
    if (!sharing.has(key)) continue;
    const entry: LineLeft = { line, left: quantity ?? 1 };
    const pool = pools.get(key);
    if (pool) pool.push(entry);
    else pools.set(key, [entry]);
  }
  const covers = new Array<NeedCover>(needs.length);
  for (let i = 0; i < needs.length; i++) {
    const need = needs[i]!;
    const hasExactPrinting =
      printings !== undefined && need.printing !== null && printings.has(need.printing);
    covers[i] = { need, covered: 0, mayHaveMore: false, hasExactPrinting, lines: [] };
  }
  let pricedSubtotalCents = 0n;
  let unpricedCopies = 0;
  let totalCovered = 0;
  let anyMayHaveMore = false;
  const giveTo = (short: NeedCover[] | undefined, copies: LineLeft) => {
    while (copies.left > 0) {
      const cover = nextShort(short);
      if (!cover) return;
      const taken = Math.min(copies.left, cover.need.entry.quantity - cover.covered);
      copies.left -= taken;
      cover.covered += taken;
      totalCovered += taken;
      const src = copies.line;
      const { shopPriceCents } = src;
      cover.lines.push({
        scryfallId: src.scryfallId,
        setCode: src.setCode,
        collectorNumber: src.collectorNumber,
        finish: src.finish,
        condition: src.condition,
        lang: src.lang,
        shopPriceCents,
        lastUpdated: src.lastUpdated,
        madeUp: src.madeUp,
        copies: taken,
      });
      if (shopPriceCents === null) unpricedCopies += taken;
      else pricedSubtotalCents += BigInt(taken) * BigInt(shopPriceCents);
    }
  };
  for (const [key, pool] of pools) {
    if (pool.length > 1) pool.sort(cheapestFirst);
    const places = sharing.get(key)!;
    const short = new Array<NeedCover>(places.length);
    let naming: Map<string | null, NeedCover[]> | undefined;
    for (let i = 0; i < places.length; i++) {
      const cover = covers[places[i]!]!;
      short[i] = cover;
      if (hasNamedPrinting && cover.need.printing !== null) {
        naming ??= new Map<string | null, NeedCover[]>();
        const group = naming.get(cover.need.printing);
        if (group) group.push(cover);
        else naming.set(cover.need.printing, [cover]);
      }
    }
    for (let next = 0; next < pool.length && nextShort(short);) {
      const start = next;
      while (next < pool.length && cheapestFirst(pool[start]!, pool[next]!) === 0) next++;
      // Among copies at one shop price, every entry takes the printing it names before any
      // entry takes another.
      if (naming) {
        for (let i = start; i < next; i++) {
          const copies = pool[i]!;
          giveTo(naming.get(copies.line.scryfallId), copies);
        }
      }
      for (let i = start; i < next; i++) giveTo(short, pool[i]!);
    }
    if (uncounted?.has(key)) {
      for (let i = 0; i < places.length; i++) {
        const cover = covers[places[i]!]!;
        if (isShort(cover)) {
          cover.mayHaveMore = true;
          anyMayHaveMore = true;
        }
      }
    }
  }
  return {
    shop,
    covered: totalCovered,
    mayHaveMore: anyMayHaveMore,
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

export function grouped<T, K>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> {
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
