import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "../schema";
import type { WordGroup } from "./word-group";

// The is: words that follow the type line, on the rules Scryfall publishes, as it was
// measured to apply them (research note §2, "Spells, permanents, historic, party and
// outlaw"; #87). Each reads the type line across faces, as t: does (Land // Legendary
// Creature — Demon), and matches whole words in it, whatever their capitals.

// The type line's words, as an alternation for a whole-word pattern.
const anyOf = (words: string[]) => `\\m(${words.join("|")})\\M`;

const SPELL_TYPES = anyOf([
  "Artifact",
  "Battle",
  "Creature",
  "Enchantment",
  "Instant",
  "Planeswalker",
  "Sorcery",
]);
// A land is played, not cast; Attractions and Contraptions come from decks of their own,
// and tokens are made.
const NEVER_CAST = anyOf(["Attraction", "Contraption", "Land", "Token"]);
const TOKEN_LAYOUTS = sql`('token', 'double_faced_token')`;
const PERMANENT_TYPES = anyOf([
  "Artifact",
  "Battle",
  "Creature",
  "Enchantment",
  "Land",
  "Planeswalker",
]);
const HISTORIC = anyOf(["Artifact", "Legendary", "Saga"]);
const PARTY = anyOf(["Cleric", "Rogue", "Warrior", "Wizard"]);
const OUTLAWS = anyOf(["Assassin", "Mercenary", "Pirate", "Rogue", "Warlock"]);
const CREATURE = anyOf(["Creature"]);

const typeLineHas = (pattern: string): SQL => sql`${cardPrinting.typeLine} ~* ${pattern}`;

// The type lines of the faces a card can be cast by: a transforming card's front alone
// (its back is never cast), and every face of any other card.
const frontTypeLine = sql`split_part(${cardPrinting.typeLine}, ' // ', 1)`;
const castTypeLine = sql`CASE WHEN ${cardPrinting.layout} = 'transform'
  THEN ${frontTypeLine} ELSE ${cardPrinting.typeLine} END`;
const castFaces = sql`unnest(string_to_array(${castTypeLine}, ' // '))`;

// A changeling is every creature type (keyword, kw:changeling).
const changeling = sql`${cardPrinting.foldedKeywords} LIKE '%|changeling|%'`;
const creature = typeLineHas(CREATURE);
const partyType = typeLineHas(PARTY);
const outlawType = typeLineHas(OUTLAWS);

export const typeRuleWords: WordGroup = {
  isWords: {
    // A card is a spell when a face it is cast by has a spell type and no land (Scryfall:
    // Valakut Awakening // Valakut Stoneforge, an instant with a land back, and Ishgard,
    // the Holy See, a land with an Adventure, are spells; Westvale Abbey, a land that
    // transforms, and Dryad Arbor, a land creature, aren't). Attractions, Contraptions
    // and tokens aren't cast, though some tokens' type lines don't say "Token"
    // (Manifest's says "Creature").
    spell: () =>
      sql`(${cardPrinting.layout} NOT IN ${TOKEN_LAYOUTS} AND EXISTS (
        SELECT 1 FROM ${castFaces} AS face
        WHERE face ~* ${SPELL_TYPES} AND face !~* ${NEVER_CAST}))`,
    // A permanent type on any face (Valakut Awakening is one by its land back).
    permanent: () => typeLineHas(PERMANENT_TYPES),
    historic: () => typeLineHas(HISTORIC),
    // A party is creatures (Kindred Rogue sorceries aren't in one); an outlaw needn't be.
    party: () => sql`(${creature} AND (${partyType} OR ${changeling}))`,
    outlaw: () => sql`(${outlawType} OR ${changeling})`,
  },
};
