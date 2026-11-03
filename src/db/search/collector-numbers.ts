import { sql, type SQL } from "drizzle-orm";

// The order of collector numbers in one set, as Scryfall's are (#164), shared by the
// orders (order.ts) and the representative printing's pick (representative.ts), over
// a relation with a `collector_number` column (`matching`, or the engine's result rows).
// First every digit as one number (slz 63, 184, 305; plst ECL-161, TDC-217, J22-493 as
// 22493; Scryfall's order:set, #142), null for a number with none. Then, for numbers
// with the same digits, the number with each character but a letter, digit or hyphen
// read as a space, so a symbol comes before a letter and a number before itself with a
// symbol (por 118, 118†, 118†s, 118s; inv 124, 124★, 124s; sld 1638 before 1638★). Last
// the number itself, for two whose symbols alone differ (124★ against 124†; no paper set
// has such a pair, Nov 3, 2026), so the order is the same every time. Both byte by
// byte, so it doesn't depend on the database's collation.
export const COLLECTOR_NUMBER_ORDER: SQL[] = [
  sql`nullif(regexp_replace(collector_number, '[^0-9]', '', 'g'), '')::numeric`,
  sql`regexp_replace(collector_number, '[^0-9A-Za-z-]', ' ', 'g') COLLATE "C"`,
  sql`collector_number COLLATE "C"`,
];
