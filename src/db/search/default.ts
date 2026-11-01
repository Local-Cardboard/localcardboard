import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { inList } from "./compare";
import { fullArt, hasFrameEffect, inFrames, oversized, textless } from "./printing-look";
import { fractureFoil, galaxyFoil, glossy, hasPromoType, surgeFoil } from "./promo-types";
import { setTypeIs } from "./set-lookup";
import type { WordGroup } from "./word-group";

// Default and atypical printings (#95), as Scryfall matches them (research note §2,
// "Default and atypical printings"). Every printing is one or the other: Scryfall's
// is:default is:atypical and -is:default -is:atypical find nothing (Oct 30, 2026).
export const defaultWords: WordGroup = {
  isWords: {
    default: () => defaultPrinting,
    atypical: () => sql`not (${defaultPrinting})`,
  },
};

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
// Other finishes and card stocks Scryfall doesn't count as a traditional foil, measured:
// its is:default finds none of the foil-only printings embossed, ripple foil, rainbow
// foil, plastic or thick, but finds those also nonfoil (283 ripple foils, 6 plastic
// tokens), as it does surge foils; a foil-only dazzle foil is default (Oct 31, 2026).
const SPECIAL_FINISH_PROMO_TYPES = ["embossed", "ripplefoil", "rainbowfoil", "plastic", "thick"];
const specialFinishes = SPECIAL_FINISH_PROMO_TYPES.map((promoType) => hasPromoType(promoType));
const specialFinish = sql.join(specialFinishes, sql` OR `);
const specialFoil = sql`${glossy} OR ${surgeFoil} OR ${galaxyFoil} OR ${fractureFoil}
  OR ${specialFinish}`;
// Etched counts as a foil here: the only etched-only printings meeting every other
// criterion are 3 default ones (Mox Opal, sld 1072) and 15 thick atypical ones (Nov 1).
const FOIL_FINISHES = ["foil", "etched"];
const foilFinishList = inList(FOIL_FINISHES);
const traditionalFinish = sql`${cardPrinting.finishes} ? 'nonfoil'
  OR (${cardPrinting.finishes} ?| array[${foilFinishList}] AND NOT (${specialFoil}))`;

// What Scryfall leaves out besides, measured: its is:default finds none of the
// printings with an inverted frame, stamped, date-stamped, playtest, serialized or
// booster fun, in a masterpiece set, or oversized (Oct 30, 2026), nor upside down (Oct
// 31). The blog's own search for "normal" frames leaves out the first four and
// masterpieces.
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
const defaultPrinting: SQL = sql`${frames} AND ${traditionalBorder}
  AND NOT (${frameTreatment}) AND NOT ${fullArt} AND NOT ${textless}
  AND (${traditionalFinish}) AND NOT (${specialEdition})`;
