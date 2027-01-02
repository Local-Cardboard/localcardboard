import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { CardImage } from "@/lib/contract";
import { printingImagesJsonOf } from "./image-spec";
import { jsonObject } from "./query";
import { cardPrinting, cardPrintingImage } from "./schema";

// Whether a printing in scope is one players see. Scryfall no longer lists a missing one.
export function isShownPrinting(printing: {
  contentWarning: SQLWrapper;
  missingSince: SQLWrapper;
}): SQL {
  return sql`NOT ${printing.contentWarning} AND ${printing.missingSince} IS NULL`;
}

export const isShown = isShownPrinting(cardPrinting);

// Which printing a set and number name when several share them: an English one, then the
// newest, then the lowest Scryfall ID, so a deck list and a card's page name the same one.
export const sharedNumberOrder = sql`(${cardPrinting.lang} = 'en') DESC,
  ${cardPrinting.releasedAt} DESC, ${cardPrinting.scryfallId}`;

export function cardKeyOf(oracleId: SQLWrapper, printingId: SQLWrapper): SQL {
  return sql`COALESCE(${oracleId}, ${printingId})`;
}

export const cardKey = cardKeyOf(cardPrinting.oracleId, cardPrinting.scryfallId);

// Whether a printing is one of the card with this key (cardKey), read through
// cardPrinting: spelled out, not as cardKey = key, so Postgres finds them by the oracle
// ID's index and the primary key rather than reading every printing.
export function isOfCard(
  key: string | SQL,
  printing: { scryfallId: SQLWrapper; oracleId: SQLWrapper } = cardPrinting,
): SQL {
  return sql`(${printing.oracleId} = ${key}::uuid
    OR (${printing.oracleId} IS NULL AND ${printing.scryfallId} = ${key}::uuid))`;
}

export function isOfCards(list: SQL): SQL {
  return sql`((${cardPrinting.oracleId} IS NOT NULL AND ${cardPrinting.oracleId} = ANY(${list}))
    OR (${cardPrinting.oracleId} IS NULL AND ${cardPrinting.scryfallId} = ANY(${list})))`;
}

interface PrintingRow<Images> {
  cardKey: string;
  oracleId: string | null;
  name: string;
  printing: {
    scryfallId: string;
    setCode: string;
    collectorNumber: string;
    releasedAt: string;
    images: Images;
  };
}

export const CARD_IMAGE_BASE = "https://cards.scryfall.io/";

export function isCardImage(url: string | null): boolean {
  return typeof url === "string" && url.startsWith(CARD_IMAGE_BASE);
}

export const isShownImage = ({ urls }: CardImage) => Object.values(urls).every(isCardImage);

export function shownImages(images: CardImage[] | null): CardImage[] {
  return images?.filter(isShownImage) ?? [];
}

// Zero-TOAST when card_printing_image.image_spec is populated; falls back to a single
// jsonb_to_record(card_printing.data) pass when unbackfilled or non-standard.
export const printingImagesJson = printingImagesJsonOf({
  scryfallId: cardPrinting.scryfallId,
  name: cardPrinting.name,
  imageSpec: cardPrintingImage.imageSpec,
  data: cardPrinting.data,
});

type Lookups<T> = { [K in keyof T]-?: T[K] extends object ? Lookups<T[K]> : SQL };

export type ShownPrinting = PrintingRow<CardImage[]>;
type StoredPrinting = PrintingRow<CardImage[] | null>;

const SHOWN_FIELDS: Lookups<StoredPrinting> = {
  cardKey: sql`${cardKey}`,
  oracleId: sql`${cardPrinting.oracleId}`,
  name: sql`${cardPrinting.name}`,
  printing: {
    scryfallId: sql`${cardPrinting.scryfallId}`,
    setCode: sql`${cardPrinting.setCode}`,
    collectorNumber: sql`${cardPrinting.collectorNumber}`,
    releasedAt: sql`${cardPrinting.releasedAt}::text`,
    images: printingImagesJson,
  },
};

const shownFieldsJson = jsonObject(SHOWN_FIELDS);

export function shownPrintingJson(printingId: SQL): SQL {
  return sql`(
    SELECT ${shownFieldsJson}::text
    FROM ${cardPrinting}
    LEFT JOIN ${cardPrintingImage} ON ${cardPrintingImage.scryfallId} = ${cardPrinting.scryfallId}
    WHERE ${cardPrinting.scryfallId} = ${printingId} AND ${isShown}
  )`;
}

export function readShownPrinting(json: string): ShownPrinting {
  const { printing, ...card }: StoredPrinting = JSON.parse(json);
  return { ...card, printing: { ...printing, images: shownImages(printing.images) } };
}
