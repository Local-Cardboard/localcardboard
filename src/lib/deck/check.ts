import { sql } from "drizzle-orm";
import { isDistance, isOnEarth, type Area } from "@/db/geography";
import { isTimedOut, readsBefore, rows, type Db } from "@/db/query";
import { countedShopsJson, readCountedShops, type FoundShop } from "@/db/shops";
import { cardsStockJson } from "@/db/stock";
import { readWrittenCards, writtenCards, type WrittenCard } from "@/db/written-cards";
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
  // One statement, so the cards, the stock and the shops ranked are one committed state: a
  // statement reads one snapshot whatever the caller's isolation, and sees its own writes.
  const written = writtenCards(counted);
  const cardKeys = sql`ARRAY(SELECT DISTINCT card_key::uuid FROM written
    WHERE card_key IS NOT NULL)`;
  const stockJson = cardsStockJson(cardKeys, { area, most: mostStockLines });
  const shopsJson = countedShopsJson({ area });
  try {
    const [found] = await read((tx) =>
      rows<{ cards: string; stock: string; shops: string }>(
        tx,
        sql`WITH written AS MATERIALIZED (${written})
          SELECT (SELECT COALESCE(json_agg(written ORDER BY place), '[]')::text FROM written)
              AS cards,
            ${stockJson.json} AS stock, ${shopsJson} AS shops`,
      ),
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
    const reached = shopsBefore(shops, stock.firstShopLeftOut);
    const cover = coverDeck(needs, stock.copies, reached, mode);
    // Ranking counts against the time limit too.
    if (performance.now() >= deadline) return { ok: false, refusal: "timed-out" };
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
