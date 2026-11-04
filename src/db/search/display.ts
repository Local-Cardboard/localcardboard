import { sql, SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";

// A result's display fields (spec #174, "Search results"): what a result shows of its
// printing, beside what search works out for it (whether it's in stock, its shops). Each
// field's lookup sits beside its place in a result, here and nowhere else: adding one
// (M5 picks which, #12) is its type in DisplayFields and its lookup in DISPLAY_FIELDS.
// They are looked up by printing ID for the shown page's results only, in the last step
// of the engine's one statement, so the time limit covers them too (decision 71); the
// fitting copy rule's `matching` carries only what the pick and the sort read
// (copies.ts). Not a word group.

export interface DisplayFields {
  // Null only for a reversible card whose sides are different cards (decision 47).
  oracleId: string | null;
  name: string;
  printing: { scryfallId: string; setCode: string; collectorNumber: string; releasedAt: string };
}

// A lookup for each field, under its place in a result, read through cardPrinting as
// the shown printing.
type Lookups<T> = { [K in keyof T]-?: T[K] extends object ? Lookups<T[K]> : SQL };

const DISPLAY_FIELDS: Lookups<DisplayFields> = {
  oracleId: sql`${cardPrinting.oracleId}`,
  name: sql`${cardPrinting.name}`,
  printing: {
    scryfallId: sql`${cardPrinting.scryfallId}`,
    setCode: sql`${cardPrinting.setCode}`,
    collectorNumber: sql`${cardPrinting.collectorNumber}`,
    releasedAt: sql`${cardPrinting.releasedAt}::text`,
  },
};

// The fields as one JSON object, its keys their places in a result.
function jsonObject(lookups: Record<string, unknown>): SQL {
  const pairs = Object.entries(lookups).flatMap(([key, lookup]) => [
    sql.raw(`'${key}'`),
    lookup instanceof SQL ? lookup : jsonObject(lookup as Record<string, unknown>),
  ]);
  return sql`json_build_object(${sql.join(pairs, sql`, `)})`;
}

// The display fields of the printing with this ID as JSON text, for displayFields; null
// for no printing, as on the one row a page past the last returns.
export function displayJson(printingId: SQL): SQL {
  return sql`(
    SELECT ${jsonObject(DISPLAY_FIELDS)}::text
    FROM ${cardPrinting} WHERE ${cardPrinting.scryfallId} = ${printingId}
  )`;
}

export function displayFields(json: string): DisplayFields {
  return JSON.parse(json) as DisplayFields;
}
