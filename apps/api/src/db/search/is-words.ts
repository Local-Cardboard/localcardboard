import { sql, type SQL } from "drizzle-orm";
import { foldLettersAndDigits, nameAsMatched } from "@/db/fold";
import { rows, type Db } from "@/db/query";
import {
  cardPrinting,
  exactNamesOf,
  indexedRulesText,
  isModal,
  type PresentField,
} from "@/db/schema";
import { cardKey, isOfCards, isShown } from "@/db/shown-printings";
import { landLists, type LandList } from "@/lib/land-list-file";
import { promoKinds } from "@/lib/search/words";
import { cardsWhoseEveryGame, funnyCard, relatedCard, reprint, setCount } from "./card-printings";
import { defaultPrinting } from "./representative";
import { setTypeIs } from "./set-lookup";
import {
  BANNED,
  CREATURE,
  fractureFoil,
  frontStat,
  frontTypeLine,
  fullArt,
  galaxyFoil,
  glossy,
  hasKeyword,
  hasPromoType,
  hasType,
  inList,
  LAND,
  LEGAL,
  legalityIn,
  oversized,
  RESTRICTED,
  surgeFoil,
  textless,
  tokenLayout,
  typeLineHas,
  universesBeyond,
  wholeWords,
} from "./sql-helpers";
import type { WordGroup } from "./word-group";

// The is:, has: and not: words that test a printing alone, each as Scryfall matches it
// (research note §2).
type IsWords = NonNullable<WordGroup["isWords"]>;

const creature = typeLineHas(CREATURE);
const land = typeLineHas(LAND);

const flags: IsWords = {
  gamechanger: () => sql`${cardPrinting.gameChanger}`,
  reserved: () => sql`${cardPrinting.reserved}`,
  booster: () => sql`${cardPrinting.booster}`,
  promo: () => sql`${cardPrinting.promo}`,
  spotlight: () => sql`${cardPrinting.storySpotlight}`,
  digital: () => sql`false`,
  contentwarning: () => sql`false`,
  alchemy: () => setTypeIs("alchemy"),
  masterpiece: () => setTypeIs("masterpiece"),
  memorabilia: () => setTypeIs("memorabilia"),
  funny: () => funnyCard,
  // Every printing is one or the other, as on Scryfall.
  default: () => defaultPrinting,
  atypical: () => sql`not (${defaultPrinting})`,
};

const pictures: IsWords = {
  full: () => fullArt,
  hires: () => sql`${cardPrinting.highresImage}`,
  textless: () => textless,
  oversized: () => oversized,
  variation: () => sql`${cardPrinting.variation}`,
  universesbeyond: () => universesBeyond,
  notuniversesbeyond: () => sql`not ${universesBeyond}`,
  glossy: () => glossy,
  surgefoil: () => surgeFoil,
  galaxyfoil: () => galaxyFoil,
  fracturefoil: () => fractureFoil,
};

export const PROMO_TYPES: Record<string, string> = Object.fromEntries(
  Object.keys(promoKinds).map((word) => [word, word.replaceAll("_", "")]),
);

const promoKindWords: IsWords = Object.fromEntries(
  Object.entries(PROMO_TYPES).map(([word, promoType]) => [word, () => hasPromoType(promoType)]),
);

const reprints: IsWords = {
  reprint: () => reprint,
  // Scryfall reads the printing's own flag, not the card's release dates, so two printings
  // new in one set the same day are both first prints.
  firstprint: () => sql`NOT ${reprint}`,
  // Printed in one set alone, however many times in it, digital sets counted (#166).
  unique: () => cardsWhoseEveryGame(sql`${setCount} = 1`),
  // Every printing on Scryfall, and ours are all paper printings.
  paperart: () => sql`true`,
};

const fullRulesText = sql`array_to_string(${cardPrinting.faceFullOracleText}, E'\\n')`;

