import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";

// The order of collector numbers in one set, as Scryfall's are (#164), shared by the
// orders (order.ts) and the representative printing's pick (representative.ts), over
// a relation with collectorNumberColumns (`matching`, or the engine's result rows).
// First every digit as one number (slz 63, 184, 305; plst ECL-161, TDC-217, J22-493 as
// 22493; Scryfall's order:set, #142), null for a number with none. Then, for numbers
// with the same digits, the number with each character but a letter, digit or hyphen
// read as a space, so a symbol comes before a letter and a number before itself with a
// symbol (por 118, 118†, 118†s, 118s; inv 124, 124★, 124s; sld 1638 before 1638★). Last
// the number itself, for two whose symbols alone differ (124★ against 124†; no paper set
// has such a pair, Nov 3, 2026), so the order is the same every time. Both byte by
// byte, so it doesn't depend on the database's collation.
export const COLLECTOR_NUMBER_ORDER: SQL[] = [
  sql`collector_digits`,
  sql`collector_plain COLLATE "C"`,
  sql`collector_number COLLATE "C"`,
];

// What the order reads of a printing: its collector number, and the two keys the
// printing stores for it (schema.ts). Working them out in the search took two pattern
// replacements for every matching printing, 95 ms of f:commander's 890.
export const collectorNumberColumns: SQL = sql`${cardPrinting.collectorNumber} AS collector_number,
  ${cardPrinting.collectorDigits} AS collector_digits,
  ${cardPrinting.collectorPlain} AS collector_plain`;
