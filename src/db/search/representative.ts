import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { defaultPrinting } from "./default-printing";

// Which printing stands for each card (decision 69; #133, #134): from the card's
// printings that match the search (copies.ts's `matching`), narrowed to those a counted
// shop has a fitting copy of when there are any, the newest released printing that is
// is:default, else the newest released; English first; unreleased previews only when
// nothing else matches; or, after the fitting copy step, as prefer: says (#136). We
// don't try to match Scryfall's own pick, which isn't documented (research note §3,
// "Which printing stands for a card"). Not a word group: the engine's `cards` part
// orders each card's matching printings by representativeOrder and keeps the first.

// What the pick reads of each matching printing besides its date, set and number,
// worked out once as `matching` is built: whether it is:default (null counts as not, as
// in a search), and whether it's English.
export const representativeColumns: SQL = sql`(${defaultPrinting}) IS TRUE AS is_default,
  ${cardPrinting.lang} = 'en' AS english`;

// The pick, one step a line, over `matching`'s columns: the first printing in this order
// stands for its card. A later step only settles what the steps above it leave tied.

// An in-stock card by a printing a counted shop has a fitting copy of (#134): one in a
// passing pair (copies.ts's `fitting`, so inside the search area when there is one). A
// card with none is picked by the steps after it alone. First whatever prefer: says.
// IN, not EXISTS, so Postgres hashes `fitting` once (as stock.ts's inStock); its
// scryfall_id is never null.
const FITTING_COPY_FIRST = sql`scryfall_id NOT IN (SELECT fitting.scryfall_id FROM fitting)`;

// Printings released the same day: English, then is:default, then the same way every
// time.
const SAME_DAY = [sql`NOT english`, sql`NOT is_default`, sql`set_code`, sql`collector_number`];

// Without prefer:, or with prefer:best.
const DEFAULT_STEPS: SQL[] = [
  // Unreleased previews last: a released printing in any language comes first.
  sql`released_at > current_date`,
  // English first, even before default: a non-English printing only when no English one
  // matches.
  sql`NOT english`,
  sql`NOT is_default`,
  sql`released_at DESC`,
  sql`set_code`,
  sql`collector_number`,
];

// The steps after the fitting copy one for each built prefer: value (words.ts), in place
// of the default steps. A value may put a step of its own in front of the default ones
// instead (`[promoFirst, ...DEFAULT_STEPS]`). oldest and newest go by the date alone,
// whatever the language or frame, newest to an unreleased preview too, as Scryfall's do
// (research note §2, "prefer:oldest, newest and best").
const PREFERENCES: Record<string, SQL[]> = {
  best: DEFAULT_STEPS,
  oldest: [sql`released_at`, ...SAME_DAY],
  newest: [sql`released_at DESC`, ...SAME_DAY],
};

// The order the engine's `cards` part keeps the first printing of, for the search's
// prefer: value (canonical), if any.
export function representativeOrder(preference?: string): SQL {
  const steps =
    preference === undefined
      ? DEFAULT_STEPS
      : Object.hasOwn(PREFERENCES, preference)
        ? PREFERENCES[preference]
        : undefined;
  if (!steps) throw new Error(`prefer:${preference} has no pick`);
  return sql.join([FITTING_COPY_FIRST, ...steps], sql`, `);
}