const KEYWORD_LINE = String.raw`^([^,;{(—0-9]*[^,;{(—0-9 ])(?:$| (?:\{[^}]*\})+(?:$| \(| —|,(?! ?\{))|—|,| \()`;
// Keywords Scryfall doesn't count, though the line has the shape: Plot.
const NOT_COUNTED = inList(["plot"]);
const lineKeyword = foldLettersAndDigits(sql`substring(line.text from ${KEYWORD_LINE})`);
const everyLineAKeyword = sql`NOT EXISTS (
  SELECT FROM unnest(${cardPrinting.faceFullOracleText}) AS face (text),
    regexp_split_to_table(face.text, E'\\n') AS line (text)
  WHERE line.text <> '' AND NOT COALESCE(${lineKeyword} NOT IN (${NOT_COUNTED})
    AND ${cardPrinting.foldedKeywords} LIKE '%|' || ${lineKeyword} || '|%', false))`;

const frontHasRules = sql`btrim(COALESCE(${cardPrinting.faceFullOracleText}[1], '')) <> ''`;

const frontPower = frontStat(cardPrinting.facePower);
const frontToughness = frontStat(cardPrinting.faceToughness);
const manaValue = sql`${cardPrinting.faceManaValue}[1]`;
// A cost Scryfall sends as null is no cost.
const frontCost = sql`COALESCE(${cardPrinting.faceManaCost}->>0, '')`;

// A hybrid symbol pairs two colours, or a colour with {2} or {C} ({G/U/P} is one too);
// a Phyrexian symbol ends in /P ({W/P}, {G/U/P}), which the paw print {P} doesn't.
const HYBRID_SYMBOL = String.raw`\{[WUBRGC2]/[WUBRG]`;
const PHYREXIAN_SYMBOL = String.raw`/P\}`;

const frontRules = sql`btrim(COALESCE(${cardPrinting.faceOracleText}[1], ''), E' \\n')`;

const cardShapes: IsWords = {
  frenchvanilla: () =>
    sql`(${creature} AND NOT (${land})
        AND ${cardPrinting.foldedKeywords} <> '||' AND ${frontHasRules}
        AND ${everyLineAKeyword})`,
  modal: () => isModal(cardPrinting),
  // Reminder text included, as fo:enters reads it.
  etb: () => sql`${fullRulesText} ILIKE '%enters%'`,
  companion: () => hasKeyword(["companion"]),
  // A 2/2 for two, creature or not, by the front face's stats. A face without stats has
  // none, so IS TRUE keeps it out of -is:bear's NULL.
  bear: () => sql`((${frontPower} = 2 AND ${frontToughness} = 2 AND ${manaValue} = 2) IS TRUE)`,
  // A creature whose front face has reminder text at most, whatever its back says. No land
  // is, though Dryad Arbor's text is reminder text alone.
  vanilla: () => sql`(${creature} AND NOT (${land}) AND ${frontRules} = '')`,
  // The front face's cost alone, as on Scryfall.
  hybrid: () => sql`${frontCost} ~* ${HYBRID_SYMBOL}`,
  phyrexian: () =>
    sql`(${frontCost} ~* ${PHYREXIAN_SYMBOL} OR EXISTS (SELECT 1
        FROM unnest(${cardPrinting.faceFullOracleText}) AS rules WHERE rules ~* ${PHYREXIAN_SYMBOL}))`,
};

// The printings of the cards a list names, every one of them: a card is found by its full
// name, then through all its printings, so is:shockland finds the reversible Steam Vents.
function onList(names: readonly string[]): SQL {
  const nameList = inList([...names]);
  const exact = sql`ARRAY(SELECT ${nameAsMatched(sql`listed.name`)}
    FROM unnest(ARRAY[${nameList}]::text[]) AS listed(name))`;
  return isOfCards(sql`ARRAY(
    SELECT DISTINCT ${cardKey} FROM ${cardPrinting}
    WHERE ${exactNamesOf(cardPrinting)} && ${exact}
      AND ${cardPrinting.name} IN (${nameList}) AND ${isShown})`);
}

const landListWords: IsWords = Object.fromEntries(
  landLists().map(({ nickname, names }) => [nickname, () => onList(names)]),
);

export async function landNamesMatchingNoCard(
  db: Db,
  lists: readonly LandList[] = landLists(),
): Promise<{ nickname: string; name: string }[]> {
  const listed = lists.flatMap(({ nickname, names }) => names.map((name) => ({ nickname, name })));
  if (listed.length === 0) return [];
  const nameList = inList(listed.map(({ name }) => name));
  const found = await rows<{ name: string }>(
    db,
    sql`SELECT DISTINCT ${cardPrinting.name} AS name FROM ${cardPrinting}
      WHERE ${isShown} AND ${cardPrinting.name} IN (${nameList})`,
  );
  const foundNames = new Set(found.map(({ name }) => name));
  return listed.filter(({ name }) => !foundNames.has(name));
}

