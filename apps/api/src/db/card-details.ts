import { sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import type { CardImage } from "@/lib/contract";
import type { printingShape } from "@/lib/scryfall/shapes";
import { currentMarketPrices, printingMarketPrices, type PrintingMarketPrices } from "./prices";
import { rows, type Db } from "./query";
import { cardPrinting, cardSet } from "./schema";
import { isCurrent } from "./search/set-lookup";
import { cardKey, isShown } from "./shown-printings";

export type StoredPrinting = z.infer<typeof printingShape>;
type StoredFace = NonNullable<StoredPrinting["card_faces"]>[number];

interface PrintingRow {
  scryfall_id: string;
  oracle_id: string | null;
  card_key: string;
  type_line: string;
  set_id: string | null;
  data: StoredPrinting;
}

const printingFields = sql`
    ${cardPrinting.scryfallId}::text AS scryfall_id,
    ${cardPrinting.oracleId}::text AS oracle_id,
    ${cardKey}::text AS card_key,
    ${cardPrinting.typeLine} AS type_line,
    ${cardPrinting.setId}::text AS set_id,
    ${cardPrinting.data} AS data
`;

const PRINTING_SELECT = sql`SELECT ${printingFields} FROM ${cardPrinting}`;

export interface PricedPrinting extends PrintingRow {
  market_prices: PrintingMarketPrices;
}

export function pricedPrintingJson(id: SQL): SQL {
  return sql`(
    SELECT row_to_json(chosen) FROM (
      SELECT ${printingFields},
        ${currentMarketPrices(cardPrinting.scryfallId, cardPrinting.finishes)} AS market_prices
      FROM ${cardPrinting} WHERE ${cardPrinting.scryfallId} = ${id}
    ) chosen
  )`;
}

export async function readPrintingRowsByIds(
  db: Db,
  ids: readonly string[],
): Promise<PrintingRow[]> {
  if (ids.length === 0) return [];
  const idList = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const found = await rows<PrintingRow>(
    db,
    sql`${PRINTING_SELECT} WHERE ${cardPrinting.scryfallId} IN (${idList}) AND ${isShown}`,
  );
  const byId = new Map(found.map((row) => [row.scryfall_id, row]));
  const ordered: PrintingRow[] = [];
  for (const id of ids) {
    const row = byId.get(id.toLowerCase());
    if (row) ordered.push(row);
  }
  return ordered;
}

type SetNumber = { setCode: string; collectorNumber: string };

async function readPrintingBySetNumber(
  db: Db,
  { setCode, collectorNumber }: SetNumber,
): Promise<PrintingRow[]> {
  const normalizedSet = setCode.trim().toLowerCase();
  const normalizedNumber = collectorNumber.trim();
  const currentSetId = sql`(
    SELECT ${cardSet.scryfallId} FROM ${cardSet}
    WHERE ${isCurrent(cardSet)} AND ${cardSet.code} = ${normalizedSet}
    LIMIT 1
  )`;
  return rows<PrintingRow>(
    db,
    sql`
      ${PRINTING_SELECT}
      WHERE ${cardPrinting.setCode} = ${normalizedSet}
        AND lower(${cardPrinting.collectorNumber}) = lower(${normalizedNumber})
        AND ${isShown}
      ORDER BY
        (${cardPrinting.setId} = ${currentSetId}) DESC NULLS LAST,
        (${cardPrinting.collectorNumber} = ${normalizedNumber}) DESC,
        (${cardPrinting.lang} = 'en') DESC,
        ${cardPrinting.releasedAt} DESC,
        ${cardPrinting.scryfallId} ASC
      LIMIT 1
    `,
  );
}

function webp(uris: StoredPrinting["image_uris"]) {
  if (!uris) return null;
  const { thumb, grid, display } = uris;
  if (typeof thumb !== "string" || typeof grid !== "string" || typeof display !== "string") {
    return null;
  }
  return { thumb, grid, display };
}

// Split and Adventure cards share a picture.
export function printingImages(data: StoredPrinting): CardImage[] {
  const whole = webp(data.image_uris);
  if (whole) return [{ face: 0, name: data.name, urls: whole }];
  return (data.card_faces ?? []).flatMap((part, face) => {
    const urls = webp(part.image_uris);
    return urls ? [{ face, name: part.name || data.name, urls }] : [];
  });
}

function faceImages(data: StoredPrinting, images: CardImage[]): (CardImage | null)[] {
  const shared = webp(data.image_uris) !== null;
  return (data.card_faces ?? []).map(
    (_, index) => images.find(({ face }) => face === (shared ? 0 : index)) ?? null,
  );
}

function characteristics(data: StoredPrinting | StoredFace) {
  return {
    manaValue: data.cmc ?? null,
    colors: data.colors ?? null,
    power: data.power ?? null,
    toughness: data.toughness ?? null,
    loyalty: data.loyalty ?? null,
    defense: typeof data.defense === "string" ? data.defense : null,
  };
}

function artwork(data: StoredPrinting | StoredFace) {
  return {
    illustrationId: data.illustration_id ?? null,
    artist: data.artist || null,
    flavorName: data.flavor_name ?? null,
    printedName: data.printed_name ?? null,
    printedText: data.printed_text ?? null,
  };
}

function faceDetails(face: StoredFace) {
  return {
    name: face.name,
    oracleId: face.oracle_id ?? null,
    layout: face.layout ?? null,
    manaCost: face.mana_cost || null,
    typeLine: face.type_line ?? null,
    oracleText: face.oracle_text || null,
    flavorText: face.flavor_text || null,
    ...characteristics(face),
    ...artwork(face),
  };
}

export function cardDetails(
  row: PrintingRow,
  marketPrices: PrintingMarketPrices,
  isShownImage: (image: CardImage) => boolean = () => true,
) {
  const { data } = row;
  const images = printingImages(data).filter(isShownImage);
  const pictures = faceImages(data, images);
  const faces = (data.card_faces ?? []).map((face, index) => ({
    ...faceDetails(face),
    image: pictures[index]!,
  }));
  function joinedFaceText(field: "manaCost" | "oracleText" | "flavorText") {
    const parts = faces.map((face) => face[field]).filter(Boolean);
    return parts.join(field === "manaCost" ? " // " : "\n//\n") || null;
  }
  return {
    card: {
      cardKey: row.card_key,
      oracleId: row.oracle_id,
      name: data.name,
      manaCost: data.mana_cost || joinedFaceText("manaCost"),
      typeLine: row.type_line,
      oracleText: data.oracle_text || joinedFaceText("oracleText"),
      ...characteristics(data),
      keywords: data.keywords,
      colorIdentity: data.color_identity,
    },
    printing: {
      scryfallId: row.scryfall_id,
      setId: row.set_id,
      setCode: data.set,
      setName: typeof data.set_name === "string" ? data.set_name : null,
      setType: typeof data.set_type === "string" ? data.set_type : null,
      collectorNumber: data.collector_number,
      releasedAt: data.released_at,
      rarity: data.rarity,
      language: data.lang,
      layout: data.layout,
      legalities: data.legalities,
      finishes: data.finishes,
      marketPrices,
      frame: data.frame,
      promoTypes: data.promo_types ?? [],
      frameEffects: data.frame_effects ?? [],
      borderColor: data.border_color,
      fullArt: data.full_art ?? null,
      textless: data.textless ?? null,
      variation: data.variation ?? null,
      ...artwork(data),
      flavorText: data.flavor_text || joinedFaceText("flavorText"),
      images,
    },
    faces,
  };
}

export type CardDetails = ReturnType<typeof cardDetails>;
type Selection = { ids: readonly string[] } | SetNumber;
type Format<T> = (details: CardDetails, source: StoredPrinting) => T;

export function readCardDetails(db: Db, selection: Selection): Promise<CardDetails[]>;
export function readCardDetails<T>(db: Db, selection: Selection, format: Format<T>): Promise<T[]>;
export async function readCardDetails<T>(db: Db, selection: Selection, format?: Format<T>) {
  const found =
    "ids" in selection
      ? await readPrintingRowsByIds(db, selection.ids)
      : await readPrintingBySetNumber(db, selection);
  const prices = await printingMarketPrices(
    db,
    found.map((row) => row.scryfall_id),
  );
  return found.map((row) => {
    const details = cardDetails(row, prices.get(row.scryfall_id) ?? {});
    return format ? format(details, row.data) : details;
  });
}
