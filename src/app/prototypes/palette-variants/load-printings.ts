// Throwaway (prototype only): fetches all shown printings of a card with artist,
// set symbol, card image, and counted-shop stock and shop prices inside the search area.
import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import type { Area } from "@/db/geography";
import { cardPrinting, cardSet } from "@/db/schema";
import { isOfCard, isShown } from "@/db/shown-printings";
import { cardStock, type CardStockLine } from "@/db/stock";
import type {
  CardPrintingOption,
  CardPrintingsResponse,
  Distance,
  PrintingShopSummary,
  PrintingStockLine,
} from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TULSA_CENTER = { lat: 36.154, lng: -95.9928 };

export function parseDistance(raw: string | null): Distance {
  if (raw === "10" || raw === "25" || raw === "50" || raw === "any") return raw;
  return "25";
}

function areaOf(distance: Distance): Area | undefined {
  if (distance === "any") return undefined;
  return { place: TULSA_CENTER, miles: Number(distance) };
}

function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

type RawPrintingRow = {
  scryfall_id: string;
  name: string;
  type_line: string;
  set_code: string;
  set_name: string;
  symbol: string | null;
  collector_number: string;
  released_at: string;
  artist: string;
  lang: string;
  image: string | null;
  thumb: string | null;
  promo: boolean;
  full_art: boolean;
  frame_effects: string[] | null;
  rep_rank: number;
};

function summarizeShops(lines: CardStockLine[]): PrintingShopSummary[] {
  const byShop = new Map<
    string,
    {
      slug: string;
      name: string;
      distanceMiles: number | null;
      copies: number | null;
      lowestCents: number | null;
      highestCents: number | null;
      finishes: Set<string>;
      conditions: Set<string>;
      lines: PrintingStockLine[];
    }
  >();

  for (const line of lines) {
    let entry = byShop.get(line.shop.slug);
    if (!entry) {
      entry = {
        slug: line.shop.slug,
        name: line.shop.name,
        distanceMiles: line.shop.distanceMiles ?? null,
        copies: line.quantity,
        lowestCents: null,
        highestCents: null,
        finishes: new Set(),
        conditions: new Set(),
        lines: [],
      };
      byShop.set(line.shop.slug, entry);
    } else if (entry.copies !== null && line.quantity !== null) {
      entry.copies += line.quantity;
    } else if (line.quantity === null) {
      entry.copies = null;
    }

    entry.finishes.add(line.finish);
    entry.conditions.add(line.condition);

    let lineCents: number | null = null;
    if (line.shopPrice !== null) {
      const parsed = Math.round(Number(line.shopPrice) * 100);
      if (Number.isFinite(parsed)) {
        lineCents = parsed;
        if (entry.lowestCents === null || parsed < entry.lowestCents) {
          entry.lowestCents = parsed;
        }
        if (entry.highestCents === null || parsed > entry.highestCents) {
          entry.highestCents = parsed;
        }
      }
    }

    entry.lines.push({
      finish: line.finish,
      condition: line.condition,
      quantity: line.quantity,
      shopPrice: lineCents !== null ? formatCents(lineCents) : null,
      shopPriceCents: lineCents,
    });
  }

  return [...byShop.values()]
    .sort((a, b) => {
      const da = a.distanceMiles ?? Number.POSITIVE_INFINITY;
      const db = b.distanceMiles ?? Number.POSITIVE_INFINITY;
      if (da !== db) return da - db;
      return a.name.localeCompare(b.name);
    })
    .map((entry) => ({
      slug: entry.slug,
      name: entry.name,
      distanceMiles:
        entry.distanceMiles !== null ? Math.round(entry.distanceMiles * 10) / 10 : null,
      copies: entry.copies,
      lowestPrice: entry.lowestCents !== null ? formatCents(entry.lowestCents) : null,
      lowestPriceCents: entry.lowestCents,
      highestPrice: entry.highestCents !== null ? formatCents(entry.highestCents) : null,
      finishes: [...entry.finishes],
      conditions: [...entry.conditions],
      lines: entry.lines,
    }));
}

