import { sql } from "drizzle-orm";
import { isDistance, isOnEarth, type Area } from "@/db/geography";
import { AbortedError, isTimedOut, readsBefore, type Db } from "@/db/query";
import { countedShopsJson, readCountedShops, type FoundShop } from "@/db/shops";
import { deckStockJson, stockArrivals, type NoStockYet } from "@/db/stock";
import { readWrittenCards, writtenCards, type WrittenCard } from "@/db/written-cards";
import { coverDeck, type DeckCover, type Need, type PrintingMode } from "./cover";
import { includedSections, type DeckEntry, type DeckList, type OptionalSection } from "./deck-list";

export const DECK_TIME_LIMIT_MS = 5_000;

// Plains, Island, Swamp, Mountain and Forest, by the oracle ID all of a card's printings
// share. A name would miss the reversible printings, such as "Forest // Forest". Some shops
// may not list basic lands, so counting these would rank a shop by whether it does.
// Snow-covered basics and Wastes count, as players usually have to buy those.
const BASIC_LANDS: ReadonlySet<string> = new Set([
  "bc71ebf6-2056-41f7-be35-b2e5c34afa99",
  "b2c6aa39-2d2a-459c-a555-fb48ba993373",
  "56719f6a-1a6c-4c0a-8d21-18f7d7350b68",
  "a3fb7228-e76b-4e96-a40e-20b5fed75685",
  "b34bb2dc-c1af-4d77-b0b3-a0fb342a5fc6",
]);

export interface DeckCheckOptions {
  include?: ReadonlySet<OptionalSection>;
  mode?: PrintingMode;
  area?: Area;
  timeLimitMs?: number;
  mostStockLines?: number;
  signal?: AbortSignal;
}

interface CheckedEntry {
  entry: DeckEntry;
  card: WrittenCard;
}

export type DeckCheck =
  | {
      ok: true;
      entries: CheckedEntry[];
      basicLands: CheckedEntry[];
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
    signal,
  }: DeckCheckOptions = {},
): Promise<DeckCheck> {
  if (area && !isOnEarth(area.place)) {
    const { lat, lng } = area.place;
    throw new RangeError(`a search area around ${lat},${lng} isn't on the earth`);
  }
  if (area && !isDistance(area.miles)) {
    throw new RangeError(`a search area of ${area.miles} miles isn't an area`);
  }
  if (signal?.aborted) throw new AbortedError();

  const deadline = performance.now() + timeLimitMs;
  const read = readsBefore(db, deadline, undefined, signal);
  const sections = includedSections(include);
  const counted = deck.entries.filter(({ section }) => sections.has(section));
  // One statement, so the cards, the stock, the shops ranked and their marks are one
  // committed state: a statement reads one snapshot whatever the caller's isolation, and
  // sees its own writes.
  const written = writtenCards(counted);
  const basicLands = [...BASIC_LANDS].join(",");
  const quantities = counted.map(({ quantity }) => quantity).join(",");
  const nonBasic = sql`card_key IS NOT NULL AND card_key <> ALL(string_to_array(${basicLands}, ','))`;
  // The subselect reads the list once. Without it, a reused plan reads it again for each entry.
  const qty = sql`((SELECT string_to_array(${quantities}, ',')::int[]))[place + 1]`;
  const stockJson = deckStockJson(
    mode === "exact"
      ? {
          mode: "exact",
          needed: sql`SELECT printing_id::uuid AS scryfall_id, sum(${qty})::bigint AS needed_qty
            FROM written WHERE ${nonBasic} AND printing_id IS NOT NULL GROUP BY printing_id`,
        }
      : {
          mode: "any",
          needed: sql`SELECT card_key::uuid AS card_key, sum(${qty})::bigint AS needed_qty
            FROM written WHERE ${nonBasic} GROUP BY card_key`,
          requestedPrintings: sql`SELECT DISTINCT printing_id::uuid AS scryfall_id
            FROM written WHERE ${nonBasic} AND printing_id IS NOT NULL`,
        },
    { area, most: mostStockLines },
  );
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
    const looked = counted.map((entry, place) => ({ entry, card: cards[place]! }));
    const setAside = looked.filter(isBasicLand);
    const entries = looked.filter((checked) => !isBasicLand(checked));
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
    const shopsLeftOut = shops.length - reached.length;
    return { ok: true, entries, basicLands: setAside, cover, shopsLeftOut };
  } catch (error) {
    if (isTimedOut(error)) return { ok: false, refusal: "timed-out" };
    throw error;
  }
}

const isBasicLand = ({ card }: CheckedEntry) =>
  card.found === "card" && BASIC_LANDS.has(card.cardKey);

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
