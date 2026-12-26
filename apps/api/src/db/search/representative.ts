import { sql, type SQL } from "drizzle-orm";
import { cardPrinting, cardSet } from "@/db/schema";
import { ownSetIsOne, setHasPrinting, setTypeIs } from "./set-lookup";
import {
  COLLECTOR_NUMBER_ORDER,
  collectorNumberColumns,
  fractureFoil,
  fullArt,
  galaxyFoil,
  glossy,
  hasFrameEffect,
  hasPromoType,
  inFrames,
  inList,
  oversized,
  surgeFoil,
  textless,
  universesBeyond,
} from "./sql-helpers";

// The criteria Scryfall published ("Introducing is:default"): a traditional frame;
// nonfoil or a traditional foil; a black, white or silver border, which leaves out
// borderless printings; no special frame treatment (showcase, colorshifted; the
// futureshifted frame is the future frame); not extended art, full art or textless.
const TRADITIONAL_FRAMES = ["1993", "1997", "2003", "2015"];
// Listed, not "not borderless": gold and yellow borders aren't traditional either.
const TRADITIONAL_BORDERS = ["black", "white", "silver"];
const borderList = inList(TRADITIONAL_BORDERS);
const traditionalBorder = sql`${cardPrinting.borderColor} IN (${borderList})`;
const frameTreatment = sql`${hasFrameEffect("showcase")} OR ${hasFrameEffect("colorshifted")}
  OR ${hasFrameEffect("extendedart")}`;
// Other finishes and card stocks Scryfall doesn't count as a traditional foil: its
// is:default finds no foil-only printing embossed, ripple foil, rainbow foil, plastic or
// thick, but finds those also nonfoil, as it does surge foils. A foil-only dazzle foil
// is default.
const SPECIAL_FINISH_PROMO_TYPES = ["embossed", "ripplefoil", "rainbowfoil", "plastic", "thick"];
const specialFinishes = SPECIAL_FINISH_PROMO_TYPES.map((promoType) => hasPromoType(promoType));
const specialFinish = sql.join(specialFinishes, sql` OR `);
const specialFoil = sql`${glossy} OR ${surgeFoil} OR ${galaxyFoil} OR ${fractureFoil}
  OR ${specialFinish}`;
// Etched counts as a foil here: few etched-only printings meet every other criterion,
// and Scryfall counts some of them default.
const FOIL_FINISHES = ["foil", "etched"];
const foilFinishList = inList(FOIL_FINISHES);
const traditionalFinish = sql`${cardPrinting.finishes} ? 'nonfoil'
  OR (${cardPrinting.finishes} ?| array[${foilFinishList}] AND NOT (${specialFoil}))`;

// What Scryfall leaves out besides: its is:default finds no printing with an inverted
// frame, stamped, date-stamped, playtest, serialized, booster fun, upside down,
// oversized or in a masterpiece set.
const SPECIAL_EDITION_PROMO_TYPES = [
  "stamped",
  "datestamped",
  "playtest",
  "serialized",
  "boosterfun",
  "upsidedown",
];
const specialEditionPromos = SPECIAL_EDITION_PROMO_TYPES.map((promoType) =>
  hasPromoType(promoType),
);
const specialEditionPromo = sql.join(specialEditionPromos, sql` OR `);
const specialEdition = sql`${hasFrameEffect("inverted")} OR ${specialEditionPromo}
  OR ${setTypeIs("masterpiece")} OR ${oversized}`;

const frames = inFrames(TRADITIONAL_FRAMES);
export const defaultPrinting: SQL = sql`${frames} AND ${traditionalBorder}
  AND NOT (${frameTreatment}) AND NOT ${fullArt} AND NOT ${textless}
  AND (${traditionalFinish}) AND NOT (${specialEdition})`;

const WITHOUT_DEFAULT = new Set(["oldest", "newest", "promo"]);

export function picksByDefault(preference: string | undefined): boolean {
  return preference === undefined || !WITHOUT_DEFAULT.has(preference);
}

function pickColumns(isDefault: boolean): SQL {
  const defaultColumn = isDefault
    ? sql`,
  (${defaultPrinting}) IS TRUE AS is_default`
    : sql``;
  return sql`${cardPrinting.releasedAt} AS released_at,
  ${cardPrinting.setCode} AS set_code, ${collectorNumberColumns}${defaultColumn},
  ${cardPrinting.lang} = 'en' AS english`;
}

export const defaultPickColumns: SQL = pickColumns(true);

export function representativeColumnsFor({ isDefault = true }: { isDefault?: boolean } = {}): SQL {
  return sql`${pickColumns(isDefault)},
  ${cardPrinting.setId} AS set_id, ${cardPrinting.promo} AS promo,
  ${universesBeyond} AS universes_beyond`;
}

const FITTING_COPY_FIRST = sql`NOT in_stock`;

// The last steps of the default pick and of prefer:'s kinds of printing: by set code and,
// in one set, by collector number as Scryfall orders them (slz 63, 184, 305; #164).
const SET_AND_NUMBER = [sql`set_code COLLATE "C"`, ...COLLECTOR_NUMBER_ORDER];

const defaultSteps = (today: SQL): SQL[] => [
  sql`released_at > ${today}`,
  sql`NOT english`,
  sql`NOT is_default`,
  sql`released_at DESC`,
  ...SET_AND_NUMBER,
];

const DEFAULT_STEPS = defaultSteps(sql`current_date`);
export const defaultPickOrder: SQL = sql.join(DEFAULT_STEPS, sql`, `);

export function defaultPickOrderAt(now: Date): SQL {
  return sql.join(defaultSteps(sql`${now.toISOString()}::timestamptz::date`), sql`, `);
}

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
// whatever its type, as Scryfall shows puma's printings, though puma's type is
// masterpiece (LOC-145). Looked up once a search, a printing a set, as the promo sets
// are.
const notPromo = sql`NOT ${cardPrinting.promo}`;
const somePrintingNotPromo = setHasPrinting(cardSet, notPromo);
const promoLikeSet = sql`(${promoSet} OR NOT ${somePrintingNotPromo})`;
const IN_PROMO_LIKE_SET = ownSetIsOne(matchingSet, promoLikeSet);
const OLDEST = [sql`released_at`, IN_PROMO_LIKE_SET];
const NEWEST = [sql`released_at DESC`, sql`${IN_PROMO_LIKE_SET} DESC`];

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
// research note §2, "prefer:usd-low, usd-high and cheapest:usd"). The search looks the
// price up as market_price only for these and order:usd, not for every search
// (engine.ts).
const BY_PRICE: Record<string, SQL[]> = {
  "usd-low": [sql`market_price ASC NULLS LAST`, ...DEFAULT_STEPS],
  "usd-high": [sql`market_price DESC NULLS LAST`, ...DEFAULT_STEPS],
};

export function picksByMarketPrice(preference: string | undefined): boolean {
  return preference !== undefined && Object.hasOwn(BY_PRICE, preference);
}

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

// Every pick ends with the lowest Scryfall ID, as two printings can share a set, number and
// day. So the same one is pictured however the rows are stored, and the daemon agrees.
export function representativeOrder(preference?: string): SQL {
  const steps =
    preference === undefined
      ? DEFAULT_STEPS
      : Object.hasOwn(PREFERENCES, preference)
        ? PREFERENCES[preference]
        : undefined;
  if (!steps) throw new Error(`prefer:${preference} has no pick`);
  return sql.join([FITTING_COPY_FIRST, ...steps, sql`scryfall_id`], sql`, `);
}