// A printing has a field when the card or any face has it, as the printing's list of
// fields records it (#84). Not has:resource: Scryfall's search knows twice the resource
// IDs its card data publishes, so words.ts ignores it.
function hasField(field: PresentField): SQL {
  return sql`${cardPrinting.presentFields} @> ARRAY[${field}]::text[]`;
}

// The standard card back. A two-faced printing has none of its own, so not:back finds it
// (false, not null, so negating it is true).
const STANDARD_BACK = "0aeebaf5-8c7d-4636-9e82-8c27447861f7";
const nonStandardBack = sql`COALESCE(${cardPrinting.cardBackId} <> ${STANDARD_BACK}::uuid, false)`;

const fields: IsWords = {
  indicator: () => hasField("color_indicator"),
  watermark: () => hasField("watermark"),
  multiverseid: () => hasField("multiverse_ids"),
  arenaid: () => hasField("arena_id"),
  mtgoid: () => hasField("mtgo_id"),
  tcgplayer: () => hasField("tcgplayer_id"),
  cardmarket: () => hasField("cardmarket_id"),
  illustration: () => hasField("illustration_id"),
  artist: () => hasField("artist"),
  flavor: () => hasField("flavor_text"),
  flavorname: () => hasField("flavor_name"),
  // Scryfall looks through every language for these two; our card file holds a printing
  // in another language only when it has no English one.
  localizedname: () => hasField("printed_name"),
  printedtext: () => hasField("printed_text"),
  related: () => relatedCard,
  back: () => nonStandardBack,
  lights: () => hasField("attraction_lights"),
  stamp: () => hasField("security_stamp"),
};

const SAYS_COMMANDER = "(^|\\n)~ can be your commander";
const CREATURE_OFF_BATTLEFIELD =
  "(^|\\n)As long as ~ isn't on the battlefield, it's an? [^.\\n]*\\mcreature\\M";
// The keyword abilities that pair a commander with another, folded as kw: reads them:
// Partner (and its variants, such as Friends forever), Partner with, Choose a Background
// and Doctor's companion.
const PAIRING_KEYWORDS = ["partner", "partnerwith", "chooseabackground", "doctorscompanion"];

// Redundant sound prefilter on type_line so split_part(..., 1) still uses
// card_printing_type_line_idx (gin_trgm_ops).
const frontWords = (words: string[]): SQL => {
  const likes = words.map((word) => sql`${cardPrinting.typeLine} ILIKE ${`%${word}%`}`);
  const prefilter = likes.length === 1 ? likes[0]! : sql`(${sql.join(likes, sql` OR `)})`;
  return sql`(${prefilter} AND ${frontTypeLine} ~* ${wholeWords(words)})`;
};
// Redundant sound prefilter on indexedRulesText so face_tilde_oracle_text checks still use
// card_printing_rules_text_idx (gin_trgm_ops).
const rulesTextMatches = (pattern: string, mustContain: string): SQL =>
  sql`(${indexedRulesText(cardPrinting)} ILIKE ${`%${mustContain}%`}
    AND array_to_string(${cardPrinting.faceTildeOracleText}, E'\\n') ~* ${pattern})`;
const legalIn = (format: string): SQL => legalityIn(format, LEGAL);
const notBannedIn = (format: string): SQL => sql`NOT ${legalityIn(format, BANNED)}`;
// The card data gives a card banned as commander in Duel Commander or Competitive Brawl
// as restricted there.
const notBannedAsCommanderIn = (format: string): SQL => sql`NOT ${legalityIn(format, RESTRICTED)}`;

const notMeldResult = sql`${cardPrinting.meldRole} IS DISTINCT FROM 'meld_result'`;
const legendary = frontWords(["Legendary"]);
const legendaryLeader = sql`(${legendary} AND (${frontWords(["Creature"])}
  OR (${frontWords(["Vehicle", "Spacecraft"])} AND ${cardPrinting.facePower}[1] IS NOT NULL)
  OR ${rulesTextMatches(CREATURE_OFF_BATTLEFIELD, "isn't on the battlefield")}))`;
