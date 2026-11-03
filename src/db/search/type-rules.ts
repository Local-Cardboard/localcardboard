import { sql } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { hasKeyword } from "./keywords";
import { tokenLayout } from "./layout-lookup";
import { CREATURE, frontTypeLine, hasType, typeLineHas, wholeWords } from "./type-line";
import type { WordGroup } from "./word-group";

// The is: words that follow the type line, on the rules Scryfall publishes, as it was
// measured to apply them (research note §2, "Spells, permanents, historic, party and
// outlaw"; #87). Each reads the type line across faces, as t: does (Land // Legendary
// Creature — Demon), and matches whole words in it, whatever their capitals.

// Seven old cards are typed "Summon" (Old Fogey, "Summon — Dinosaur"), as creatures once
// were. Scryfall counts them as creature spells and permanents, though its t:creature
// doesn't find them (Ronny, Oct 31, 2026: copy Scryfall).
const SPELL_TYPES = wholeWords([
  "Artifact",
  "Battle",
  "Creature",
  "Enchantment",
  "Instant",
  "Planeswalker",
  "Sorcery",
  "Summon",
]);
// A land is played, not cast; Attractions and Contraptions come from decks of their own,
// and tokens are made.
const NEVER_CAST = wholeWords(["Attraction", "Contraption", "Land", "Token"]);
const PERMANENT_TYPES = wholeWords([
  "Artifact",
  "Battle",
  "Creature",
  "Enchantment",
  "Land",
  "Planeswalker",
  "Summon",
]);
const HISTORIC = wholeWords(["Artifact", "Legendary", "Saga"]);
const PARTY = ["Cleric", "Rogue", "Warrior", "Wizard"];
const OUTLAWS = ["Assassin", "Mercenary", "Pirate", "Rogue", "Warlock"];

// The type lines of the faces a card can be cast by: a transforming card's front alone
// (its back is never cast), and every face of any other card.
const castTypeLine = sql`CASE WHEN ${cardPrinting.layout} = 'transform'
  THEN ${frontTypeLine} ELSE ${cardPrinting.typeLine} END`;
const castFaces = sql`unnest(string_to_array(${castTypeLine}, ' // '))`;

// A changeling is every creature type (keyword, kw:changeling).
const changeling = hasKeyword(["changeling"]);
const creature = typeLineHas(CREATURE);
// One of the types, as t: reads them: whole in the type line or given by the rules text
// (Tajuru Paragon, "~ is also a Cleric, Rogue, Warrior, and Wizard.", is in a party and
// an outlaw; #102). No card on Scryfall or in our database has one of these types inside
// a hyphenated or apostrophe word, so nothing tells t:'s rule from whole words here
// (Oct 31, 2026; research note §2, "Types a card's rules text gives it").
const partyType = hasType(PARTY);
const outlawType = hasType(OUTLAWS);

export const typeRuleWords: WordGroup = {
  isWords: {
    // A card is a spell when a face it is cast by has a spell type and no land (Scryfall:
    // Valakut Awakening // Valakut Stoneforge, an instant with a land back, and Ishgard,
    // the Holy See, a land with an Adventure, are spells; Westvale Abbey, a land that
    // transforms, and Dryad Arbor, a land creature, aren't). Attractions, Contraptions
    // and tokens aren't cast, though some tokens' type lines don't say "Token"
    // (Manifest's says "Creature").
    spell: () =>
      sql`(NOT (${tokenLayout}) AND EXISTS (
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
