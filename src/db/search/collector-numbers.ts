import { sql, type SQL } from "drizzle-orm";

// The order of collector numbers in one set, as Scryfall's are (#164), shared by the
// orders (order.ts) and the representative printing's pick (representative.ts), over
// `matching`'s `collector_number` column. First every digit as one number (slz 63, 184,
// 305; plst ECL-161, TDC-217, J22-493 as 22493; Scryfall's order:set, #142), null for a
// number with none. Then, for numbers with the same digits, the number with each
// character but a letter, digit or hyphen read as a space, so a symbol comes before a
// letter (por 118, 118†, 118†s, 118s; inv 124, 124★, 124s), then the number itself
// (sld 1638 before 1638★), both byte by byte, so the order doesn't depend on the
// database's collation.
export const COLLECTOR_NUMBER_ORDER: SQL[] = [
  sql`nullif(regexp_replace(collector_number, '[^0-9]', '', 'g'), '')::numeric`,
  sql`regexp_replace(collector_number, '[^0-9A-Za-z-]', ' ', 'g') COLLATE "C"`,
  sql`collector_number COLLATE "C"`,
];
