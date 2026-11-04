import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { type Db, jsonObject, rows } from "./query";
import { cardPrinting } from "./schema";

// Shown printings (spec #187, "The shown printings module"): which printings search and
// screens may show, which card each stands for, and what a shown printing carries. One of
// the catalogue's shared rules, beside name folding (fold.ts), outside search: search's
// word groups, "did you mean", the stock module and the pages read printings through it,
// and nothing else spells these rules out.

// Whether a printing may be shown, read through cardPrinting: never one with a content
// warning (decision 49), nor a missing one, which Scryfall no longer lists (decision 77),
// whatever a search says. They stay loaded, so a shop's copy still matches.
export const isShown = sql`NOT ${cardPrinting.contentWarning} AND ${cardPrinting.missingSince} IS NULL`;

// A card's key, from a printing's oracle ID and Scryfall ID: its oracle ID, or for a
// reversible card whose sides are different cards, which has none, the printing's own ID
// (decision 47). The digital-only printings the print counts read are keyed so too.
export function cardKeyOf(oracleId: SQLWrapper, printingId: SQLWrapper): SQL {
  return sql`COALESCE(${oracleId}, ${printingId})`;
}

// The card a printing stands for, read through cardPrinting.
export const cardKey = cardKeyOf(cardPrinting.oracleId, cardPrinting.scryfallId);

// Whether a printing is one of the card with this key (cardKey), read through
// cardPrinting: spelled out, not as cardKey = key, so Postgres finds them by the oracle
// ID's index and the primary key rather than reading every printing.
export function isOfCard(key: string): SQL {
  return sql`(${cardPrinting.oracleId} = ${key}::uuid
    OR (${cardPrinting.oracleId} IS NULL AND ${cardPrinting.scryfallId} = ${key}::uuid))`;
}

// What a shown printing carries: a search result's display fields (spec #174, "Search
// results"), beside what search works out for it (whether it's in stock, its shops).
// Each field's lookup sits beside its place, here and nowhere else: adding one (M5 picks
// which, #12) is its type in ShownPrinting and its lookup in SHOWN_FIELDS. Search looks
// them up by printing ID for the shown page's results only, in the last step of its one
// statement, so the time limit covers them too (decision 71).
export interface ShownPrinting {
  // The card's key (cardKey): what a result links to its card by.
  cardKey: string;
  // Null only for a reversible card whose sides are different cards (decision 47).
  oracleId: string | null;
  name: string;
  printing: { scryfallId: string; setCode: string; collectorNumber: string; releasedAt: string };
}

// A lookup for each field, under its place, read through cardPrinting.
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

// Every shown field of the printing as one JSON object.
const shownFieldsJson = jsonObject(SHOWN_FIELDS);

// The shown printing with this ID as JSON text, for readShownPrinting; null when there's
// no such printing or it isn't shown, as on the one row a page past the last returns.
export function shownPrintingJson(printingId: SQL): SQL {
  return sql`(
    SELECT ${shownFieldsJson}::text
    FROM ${cardPrinting} WHERE ${cardPrinting.scryfallId} = ${printingId} AND ${isShown}
  )`;
}

export function readShownPrinting(json: string): ShownPrinting {
  return JSON.parse(json) as ShownPrinting;
}

// The shown printings among these, in the order given, leaving out any that isn't shown.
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
