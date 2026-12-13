import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { jsonObject } from "./query";
import { cardPrinting } from "./schema";

export const isShown = sql`NOT ${cardPrinting.contentWarning} AND ${cardPrinting.missingSince} IS NULL`;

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

export interface ShownPrinting {
  cardKey: string;
  oracleId: string | null;
  name: string;
  printing: { scryfallId: string; setCode: string; collectorNumber: string; releasedAt: string };
}

type Lookups<T> = { [K in keyof T]-?: T[K] extends object ? Lookups<T[K]> : SQL };

const SHOWN_FIELDS: Lookups<ShownPrinting> = {
  cardKey: sql`${cardKey}`,
  oracleId: sql`${cardPrinting.oracleId}`,
  name: sql`${cardPrinting.name}`,
  printing: {
    scryfallId: sql`${cardPrinting.scryfallId}`,
    setCode: sql`${cardPrinting.setCode}`,
    collectorNumber: sql`${cardPrinting.collectorNumber}`,
    releasedAt: sql`${cardPrinting.releasedAt}::text`,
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
  return JSON.parse(json) as ShownPrinting;
}
