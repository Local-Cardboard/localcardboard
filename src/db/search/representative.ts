import { sql, type SQL } from "drizzle-orm";
import { printingMarketPrice } from "@/db/prices";
import { cardPrinting } from "@/db/schema";
import { COLLECTOR_NUMBER_ORDER } from "./collector-numbers";
import { defaultPrinting } from "./default-printing";
import { universesBeyond } from "./promo-types";

// Which printing stands for each card (decision 69; #133, #134): from the card's
// printings that match the search (copies.ts's `matching`), narrowed to those a counted
// shop has a fitting copy of when there are any, the newest released printing that is
// is:default, else the newest released; English first; unreleased previews only when
// nothing else matches; or, after the fitting copy step, as prefer: says (#136, #137). We
// don't try to match Scryfall's own pick, which isn't documented (research note §3,
// "Which printing stands for a card"). Not a word group: the engine's `results` part
// orders each card's matching printings by representativeOrder and keeps the first.

// What the pick reads of each matching printing, worked out once as `matching` is built:
// its date, set and number, which the orders read too (order.ts); whether it is:default
// (null counts as not, as in a search), whether it's English, and the kinds prefer: can
// put first (#137): is:promo and is:ub.
export const representativeColumns: SQL = sql`${cardPrinting.releasedAt} AS released_at,
  ${cardPrinting.setCode} AS set_code, ${cardPrinting.collectorNumber} AS collector_number,
  (${defaultPrinting}) IS TRUE AS is_default,
  ${cardPrinting.lang} = 'en' AS english, ${cardPrinting.promo} AS promo,
  ${universesBeyond} AS universes_beyond`;

// The pick, one step a line, over `matching`'s columns: the first printing in this order
// stands for its card. A later step only settles what the steps above it leave tied.

// An in-stock card by a printing a counted shop has a fitting copy of (#134): one in a
// passing pair (copies.ts's `fitting`, so inside the search area when there is one). A
// card with none is picked by the steps after it alone. First, whatever prefer: says.
// IN, not EXISTS, so Postgres hashes `fitting` once (as stock.ts's inStock); its
// scryfall_id is never null.
const FITTING_COPY_FIRST = sql`scryfall_id NOT IN (SELECT fitting.scryfall_id FROM fitting)`;

// Printings released the same day: English, then is:default, then by set code and, in
// one set, by collector number as Scryfall orders them (slz 63, 184, 305; #164).
const SET_AND_NUMBER = [sql`set_code COLLATE "C"`, ...COLLECTOR_NUMBER_ORDER];
const SAME_DAY = [sql`NOT english`, sql`NOT is_default`, ...SET_AND_NUMBER];

// Without prefer:, or with prefer:best.
const DEFAULT_STEPS: SQL[] = [
  // Unreleased previews last: a released printing in any language comes first.
  sql`released_at > current_date`,
  // English first, even before default: a non-English printing only when no English one
  // matches.
  sql`NOT english`,
  sql`NOT is_default`,
  sql`released_at DESC`,
  ...SET_AND_NUMBER,
];

// The default pick's order, for the engine's order of one card's printings with
// unique:prints (#138).
export const defaultPickOrder: SQL = sql.join(DEFAULT_STEPS, sql`, `);

// By the date alone, whatever the language or frame, the newest to an unreleased preview
// too, as Scryfall's oldest and newest do (research note §2, "prefer:oldest, newest and
// best").
const OLDEST = [sql`released_at`, ...SAME_DAY];
const NEWEST = [sql`released_at DESC`, ...SAME_DAY];

// By the printing's one market price, as usd reads it (nonfoil, else foil, else etched),
// the cheapest or the dearest first, as Scryfall's usd-low and usd-high do; one with no
// market price after every one with one, and equal ones by the default pick (#144;
// research note §2, "prefer:usd-low, usd-high and cheapest:usd"). Looked up only for
// these, not worked out in `matching` for every search; `matching.` keeps the lookup's
// own scryfall_id from shadowing the printing's.
const marketPrice = printingMarketPrice(sql`matching.scryfall_id`);
const BY_PRICE: Record<string, SQL[]> = {
  "usd-low": [sql`${marketPrice} ASC NULLS LAST`, ...DEFAULT_STEPS],
  "usd-high": [sql`${marketPrice} DESC NULLS LAST`, ...DEFAULT_STEPS],
};

// The steps after the fitting copy one for each built prefer: value (words.ts), in place
// of the default steps. A kind of printing comes first, so a card with none of that kind
// matching is picked by the steps after it alone; then promo and atypical go by the date
// as newest does, and default and ub and notub by the default pick, as Scryfall's do
// (#137; research note §2, "prefer: by kind of printing").
const PREFERENCES: Record<string, SQL[]> = {
  best: DEFAULT_STEPS,
  oldest: OLDEST,
  newest: NEWEST,
  promo: [sql`NOT promo`, ...NEWEST],
  default: [sql`NOT is_default`, ...DEFAULT_STEPS],
  atypical: [sql`is_default`, ...NEWEST],
  universesbeyond: [sql`NOT universes_beyond`, ...DEFAULT_STEPS],
  notuniversesbeyond: [sql`universes_beyond`, ...DEFAULT_STEPS],
  ...BY_PRICE,
};

// The order the engine's `results` part keeps the first printing of, for the search's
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
