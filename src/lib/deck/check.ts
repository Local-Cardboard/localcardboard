import { sql } from "drizzle-orm";
import { isDistance, isOnEarth, type Area } from "@/db/geography";
import { isTimedOut, readsBefore, type Db } from "@/db/query";
import { countedShopsJson, readCountedShops, type FoundShop } from "@/db/shops";
import { cardsStockJson, stockArrivals, type NoStockYet } from "@/db/stock";
import { readWrittenCards, writtenCards, type WrittenCard } from "@/db/written-cards";
import { coverDeck, type DeckCover, type Need, type PrintingMode } from "./cover";
import { includedSections, type DeckEntry, type DeckList, type OptionalSection } from "./deck-list";

export const DECK_TIME_LIMIT_MS = 5_000;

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
      cover: DeckCover<FoundShop & NoStockYet>;
      shopsLeftOut: number;
    }
  | { ok: false; refusal: "timed-out" };

export async function checkDeck(
  db: Db,
  deck: DeckList,
  {
    include,
    mode = "any",
    area,
    timeLimitMs = DECK_TIME_LIMIT_MS,
    mostStockLines,
  }: DeckCheckOptions = {},
): Promise<DeckCheck> {
  if (area && !isOnEarth(area.place)) {
    const { lat, lng } = area.place;
    throw new RangeError(`a search area around ${lat},${lng} isn't on the earth`);
  }
  if (area && !isDistance(area.miles)) {
    throw new RangeError(`a search area of ${area.miles} miles isn't an area`);
  }

  const deadline = performance.now() + timeLimitMs;
  const read = readsBefore(db, deadline);
  const sections = includedSections(include);
  const counted = deck.entries.filter(({ section }) => sections.has(section));
  // One statement, so the cards, the stock, the shops ranked and their marks are one
  // committed state: a statement reads one snapshot whatever the caller's isolation, and
  // sees its own writes.
  const written = writtenCards(counted);
  const cardKeys = sql`ARRAY(SELECT DISTINCT card_key::uuid FROM written
    WHERE card_key IS NOT NULL)`;
  const stockJson = cardsStockJson(cardKeys, { area, most: mostStockLines });
  const shopsJson = countedShopsJson({ area });
  const answer = sql`(WITH written AS MATERIALIZED (${written})
    SELECT (SELECT COALESCE(json_agg(written ORDER BY place), '[]')::text FROM written) AS cards,
      ${stockJson.json} AS stock, ${shopsJson} AS shops, ${stockArrivals.json} AS arrivals
  ) AS answer`;
  try {
    const [found] = await read((tx) =>
      tx
        .select({
          cards: sql<string>`cards`,
          stock: sql<string>`stock`,
          shops: sql<string>`shops`,
          arrivals: sql<string>`arrivals`,
        })
        .from(answer)
        .prepare()
        .execute(),
    );
    const cards = readWrittenCards(found!.cards);
    const entries = counted.map((entry, place) => ({ entry, card: cards[place]! }));
    const needs = entries.flatMap(({ entry, card }): Need[] =>
      card.found === "card"
        ? [{ entry, cardKey: card.cardKey, printing: card.printing?.scryfallId ?? null }]
        : [],
    );
    const stock = stockJson.read(found!.stock);
    const shops = readCountedShops(found!.shops);
    const reached = stockArrivals.mark(found!.arrivals, shopsBefore(shops, stock.firstShopLeftOut));
    const cover = coverDeck(needs, stock.copies, reached, mode);
    if (performance.now() >= deadline) return { ok: false, refusal: "timed-out" };
    return { ok: true, entries, cover, shopsLeftOut: shops.length - reached.length };
  } catch (error) {
    if (isTimedOut(error)) return { ok: false, refusal: "timed-out" };
    throw error;
  }
}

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
