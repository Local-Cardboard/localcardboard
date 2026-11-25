import type { Area } from "@/db/geography";
import { isTimedOut, readsBefore, type Db } from "@/db/query";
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
}

interface CheckedEntry {
  entry: DeckEntry;
  card: WrittenCard;
}

export type DeckCheck =
  | {
      ok: true;
      entries: CheckedEntry[];
      cover: DeckCover<FoundShop>;
      // The stock read stopped at its most lines, leaving out the shops past it.
      truncated: boolean;
    }
  | { ok: false; refusal: "timed-out" };

// Checks a deck (decision 127): finds its counted entries' cards and ranks the counted
// shops by the copies they cover.
export async function checkDeck(
  db: Db,
  deck: DeckList,
  { include, mode = "any", area, timeLimitMs = TIME_LIMIT_MS }: DeckCheckOptions = {},
): Promise<DeckCheck> {
  const read = readsBefore(db, performance.now() + timeLimitMs);
  const sections = includedSections(include);
  const counted = deck.entries.filter(({ section }) => sections.has(section));
  try {
    const cards = await read((tx) => findWrittenCards(tx, counted));
    const entries = counted.map((entry, place) => ({ entry, card: cards[place]! }));
    const needs = entries.flatMap(({ entry, card }): Need[] =>
      card.found === "card"
        ? [{ entry, cardKey: card.cardKey, printing: card.printing?.scryfallId ?? null }]
        : [],
    );
    const cardKeys = [...new Set(needs.map(({ cardKey }) => cardKey))];
    const [stock, shops] = await Promise.all([
      read((tx) => cardsStock(tx, cardKeys, { area })),
      read((tx) => listCountedShops(tx, { area })),
    ]);
    const cover = coverDeck(needs, stock.copies, shops, mode);
    return { ok: true, entries, cover, truncated: stock.truncated };
  } catch (error) {
    if (isTimedOut(error)) return { ok: false, refusal: "timed-out" };
    throw error;
  }
}
