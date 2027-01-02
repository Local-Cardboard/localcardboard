import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { CardImage } from "@/lib/contract";
import { jsonObject } from "./query";
import { cardPrinting } from "./schema";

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

// Detoasts card_printing.data once via jsonb_to_record, short-circuiting single-face and
// shared-image printings without expanding a single-element jsonb array.
export const printingImagesJson = sql`(
  SELECT CASE
    WHEN images.image_uris->>'grid' IS NOT NULL
      THEN json_build_array(json_build_object(
        'face', 0,
        'name', ${cardPrinting.name},
        'urls', json_build_object(
          'thumb', images.image_uris->'thumb',
          'grid', images.image_uris->'grid',
          'display', images.image_uris->'display'
        )
      ))
    ELSE (
      SELECT json_agg(json_build_object(
        'face', position - 1,
        'name', COALESCE(NULLIF(part->>'name', ''), ${cardPrinting.name}),
        'urls', json_build_object('thumb', uris->'thumb', 'grid', uris->'grid', 'display', uris->'display')
      ) ORDER BY position)
      FROM jsonb_array_elements(NULLIF(images.card_faces, 'null'::jsonb)) WITH ORDINALITY AS pictures(part, position)
      CROSS JOIN LATERAL (SELECT part->'image_uris' AS uris OFFSET 0) links
      WHERE uris->>'grid' IS NOT NULL
    )
  END
  FROM jsonb_to_record(${cardPrinting.data}) AS images(image_uris jsonb, card_faces jsonb)
)`;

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
    FROM ${cardPrinting} WHERE ${cardPrinting.scryfallId} = ${printingId} AND ${isShown}
  )`;
}

export function readShownPrinting(json: string): ShownPrinting {
  const { printing, ...card }: StoredPrinting = JSON.parse(json);
  return { ...card, printing: { ...printing, images: shownImages(printing.images) } };
}
