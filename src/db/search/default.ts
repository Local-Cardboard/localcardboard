import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { inList } from "./compare";
import { hasFrameEffect, inFrames } from "./look";
import { fullArt, oversized, textless } from "./picture";
import { hasPromoType } from "./promo-kinds";
import { setTypeIs } from "./set-kinds";
import { fractureFoil, galaxyFoil, glossy, surgeFoil } from "./special-foils";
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
const TRADITIONAL_BORDERS = ["black", "white", "silver"];
const borderList = inList(TRADITIONAL_BORDERS);
const traditionalBorder = sql`${cardPrinting.borderColor} IN (${borderList})`;
const frameTreatment = sql`${hasFrameEffect("showcase")} OR ${hasFrameEffect("colorshifted")}
  OR ${hasFrameEffect("extendedart")}`;
const specialFoil = sql`${glossy} OR ${surgeFoil} OR ${galaxyFoil} OR ${fractureFoil}`;
const traditionalFinish = sql`${cardPrinting.finishes} ? 'nonfoil'
  OR (${cardPrinting.finishes} ? 'foil' AND NOT (${specialFoil}))`;

// What Scryfall leaves out besides, measured: its is:default finds none of the
// printings with an inverted frame, stamped, date-stamped, playtest, serialized or
// booster fun, in a masterpiece set, or oversized (Oct 30, 2026). The blog's own
// search for "normal" frames leaves out the first four and masterpieces.
const MEASURED_PROMO_TYPES = ["stamped", "datestamped", "playtest", "serialized", "boosterfun"];
const measuredPromo = sql.join(MEASURED_PROMO_TYPES.map(hasPromoType), sql` OR `);
const MASTERPIECE = "masterpiece";
const measured = sql`${hasFrameEffect("inverted")} OR ${measuredPromo}
  OR ${setTypeIs(MASTERPIECE)} OR ${oversized}`;

const frames = inFrames(TRADITIONAL_FRAMES);
const defaultPrinting: SQL = sql`${frames} AND ${traditionalBorder}
  AND NOT (${frameTreatment}) AND NOT ${fullArt} AND NOT ${textless}
  AND (${traditionalFinish}) AND NOT (${measured})`;
