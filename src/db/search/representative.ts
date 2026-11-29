import { sql, type SQL } from "drizzle-orm";
import { printingMarketPrice } from "@/db/prices";
import { cardPrinting, cardSet } from "@/db/schema";
import { COLLECTOR_NUMBER_ORDER, collectorNumberColumns } from "./collector-numbers";
import { defaultPrinting } from "./default-printing";
import { universesBeyond } from "./promo-types";
import { ownSetIsOne, setHasPrinting } from "./set-lookup";

// Which printing stands for each card (decision 69; #133, #134): from the card's
// printings that match the search (copies.ts's `matching`), narrowed to those a counted
// shop has a fitting copy of when there are any, the newest released printing that is
// is:default, else the newest released; English first; unreleased previews only when
// nothing else matches; or, after the fitting copy step, as prefer: says (#136, #137). We
// don't try to match Scryfall's own pick, which isn't documented (research note §3,
// "Which printing stands for a card"). Not a word group: the engine's `results` part
// orders each card's matching printings by representativeOrder and keeps the first.

// What the pick reads of each matching printing, worked out once as `matching` is built:
// its date, set and number, which the orders read too (order.ts), and its own set's ID
// (decision 145), which ownSetIsOne reads with the code; whether it is:default (null
// counts as not, as in a search), whether it's English, and the kinds prefer: can put
// first (#137): is:promo and is:ub.
export const representativeColumns: SQL = sql`${cardPrinting.releasedAt} AS released_at,
  ${cardPrinting.setCode} AS set_code, ${cardPrinting.setId} AS set_id, ${collectorNumberColumns},
  (${defaultPrinting}) IS TRUE AS is_default,
  ${cardPrinting.lang} = 'en' AS english, ${cardPrinting.promo} AS promo,
  ${universesBeyond} AS universes_beyond`;

// The pick, one step a line, over `matching`'s columns: the first printing in this order
// stands for its card. A later step only settles what the steps above it leave tied.

// An in-stock card by a printing a counted shop has a fitting copy of (#134): one in a
// passing pair, which the engine marks `in_stock` on each matching printing (stock.ts's
// hasFittingCopy) before the pick. A card with none is picked by the steps after it
// alone. First, whatever prefer: says.
const FITTING_COPY_FIRST = sql`NOT in_stock`;

// The last steps of the default pick and of prefer:'s kinds of printing: by set code and,
// in one set, by collector number as Scryfall orders them (slz 63, 184, 305; #164).
const SET_AND_NUMBER = [sql`set_code COLLATE "C"`, ...COLLECTOR_NUMBER_ORDER];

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
// best"). Printings released the same day go as Scryfall's do (LOC-33; research note §2,
// "Printings released the same day, for prefer:"): a promo set's after the others for
// oldest and before them for newest, then the lowest Scryfall ID, whatever the language,
// frame or collector number. The promo sets are looked up only for these and for promo
// and atypical (below), not worked out in `matching` for every search, as the prices
// below are.
const matchingSet = { setId: sql`matching.set_id`, setCode: sql`matching.set_code` };
const promoSet = sql`${cardSet.setType} = 'promo'`;
const IN_PROMO_SET = ownSetIsOne(matchingSet, promoSet);
// For oldest and newest a set whose printings are all promos counts as a promo set too,
// whatever its type: Scryfall shows each of the 40 cards of in:puma in:uma
// date=2018-12-07 by its puma printing with newest and its uma one with oldest, though
// puma's type is masterpiece (Nov 27, 2026; LOC-145). Looked up once a search, a
// printing a set, as the promo sets are.
const notPromo = sql`NOT ${cardPrinting.promo}`;
const somePrintingNotPromo = setHasPrinting(cardSet, notPromo);
const promoLikeSet = sql`(${promoSet} OR NOT ${somePrintingNotPromo})`;
const IN_PROMO_LIKE_SET = ownSetIsOne(matchingSet, promoLikeSet);
const OLDEST = [sql`released_at`, IN_PROMO_LIKE_SET, sql`scryfall_id`];
const NEWEST = [sql`released_at DESC`, sql`${IN_PROMO_LIKE_SET} DESC`, sql`scryfall_id`];

// promo and atypical go by the date as newest does, but settle printings released the
// same day by their set, a promo set's first, then by set code and collector number,
// whatever the language or is:default. Scryfall goes there by its own order of a card's
// printings, which no field we hold records; this is the order that fits most of its
// picks (LOC-137; research note §2, "Printings released the same day, for prefer:promo
// and atypical").
const NEWEST_KIND = [sql`released_at DESC`, sql`${IN_PROMO_SET} DESC`, ...SET_AND_NUMBER];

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
  promo: [sql`NOT promo`, ...NEWEST_KIND],
  default: [sql`NOT is_default`, ...DEFAULT_STEPS],
  atypical: [sql`is_default`, ...NEWEST_KIND],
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
