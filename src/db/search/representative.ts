import { sql, type SQL } from "drizzle-orm";
import { printingMarketPrice } from "@/db/prices";
import { cardPrinting, cardSet } from "@/db/schema";
import { COLLECTOR_NUMBER_ORDER, collectorNumberColumns } from "./collector-numbers";
import { defaultPrinting } from "./default-printing";
import { universesBeyond } from "./promo-types";
import { ownSetIsOne, setHasPrinting } from "./set-lookup";

export const representativeColumns: SQL = sql`${cardPrinting.releasedAt} AS released_at,
  ${cardPrinting.setCode} AS set_code, ${cardPrinting.setId} AS set_id, ${collectorNumberColumns},
  (${defaultPrinting}) IS TRUE AS is_default,
  ${cardPrinting.lang} = 'en' AS english, ${cardPrinting.promo} AS promo,
  ${universesBeyond} AS universes_beyond`;

const FITTING_COPY_FIRST = sql`NOT in_stock`;

// The last steps of the default pick and of prefer:'s kinds of printing: by set code and,
// in one set, by collector number as Scryfall orders them (slz 63, 184, 305; #164).
const SET_AND_NUMBER = [sql`set_code COLLATE "C"`, ...COLLECTOR_NUMBER_ORDER];

const DEFAULT_STEPS: SQL[] = [
  sql`released_at > current_date`,
  sql`NOT english`,
  sql`NOT is_default`,
  sql`released_at DESC`,
  ...SET_AND_NUMBER,
];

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
