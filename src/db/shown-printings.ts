import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { type Db, jsonObject, rows } from "./query";
import { cardPrinting } from "./schema";

export const isShown = sql`NOT ${cardPrinting.contentWarning} AND ${cardPrinting.missingSince} IS NULL`;

export function cardKeyOf(oracleId: SQLWrapper, printingId: SQLWrapper): SQL {
  return sql`COALESCE(${oracleId}, ${printingId})`;
}

export const cardKey = cardKeyOf(cardPrinting.oracleId, cardPrinting.scryfallId);

// Whether a printing is one of the card with this key (cardKey), read through
// cardPrinting: spelled out, not as cardKey = key, so Postgres finds them by the oracle
// ID's index and the primary key rather than reading every printing.
export function isOfCard(key: string | SQL): SQL {
  return sql`(${cardPrinting.oracleId} = ${key}::uuid
    OR (${cardPrinting.oracleId} IS NULL AND ${cardPrinting.scryfallId} = ${key}::uuid))`;
}

export function isOfCards(list: SQL): SQL {
  return sql`(${cardPrinting.oracleId} = ANY(${list})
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

// @internal
export async function shownPrintings(
  db: Db,
  printingIds: readonly string[],
): Promise<ShownPrinting[]> {
  if (printingIds.length === 0) return [];
  const ids = sql.join(
    printingIds.map((id, place) => sql`(${id}::uuid, ${place}::integer)`),
    sql`, `,
  );
  const shown = shownPrintingJson(sql`given.id`);
  const found = await rows<{ shown: string | null }>(
    db,
    sql`SELECT ${shown} AS shown
      FROM (VALUES ${ids}) AS given(id, place) ORDER BY given.place`,
  );
  return found.flatMap(({ shown }) => (shown === null ? [] : [readShownPrinting(shown)]));
}