const leader = sql`(${notMeldResult} AND (${legendaryLeader} OR ${rulesTextMatches(SAYS_COMMANDER, "can be your commander")}))`;
const background = sql`(${legendary} AND ${frontWords(["Background"])})`;
const planeswalker = sql`(${notMeldResult} AND ${frontWords(["Planeswalker"])})`;

const commanderRoles: IsWords = {
  commander: () => sql`((${leader} OR ${background}) AND ${notBannedIn("commander")})`,
  // Scryfall applies Competitive Brawl's commander bans to Brawl too.
  brawler: () =>
    sql`((${leader} OR ${planeswalker}) AND ${legalIn("brawl")}
        AND ${notBannedAsCommanderIn("competitivebrawl")})`,
  duelcommander: () =>
    sql`(${leader} AND ${legalIn("duel")} AND ${notBannedAsCommanderIn("duel")})`,
  oathbreaker: () => sql`(${planeswalker} AND ${legalIn("oathbreaker")})`,
  partner: () =>
    sql`(${legendary} AND (${hasKeyword(PAIRING_KEYWORDS)} OR ${frontWords(["Background"])}
        OR ${frontWords(["Time Lord Doctor"])}))`,
};

// Old cards typed "Summon" count as creature spells and permanents, as on Scryfall, though
// its t:creature doesn't find them.
const SPELL_TYPES = [
  "Creature",
  "Instant",
  "Sorcery",
  "Enchantment",
  "Artifact",
  "Planeswalker",
  "Battle",
  "Summon",
];
// A land is played, not cast; Attractions and Contraptions come from decks of their own,
// and tokens are made.
const NEVER_CAST = ["Land", "Token", "Attraction", "Contraption"];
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

// The type lines of the faces a card can be cast by: a transforming card's front alone,
// and every face of any other card.
const castTypeLine = sql`CASE WHEN ${cardPrinting.layout} = 'transform'
  THEN ${frontTypeLine} ELSE ${cardPrinting.typeLine} END`;

const spellFace = `$[*] ? (@ like_regex ${JSON.stringify(wholeWords(SPELL_TYPES))} flag "i"
  && !(@ like_regex ${JSON.stringify(wholeWords(NEVER_CAST))} flag "i"))`;
const spellWords = inList(SPELL_TYPES.map((word) => `% ${word} %`));
const excludedSpellWords = inList(NEVER_CAST.map((word) => `%${word.toLowerCase()}%`));
const asciiExceptDash = sql`octet_length(replace(${cardPrinting.typeLine}, '—', '-')) = char_length(${cardPrinting.typeLine})`;
const simpleSpell = sql`(' ' || ${castTypeLine} || ' ') LIKE ANY (ARRAY[${spellWords}])
    AND lower(${cardPrinting.typeLine} COLLATE "C") NOT LIKE ALL (ARRAY[${excludedSpellWords}])
    AND ${asciiExceptDash}`;
const spell = sql`(NOT (${tokenLayout}) AND CASE
  WHEN ${simpleSpell} THEN true
  ELSE jsonb_path_exists(to_jsonb(string_to_array(${castTypeLine}, ' // ')), ${spellFace}::jsonpath)
END)`;

// A changeling is every creature type.
const changeling = hasKeyword(["changeling"]);
// Whole in the type line or given by the rules text, as t: reads them (#102).
const partyType = hasType(PARTY);
const outlawType = hasType(OUTLAWS);

const typeRules: IsWords = {
  // A face it is cast by has a spell type and no land. Tokens aren't cast, though some
  // tokens' type lines don't say "Token".
  spell: () => spell,
  permanent: () => typeLineHas(PERMANENT_TYPES),
  historic: () => typeLineHas(HISTORIC),
  // A party is creatures; an outlaw needn't be.
  party: () => sql`(${creature} AND (${partyType} OR ${changeling}))`,
  outlaw: () => sql`(${outlawType} OR ${changeling})`,
};

export const isWords: WordGroup = {
  isWords: {
    ...flags,
    ...pictures,
    ...promoKindWords,
    ...reprints,
    ...cardShapes,
    ...landListWords,
    ...fields,
    ...commanderRoles,
    ...typeRules,
  },
};
