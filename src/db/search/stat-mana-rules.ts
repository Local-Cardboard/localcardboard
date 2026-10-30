import { sql } from "drizzle-orm";
import { cardPrinting } from "../schema";
import type { WordGroup } from "./word-group";

// The is: words that read a card's stats and mana symbols, as Scryfall was measured to
// apply them (research note §2, "Bears, vanilla, hybrid and Phyrexian"; #88).

// The front face's power and toughness: the card's own, or its first face's.
const frontPower = sql`COALESCE(${cardPrinting.facePower}[1], ${cardPrinting.facePower}[2])`;
const frontToughness = sql`COALESCE(${cardPrinting.faceToughness}[1], ${cardPrinting.faceToughness}[2])`;
const manaValue = sql`${cardPrinting.faceManaValue}[1]`;
// The front face's mana cost (a card with one face has only its own).
const frontCost = sql`(${cardPrinting.faceManaCost}->>0)`;

// A hybrid symbol pairs two colours, or a colour with {2} or {C} ({G/U/P} is one too);
// a Phyrexian symbol ends in /P ({W/P}, {G/U/P}), which the paw print {P} doesn't.
const HYBRID_SYMBOL = String.raw`\{[WUBRGC2]/[WUBRG]`;
const PHYREXIAN_SYMBOL = String.raw`/P\}`;

// A creature, on any face, and no land; whole words, whatever their capitals.
const CREATURE = String.raw`\mCreature\M`;
const LAND = String.raw`\mLand\M`;
// The front face's rules text, reminder text left out.
const frontRules = sql`btrim(COALESCE(${cardPrinting.faceOracleText}[1], ''), E' \\n')`;

export const statManaRuleWords: WordGroup = {
  isWords: {
    // "2/2/2": a 2/2 for two, creature or not (Vehicles count). The front face's stats:
    // a Saga whose back is a 2/2 isn't one, nor a card with 2 power on one face and 2
    // toughness on the other. A face without stats has none, so IS TRUE keeps it out
    // of -is:bear's NULL.
    bear: () => sql`((${frontPower} = 2 AND ${frontToughness} = 2 AND ${manaValue} = 2) IS TRUE)`,
    // A creature with no rules text but reminder text on its front face; its back may
    // say anything (Copy // Horror, a token whose back flies, and Beluna's Gatekeeper,
    // an Adventure creature), but a card whose back alone is a vanilla creature isn't
    // one. No land is, though Dryad Arbor's text is reminder text alone.
    vanilla: () =>
      sql`(${cardPrinting.typeLine} ~* ${CREATURE} AND ${cardPrinting.typeLine} !~* ${LAND}
        AND ${frontRules} = '')`,
    // The front face's cost alone: Scryfall finds no prepare card hybrid only in its
    // second face, nor a card hybrid only in its rules text.
    hybrid: () => sql`${frontCost} ~* ${HYBRID_SYMBOL}`,
    // The front face's cost, or any face's rules text, reminder text included.
    phyrexian: () =>
      sql`(${frontCost} ~* ${PHYREXIAN_SYMBOL} OR EXISTS (SELECT 1
        FROM unnest(${cardPrinting.faceFullOracleText}) AS rules WHERE rules ~* ${PHYREXIAN_SYMBOL}))`,
  },
};
