import type { Area } from "@/db/geography";
import { isTimedOut, readsOfOneSnapshot, type Db } from "@/db/query";
import { listCountedShops, type FoundShop } from "@/db/shops";
import { cardsStock } from "@/db/stock";
import { findWrittenCards, type WrittenCard } from "@/db/written-cards";
import { coverDeck, type DeckCover, type Need, type PrintingMode } from "./cover";
import { includedSections, type DeckEntry, type DeckList, type OptionalSection } from "./deck-list";

// Every read of a check shares one time limit, as a search's do (decision 71).
const TIME_LIMIT_MS = 5_000;

export interface DeckCheckOptions {
  include?: ReadonlySet<OptionalSection>;
  mode?: PrintingMode;
  area?: Area;
  timeLimitMs?: number;
  mostStockLines?: number;
}

interface CheckedEntry {
  entry: DeckEntry;
  card: WrittenCard;
}

export type DeckCheck =
  | {
      ok: true;
      entries: CheckedEntry[];
      // Only the shops the stock read reached.
      cover: DeckCover<FoundShop>;
      // The counted shops past the stock read's most lines, which are not ranked.
      shopsLeftOut: number;
    }
  | { ok: false; refusal: "timed-out" };

// Checks a deck (decision 127): finds its counted entries' cards and ranks the counted
// shops by the copies they cover.
export async function checkDeck(
  db: Db,
  deck: DeckList,
  {
    include,
    mode = "any",
    area,
    timeLimitMs = TIME_LIMIT_MS,
    mostStockLines,
  }: DeckCheckOptions = {},
): Promise<DeckCheck> {
  const deadline = performance.now() + timeLimitMs;
  const sections = includedSections(include);
  const counted = deck.entries.filter(({ section }) => sections.has(section));
  try {
    // One snapshot, so the shops ranked and the stock they cover are one committed state.
    const { entries, needs, stock, shops } = await readsOfOneSnapshot(
      db,
      deadline,
      async (read) => {
        const cards = await read((tx) => findWrittenCards(tx, counted));
        const entries = counted.map((entry, place) => ({ entry, card: cards[place]! }));
        const needs = entries.flatMap(({ entry, card }): Need[] =>
          card.found === "card"
            ? [{ entry, cardKey: card.cardKey, printing: card.printing?.scryfallId ?? null }]
            : [],
        );
        const cardKeys = [...new Set(needs.map(({ cardKey }) => cardKey))];
        const stock = await read((tx) => cardsStock(tx, cardKeys, { area, most: mostStockLines }));
        const shops = await read((tx) => listCountedShops(tx, { area }));
        return { entries, needs, stock, shops };
      },
    );
    const reached = shopsBefore(shops, stock.firstShopLeftOut);
    const cover = coverDeck(needs, stock.copies, reached, mode);
    return { ok: true, entries, cover, shopsLeftOut: shops.length - reached.length };
  } catch (error) {
    if (isTimedOut(error)) return { ok: false, refusal: "timed-out" };
    throw error;
  }
}

// The shops before the first one the stock read left out, both in the counted shops'
// order; none when that shop is no longer counted, so no shop is shown covering nothing
// it wasn't read for.
function shopsBefore(shops: FoundShop[], leftOut: string | null): FoundShop[] {
  if (leftOut === null) return shops;
  return shops.slice(
    0,
    Math.max(
      0,
      shops.findIndex(({ slug }) => slug === leftOut),
    ),
  );
}