export async function loadCardPrintings(
  key: string,
  face: string,
  distance: Distance,
): Promise<CardPrintingsResponse | null> {
  if (!UUID.test(key)) return null;
  const db = getDb();
  const area = areaOf(distance);
  const ofCard = isOfCard(key);

  const [rawRows, stockLines] = await Promise.all([
    db.execute<RawPrintingRow>(
      sql`
        SELECT
          ${cardPrinting.scryfallId}::text AS scryfall_id,
          ${cardPrinting.name} AS name,
          ${cardPrinting.typeLine} AS type_line,
          ${cardPrinting.setCode} AS set_code,
          COALESCE(${cardSet.name}, ${cardPrinting.data}->>'set_name', ${cardPrinting.setCode}) AS set_name,
          ${cardSet.iconSvgUri} AS symbol,
          ${cardPrinting.collectorNumber} AS collector_number,
          ${cardPrinting.releasedAt}::text AS released_at,
          COALESCE(
            NULLIF(${cardPrinting.data}->>'artist', ''),
            NULLIF(${cardPrinting.data}->'card_faces'->0->>'artist', ''),
            'Unknown artist'
          ) AS artist,
          ${cardPrinting.lang} AS lang,
          COALESCE(
            (SELECT f->'image_uris'->>'grid'
             FROM jsonb_array_elements(${cardPrinting.data}->'card_faces') f
             WHERE f->>'name' = ${face} AND f ? 'image_uris'
             LIMIT 1),
            ${cardPrinting.data}->'image_uris'->>'grid',
            ${cardPrinting.data}->'card_faces'->0->'image_uris'->>'grid'
          ) AS image,
          COALESCE(
            (SELECT f->'image_uris'->>'thumb'
             FROM jsonb_array_elements(${cardPrinting.data}->'card_faces') f
             WHERE f->>'name' = ${face} AND f ? 'image_uris'
             LIMIT 1),
            ${cardPrinting.data}->'image_uris'->>'thumb',
            ${cardPrinting.data}->'card_faces'->0->'image_uris'->>'thumb'
          ) AS thumb,
          ${cardPrinting.promo} AS promo,
          ${cardPrinting.fullArt} AS full_art,
          ${cardPrinting.frameEffects} AS frame_effects,
          row_number() OVER (
            ORDER BY
              (${cardPrinting.lang} = 'en') DESC,
              COALESCE((${cardPrinting.data}->>'digital')::boolean, false),
              (${cardPrinting.releasedAt} <= current_date) DESC,
              (${cardPrinting.data}->>'set_type' IN ('core', 'expansion', 'draft_innovation', 'masters', 'commander')) DESC,
              ${cardPrinting.promo},
              ${cardPrinting.fullArt},
              (${cardPrinting.data} ? 'frame_effects'),
              (${cardPrinting.borderColor} = 'black') DESC,
              ${cardPrinting.highresImage} DESC,
              ${cardPrinting.releasedAt} DESC,
              ${cardPrinting.collectorNumber}
          )::int AS rep_rank
        FROM ${cardPrinting}
        LEFT JOIN ${cardSet}
          ON ${cardSet.scryfallId} = (${cardPrinting.data}->>'set_id')::uuid
        WHERE ${isShown} AND ${ofCard}
      `,
      "objects",
    ),
    cardStock(db, key, { area }),
  ]);

  if (rawRows.length === 0) return null;

  const hasEnglish = rawRows.some((r) => r.lang === "en");
  const visibleRows = hasEnglish ? rawRows.filter((r) => r.lang === "en") : rawRows;

  const linesByPrinting = new Map<string, CardStockLine[]>();
  for (const line of stockLines) {
    const bucket = linesByPrinting.get(line.scryfallId);
    if (bucket) bucket.push(line);
    else linesByPrinting.set(line.scryfallId, [line]);
  }

  const allShops = summarizeShops(stockLines);
  const firstRow = visibleRows[0]!;
  let representative = firstRow;
  for (const row of visibleRows) {
    if (row.rep_rank < representative.rep_rank) representative = row;
  }

  const printings: CardPrintingOption[] = visibleRows.map((row) => {
    const shops = summarizeShops(linesByPrinting.get(row.scryfall_id) ?? []);
    let lowestCents: number | null = null;
    for (const shop of shops) {
      if (
        shop.lowestPriceCents !== null &&
        (lowestCents === null || shop.lowestPriceCents < lowestCents)
      ) {
        lowestCents = shop.lowestPriceCents;
      }
    }
    return {
      scryfallId: row.scryfall_id,
      setCode: row.set_code,
      setName: row.set_name,
      symbol: row.symbol,
      collectorNumber: row.collector_number,
      releasedAt: row.released_at,
      artist: row.artist,
      image: row.image,
      thumb: row.thumb ?? row.image,
      promo: row.promo,
      fullArt: row.full_art,
      frameEffects: Array.isArray(row.frame_effects) ? row.frame_effects : [],
      shopCount: shops.length,
      lowestPrice: lowestCents !== null ? formatCents(lowestCents) : null,
      lowestPriceCents: lowestCents,
      shops,
    };
  });

  // Sort printings with local stock first (most shops first), then newest release date.
  printings.sort((a, b) => {
    if (a.shopCount !== b.shopCount) return b.shopCount - a.shopCount;
    if (a.releasedAt !== b.releasedAt) return b.releasedAt.localeCompare(a.releasedAt);
    return a.collectorNumber.localeCompare(b.collectorNumber, undefined, { numeric: true });
  });

  const setCodes = new Set(printings.map((p) => p.setCode));

  return {
    cardKey: key,
    name: firstRow.name,
    typeLine: firstRow.type_line,
    totalShopCount: allShops.length,
    totalPrintingCount: printings.length,
    totalSetCount: setCodes.size,
    representativeId: representative.scryfall_id,
    allShops,
    printings,
  };
}
