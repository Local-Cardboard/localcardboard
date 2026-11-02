import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { defaultPrinting } from "./default-printing";

// Which printing stands for each card (decision 69; #133, #134): from the card's
// printings that match the search (copies.ts's `matching`), narrowed to those a counted
// shop has a fitting copy of when there are any, the newest released printing that is
// is:default, else the newest released; English first; unreleased previews only when
// nothing else matches. We don't try to match Scryfall's own pick, which isn't
// documented (research note §3, "Which printing stands for a card"). Not a word
// group: the engine's `cards` part orders each card's matching printings by
// representativeOrder and keeps the first.

// What the pick reads of each matching printing besides its date, set and number,
// worked out once as `matching` is built: whether it is:default (null counts as not, as
// in a search), and whether it's English.
export const representativeColumns: SQL = sql`(${defaultPrinting}) IS TRUE AS is_default,
  ${cardPrinting.lang} = 'en' AS english`;

// The pick, one step a line, over `matching`'s columns: the first printing in this order
// stands for its card. A later step only settles what the steps above it leave tied.
const PICK_STEPS: SQL[] = [
  // An in-stock card by a printing a counted shop has a fitting copy of (#134): one in a
  // passing pair (copies.ts's `fitting`, so inside the search area when there is one).
  // A card with none is picked by the steps below alone. IN, not EXISTS, so Postgres
  // hashes `fitting` once (as stock.ts's inStock); its scryfall_id is never null.
  sql`scryfall_id NOT IN (SELECT fitting.scryfall_id FROM fitting)`,
  // Unreleased previews last: a released printing in any language comes first.
  sql`released_at > current_date`,
  // English first, even before default: a non-English printing only when no English one
  // matches.
  sql`NOT english`,
  sql`NOT is_default`,
  sql`released_at DESC`,
  // Printings released the same day, the same way every time.
  sql`set_code`,
  sql`collector_number`,
];

export const representativeOrder: SQL = sql.join(PICK_STEPS, sql`, `);
