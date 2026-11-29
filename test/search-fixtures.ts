import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import type { Condition, Finish } from "@/db/schema";
import { rebuildFromPrintings, replaceTypes } from "@/db/scryfall";
import { type ShopStockLine, writeShopStock } from "@/db/stock";
import { createHttpClient } from "@/lib/http-client";
import { importPrices } from "@/lib/mtgjson/import";
import { processPrintingLine } from "@/lib/scryfall/printings";
import type { TypeCatalogs } from "@/lib/scryfall/api";
import { importScryfall } from "@/lib/scryfall/import";
import { setShape, TAG_KINDS, type TagKind } from "@/lib/scryfall/shapes";
import { importTagFile } from "@/lib/scryfall/tag-import";
import { TAG_FILES } from "@/lib/scryfall/tags";
import type { TestDatabase } from "./db";
import { testShop } from "./fixtures";
import {
  cardIdentifierLines,
  fakeMtgjson,
  identifierRow,
  priceLines,
  priceRow,
  tokenIdentifierLines,
} from "./mtgjson-fixtures";
import { fakeScryfall, fixtureTypeCatalogs, syntheticId } from "./scryfall-fixtures";
import { fakeScryfallTags } from "./tag-fixtures";

// 24 real printings from Scryfall's Default Cards file (Oct 28, 2026), as our import
// stores them (without prices and purchase links). First, 16 picked for name search:
// accents and hyphens (Lim-Dûl), a word inside longer names (bolt), a face named like
// another card (Emeritus of Conflict // Lightning Bolt), a split card (Fire // Ice),
// Scryfall's name order (Agents of HYDRA, Agent Venom, A Good Day to Die), two
// printings of one card (Lightning Bolt), a printing with a content warning (Invoke
// Prejudice), and Æ (Aether Vial, and Ethereal Haze, which has "ther" without the
// "ae"). Then 8 for colours, mana and stats (#55–#57): cards whose two faces differ
// (Ulvenwald Captive, green with a colourless back; Westvale Abbey, colourless with
// a black back), a battle (Invasion of Zendikar), colour groups (Abrupt Decay,
// Sprouting Thrinax, Glint-Eye Nephilim) and mana makers (Azorius Signet, Adarkar
// Wastes).
export const searchLines: string[] = jsonLines("test/fixtures/search/printings.jsonl");

// 4 more real printings for the stats words (#56), kept apart so the colour and name
// tests' lists stay as they are: values that aren't numbers (Tarmogoyf's * and 1+*,
// the X loyalty of Nissa, Steward of Elements), a loyalty on a back face (Nissa,
// Vastwood Seer), and halves (Little Girl, with a mana value of 0.5).
export const statsLines: string[] = jsonLines("test/fixtures/search/stats.jsonl");

// 8 more real printings for the mana cost and devotion words (#57), taken from the
// Default Cards file as our import stored it (Oct 29, 2026): split symbols (Kitchen
// Finks' {G/W}, Crackleburr's {U/R}, Reaper King's {2/W} to {2/G}, Birthing Pod's
// {G/P}), a cost of {0} (Ornithopter), two red symbols (Shivan Dragon), three blue or
// black ones (Mindleech Mass), and a creature with an instant on its other face
// (Bonecrusher Giant // Stomp).
export const manaLines: string[] = jsonLines("test/fixtures/search/mana.jsonl");

// 10 more real printings for the type line and text words (#39, built in parts from
// #63), taken from the Default Cards file as our import stored it (Oct 30, 2026):
// reminder text and a keyword (Arcbound Ravager's Modular), flavour text on a back
// face only (Voldaren Bloodcaster // Bloodbat Summoner), names whose rules text uses
// the part before a comma, "of" or "the" (Alirios, Enraptured; Krydle of Baldur's
// Gate; Phage the Untouchable), a short name without them (Edgar Markov's "Edgar"),
// and names holding "." or "!" that ~ doesn't match (Black Waltz No. 3, Kaboom!). And
// a minus sign inside a line, in a quoted loyalty ability (Ichormoon Gauntlet, one 56),
// taken from the local full-card database (Nov 24, 2026). And a backslash in flavour
// text (Magical Hacker, unh 37), taken from it on Nov 27, 2026 (LOC-37).
export const textLines: string[] = jsonLines("test/fixtures/search/text.jsonl");

// 12 more real printings for the set, rarity, format and date words (#40, built in
// five parts from #70), taken from the Default Cards file as our import stored it
// (Oct 30, 2026), with their sets in setListLines:
// - collector numbers with marks: Cloud Sprite at 75 and 75★ (10e), Pestilence Demon
//   at 124 (roe) and 124★ (proe), Bloom Tender at 166 (ecl) and 166p (pecl), Plains at
//   233a (zen), and Emeritus of Conflict // Lightning Bolt at 113p (psos);
// - a block: Plains (zen), Jace, the Mind Sculptor (wwk) and Pestilence Demon (roe and
//   proe), all in the Zendikar block (zen); 10e is in the Core Set block (lea);
// - a set with a parent, siblings and children: ecl, whose children ecc, pecl, tecl and
//   aecl are siblings, and ecc's own child tecc; printings in ecl, ecc (Sol Ring),
//   pecl, tecl (Elk token) and tecc (Elemental token);
// - each set type's own printing: core (10e), expansion (zen, wwk, roe, ecl), promo
//   (proe, pecl, psos), commander (ecc) and token (tecl, tecc);
// - rarities: common (Cloud Sprite, Plains, the tokens), uncommon (Sol Ring), rare
//   (Pestilence Demon) and mythic (Jace, Bloom Tender, Emeritus);
// - no EDHREC rank: Plains, a basic land, and the tokens;
// - banned and restricted: Sol Ring is banned in Legacy and restricted in Vintage;
// - release dates: printings from 2007 (10e) to 2026 (ecl, psos), and Pestilence
//   Demon's proe printing, released Jul 30, 2010, while its set was released Apr 23.
export const setsLines: string[] = jsonLines("test/fixtures/search/sets.jsonl");

// Sets from Scryfall's set list as our import stored it (Oct 30, 2026): the 11 of
// setsLines' printings, sos (psos' parent), and four with no printing here: pzen, the
// Zendikar block's promos, aecl, ecl's art series, and (Nov 3) purl and ulst, whose
// names hold a slash and brackets for squashed set names (#167). Release dates differ
// from set to set; ecl and its children share one. Aether Revolt covers LOC-86.
export const setListLines: string[] = jsonLines("test/fixtures/search/set-list.jsonl");

// 24 more real printings for the words on who drew a printing and how it looks (#41,
// built in parts from #78), taken from the Default Cards file as our import stored it
// (Oct 30, 2026). For artists (#78): different artists on two faces (Ojer Kaslem, Deepest Growth //
// Temple of Cultivation, lci 318: Clint Lockwood & Eddie Mendoza), one artist on both
// (Delver of Secrets, isd 51: Nils Hamm), two artists on one face (Anger, sld 2375:
// Yuko Shimizu & Scott Okumura) and on a split card (Illusion // Reality, apc 129: John
// Avon & David Martin), one artist named with an "&" (Mountain, woe 265: Hari &
// Deepti), an accent (Abattoir Ghoul, isd 85: Volkan Baǵa), a hyphen and an age
// (Craterhoof Behemoth, sld 375: Lars Grant-West, age 52), John Avon alone (Island, unh
// 137), and no artist at all (Dungeon of the Mad Mage, oafr 20). For watermarks,
// borders and stamps (#79): a watermark on the card (Absolver Thrull, gpt 1: orzhov;
// Angelic Harold, unf 255: set, with an acorn stamp; Sword of Dungeons & Dragons, h17
// 3: d&d, silver-bordered) or on its faces alone (Crime // Punishment, dis 150:
// orzhov and golgari; Nightmare Moon // Princess Luna, ptg 1: cutiemark on the front,
// silver-bordered, with a heart stamp), a white border (Abbey Gargoyles, 5ed 1), a
// gold one (Lhurgoyf, wc97 sg309), a yellow one (Aatchik, Emerald Radian, dft 473),
// a triangle stamp (Abaddon the Despoiler, 40k 171) and a circle one (Basri Ket, m21
// 286). For frames (#80), one printing in each frame edition missing above (Birds of
// Paradise, lea 186: 1993; Tarmogoyf, fut 153: future), and frame effects not yet
// above: colorshifted (Damnation, plc 85), tombstone (Call of the Herd, ody 231), and
// extendedart with enchantment (Dryad of the Ilysian Grove, thb 326, oval stamp).
export const lookLines: string[] = jsonLines("test/fixtures/search/look.jsonl");

// 17 more real printings for the is: words (#43, built in parts from #81), taken from
// the Default Cards file as our import stored it (Oct 30, 2026): one of each extra
// layout (Soldier token, tfrc 3; Emrakul, the Exigent Doom art card, afra 1; Tazeem,
// a plane, opca 78; Ajani Resolute Emblem, tfra 16); a meld pair (Bruna, the Fading
// Light, emn 15, a meld part; Brisela, Voice of Nightmares, emn 15b, the result) and
// a reprint of the result (sld 1336b), whose related cards list emn 15b's ID; a
// Game Changer on the Reserved List (Gaea's Cradle, usg 321); a Story Spotlight
// (Settle the Score, dom 103); and promo types (The Convincing General, unk MZ05a:
// playtest, though not a promo; Éomer, Marshal of Rohan, pltr 120s, a promo:
// prerelease, datestamped and universesbeyond). Only Bruna, Brisela, Gaea's Cradle,
// Settle the Score, Reality Ripple, Delver of Secrets and The Superlatorium come in
// boosters. For the picture flags (#83):
// a full-art, textless promo (Disenchant, p07 6: playerrewards); a variation without
// a high-resolution image (Reality Ripple, mir 87†); and Tazeem is oversized. For the
// fields a printing has (#84): a colour indicator on a face (Delver of Secrets, mid
// 47, which also has Arena, MTGO and resource IDs); a printed name and text on the
// card, with a Godzilla name (Crystalline Giant, iko 387, Japanese) and on its faces
// (Tangled Florahedron, pmei 2020-8, Japanese); and attraction lights and a card back
// of its own (The Superlatorium, unf 230a). The Convincing General's artist is "".
export const criteriaLines: string[] = jsonLines("test/fixtures/search/criteria.jsonl");

// 2 more real printings for has:related (#97), taken from the local full-card database
// as our import stored it (Oct 30, 2026): Dragon Fodder in Spanish (ps11 98), whose
// card data lists no related cards, and in English (ala 97), which lists its Goblin
// token. Scryfall's is:related finds both (Oct 30, 2026).
export const relatedLines: string[] = jsonLines("test/fixtures/search/related.jsonl");

// 16 more real printings for the layout words (#85), searched with criteriaLines and
// taken from the Default Cards file as our import stored it (Oct 30, 2026): one of each
// layout criteriaLines lacks (Fire // Ice, apc 128, and the aftermath Cut // Ribbons,
// akh 223: split; Akki Lavarunner, chk 153: flip; Student of Warfare, roe 47: leveler;
// Bonecrusher Giant, eld 115: adventure; Wizard Class, afr 81: class; Variable Chaser,
// fra 47: prepare; Half-Kitten, Half-, ust 9: augment; Gnome-Made Engine, ust 148:
// host; The Ring // The Ring Tempts You, tltr H13: double-faced token; Chaotic Aether,
// opca 1: a phenomenon, planar); tokens by their type line only (Monster // Virtuous,
// twoc 1, a flip Role; Spirit Sorcerer Token, tmdd 8, normal; Mechtitan, sld 1969, a
// reversible card); and Bloomvine Regent, tdm 136, an adventure (Omen), with its
// reversible printing (tdm 381), whose faces' layout is adventure.
export const layoutLines: string[] = jsonLines("test/fixtures/search/layouts.jsonl");

// A made-up reversible card whose sides are different cards, so its printing has no
// oracle ID (decision 47): Mechtitan's reversible printing (sld 1969, in layoutLines)
// with its back given another card's oracle ID. No real printing is one (Nov 4, 2026).
export const TWO_CARD_REVERSIBLE_ID = syntheticId(189);
const MECHTITAN = "Mechtitan // Mechtitan";
export function twoCardReversibleLine(): string {
  const mechtitan = layoutLines.find((line) => fixturePrinting(line).name === MECHTITAN)!;
  const [front, back] = (JSON.parse(mechtitan) as { card_faces: object[] }).card_faces;
  const otherCard = { ...back, oracle_id: "22222222-2222-4222-8222-222222222222" };
  return editedLine(mechtitan, 189, { card_faces: [front, otherCard] });
}

// 23 more real printings for the is: words that follow the type line (#87), taken from
// the local full-card database as our import stored it (Oct 30 and 31, 2026): two-faced cards
// with a land on one face (Valakut Awakening // Valakut Stoneforge, an instant in
// front; Westvale Abbey // Ormendahl, Profane Prince, a land in front with a legendary
// back; Dowsing Dagger // Lost Vale, an artifact in front; Ishgard, the Holy See //
// Faith & Grief, a land with an Adventure sorcery); a land creature (Dryad
// Arbor), a legendary land (Urborg, Tomb of Yawgmoth) and a basic one (Island); an
// Attraction (Balloon Stand) and a Conspiracy (Backup Plan); a Saga that isn't
// legendary (History of Benalia); an instant (Counterspell) and a creature in none of
// the groups (Grizzly Bears); a Cleric (Abbey Matron), a Pirate (Fathom Fleet Captain)
// and a Rogue (Robber of the Rich); a Kindred Rogue sorcery (Notorious Throng);
// changelings, a creature (Amoeboid Changeling) and a Kindred instant (Nameless
// Inversion); type lines naming no card type, an old Summon card (Old Fogey, "Summon —
// Dinosaur") and another (Atinlay Igpay unh 1, "Eaturecray — Igpay"); and
// tokens, one whose type line says so (Soldier, tdom 3), one whose doesn't (Manifest,
// tncc 3: "Creature"), and one typed Token without a token layout (Spirit Sorcerer
// Token, tmdd 8: "Token Enchantment Creature", normal).
export const typeRuleLines: string[] = jsonLines("test/fixtures/search/type-rules.jsonl");

// 2 more real printings for the representative printing's pick (#164), taken from the
// local full-card database as our import stored them (Nov 3, 2026): Angelic Purge inr
// 333 and inr 9, both English and is:default, released the same day, so only their
// collector numbers tell them apart.
export const representativeLines: string[] = jsonLines("test/fixtures/search/representative.jsonl");

// 9 more real printings for how t: matches a type Scryfall knows (#101), searched with
// searchLines and textLines and taken from the local full-card database as our import
// stored it (Oct 31, 2026): types that start longer words, a Mount (Alacrian Jaguar,
// dft 152) and a Mountain (m10 242), a Bat (Bartizan Bats, grn 62) beside the
// fixtures' Battle, an Inhuman (Medusa, Inhuman Queen, msc 68) beside their Humans, and
// a Lander token (teoe 4); the land types Urza's (Urza's Mine, 5ed 427) and
// Power-Plant (Urza's Power Plant, 5ed 428); and two extras whose type words carry
// marks, a plane typed "Bolas's Meditation Realm" (Pools of Becoming, ohop 30) and a
// playtest card typed "Human?" (The Good Time Sleuth, unk RZ05h).
export const typeWordLines: string[] = jsonLines("test/fixtures/search/type-words.jsonl");

// 7 more real printings, one pair for each type catalog whose loss no search test
// noticed (#432), taken from the local full-card database as our import stored it
// (Nov 14, 2026). Each pair is a type from that catalog alone and a longer type that
// holds it: the artifact types Stone (The Mind Stone, msh 21) and Powerstone (The
// Mightstone and Weakstone, bro 238); the land type Town (Adventurer's Inn, fin 271)
// in the creature type Townsfolk (Cheap Ass, unh 5); and the spell type Trap (Archive
// Trap, zen 41) in the artifact type Contraption (Dictation Quillograph, ust 175). The
// enchantment type Plan (Death to Our Enemies, msh 127) is held by typeWordLines'
// Power-Plant.
export const typeCatalogLines: string[] = jsonLines("test/fixtures/search/type-catalogs.jsonl");
// 4 real printings for the types a card's rules text gives it (#102), taken from the
// local full-card database as our import stored it (Oct 31, 2026): two whose text says
// "~ is also a Cleric, Rogue, Warrior, and Wizard." (Tajuru Paragon, znr 209, an Elf;
// Burakos, Party Leader, clb 622, an Orc), and two Scryfall's t: doesn't follow: Phila,
// Unsealed (unk MA30), "If the Mirrans won …, ~ is also a Rebel", and Mistform Ultimus
// (lgn 47), "~ is every creature type".
export const rulesTypeLines: string[] = jsonLines("test/fixtures/search/rules-types.jsonl");
// 14 real printings for the kinds-of-set words (#90), taken from the Default Cards file
// as our import stored it (Oct 30, 2026), with their 11 sets from Scryfall's set list.
// In funny sets: Blacker Lotus (ugl 70), not legal anywhere; A Good Day to Pie (unf 12),
// legal in Vintage; the Attractions Bumper Cars (unf 202a) and The Superlatorium (unf
// 230a, acorn stamp); a sticker sheet (Ancestral Hot Dog Minotaur, sunf 23); and two
// tokens, the silver-bordered Dragon (h17 4) and the gold-bordered Treasure (hho 21★,
// its related cards cut to itself). Elsewhere: Blacker Lotus's memorabilia printing
// (olep 47), another memorabilia one (Lhurgoyf, wc97 sg309), a masterpiece
// (Cataclysmic Gearhulk, mps 1), silver-bordered Applejack (sld 1537, box) and the
// silver-bordered Storm Crow token (tust 5), and two playtest cards, Boulder Jockey
// (mb2 560, masters, not legal anywhere) and Counterspell (sld SCTLR, legal).
export const setKindLines: string[] = jsonLines("test/fixtures/search/set-kinds.jsonl");
export const setKindSetLines: string[] = jsonLines("test/fixtures/search/set-kinds-sets.jsonl");

// One more real printing for the picture words (#93), searched with criteriaLines and
// taken from the local full-card database as our import stored it (Oct 30, 2026): a
// full-art printing that has its text (Forest, zen 246), where criteriaLines' one
// full-art printing (Disenchant, p07 6) is textless too.
export const pictureLines: string[] = jsonLines("test/fixtures/search/picture.jsonl");

// 4 more real printings for the frame and border is: words (#94), searched with
// lookLines and taken from the local full-card database as our import stored it (Oct
// 30, 2026): is:timeshifted's two kinds, a special-rarity 1997-frame printing (Coalition
// Victory, tsb 91) and Time Spiral Remastered's 1997-frame buy-a-box Lotus Bloom (tsr
// 411); and two that aren't, a 1997-frame printing of rare rarity on The List (Gemstone
// Mine, plst TSB-119) and a 2015-frame one in Time Spiral Remastered (Amrou Scout, tsr 1).
export const frameLines: string[] = jsonLines("test/fixtures/search/frames.jsonl");

// 23 more real printings for the stat and mana is: words (#88), taken from the local
// full-card database as our import stored it (Oct 30, 2026). Bears: a 2/2 for two
// (Grizzly Bears), a Vehicle 2/2 for two (High-Speed Hoverbike), a modal two-faced card
// whose front is one (Plargg, Dean of Chaos // Augusta, Dean of Order); and not: a 2/2
// for three (Gray Ogre), a Saga for two whose back is a 2/2 (Era of Enlightenment //
// Hand of Enlightenment), a 2/1 for two whose back is a 4/2 (Hinterland Logger //
// Timber Shredder) and a flip card 1/2 in front, 2/3 behind (Jushi Apprentice).
// Vanilla: rules text that is only reminder text (Icehide Golem), an Adventure creature
// with no text of its own (Beluna's Gatekeeper // Entry Denied), a two-faced token whose
// front is a vanilla creature (Gremlin // Energy Reserve); and not: a land creature with
// only reminder text (Dryad Arbor) and a creature with a keyword (Serra Angel). Hybrid:
// {G/W} (Kitchen Finks), {2/W} (Spectral Procession), a Phyrexian hybrid {G/U/P}
// (Tamiyo, Compleated Sage), a modal two-faced card's front (Bloodsoaked Insight //
// Sanguine Morass) and a split card's (Assure // Assemble); and not: hybrid only on a
// prepare card's second face (Hallway Heckler // Vicious Verse) or only in rules text
// (Agrus Kos, Eternal Soldier). Phyrexian: in the cost and the text (Birthing Pod), the
// cost alone (Dismember), the text alone (Aetherblade Agent // Gitaxian Mindstinger);
// and not: Bloomburrow's paw print {P} (Season of Gathering).
export const statManaRuleLines: string[] = jsonLines("test/fixtures/search/stat-mana-rules.jsonl");

// 23 real printings for the commander-role words (#130), taken from the local full-card
// database as our import stored it (Scryfall's Nov 2, 2026 file). Legendary creatures:
// legal in every Commander format (Atraxa, Grand Unifier), banned in Commander and
// Oathbreaker but not Brawl or Duel (Griselbrand), legal in none, from an Un-set
// (Acornelia, Fashionable Filcher und 31); a meld piece (Bruna, the Fading Light) and a
// meld result (Brisela, Voice of Nightmares). Planeswalkers: one that says it can be your
// commander, not legal in Brawl (Daretti, Scrap Savant), one that doesn't (Teferi, Hero
// of Dominaria), one that is a creature off the battlefield (Grist, the Hunger Tide), and
// a transforming card with a legendary creature in front (Jace, Vryn's Prodigy). A
// legendary Vehicle (Esika's Chariot) and a legendary Spacecraft with no power and
// toughness (The Eternity Elevator). Partners: a Partner with pair (Pir, Imaginative
// Rascal; Toothy, Imaginary Friend) and a nonlegendary Partner with card (Chakram
// Slinger); a Background (Agent of the Iron Throne) and a card that chooses one (Wilson,
// Refined Grizzly); a Time Lord Doctor (The First Doctor) and a Doctor's companion (Ace,
// Fearless Rebel). And two cards that can't lead a deck: Grizzly Bears and Black Lotus.
// Banned as commander, restricted in the card data (#168, from the Nov 2 card file
// imported Nov 3): in Duel Commander (Edgar Markov c17 36), in Competitive Brawl
// (Light-Paws, Emperor's Voice neo 25), and in both (Old Stickfingers mid 234).
export const commanderRoleLines: string[] = jsonLines("test/fixtures/search/commander-roles.jsonl");

// 21 real printings for the card-shape words (#131), taken from the local full-card
// database as our import stored it (Scryfall's Nov 2, 2026 file). French vanilla:
// keyword lines alone, one going on after a comma (Abbey Gargoyles), one with a cost
// after its keyword and a comma (Igneous Pouncer), one with an em dash (Bloodbraid
// Challenger); and creatures that aren't: a line starting with a keyword's longer
// phrase (Black Knight's protection from white), a number after the keyword (Arcbound
// Worker), a semicolon (Bayou Dragonfly), a line of reminder text alone (Boros
// Recruit), an activated keyword (Geyser Leaper, Yue, the Moon Spirit), Plot (Djinn of
// Fool's Fall), other rules text (Mulldrifter) and none (Grizzly Bears); and two
// double-faced tokens with a face with no rules text, the back (Soldier // Soldier, tgk1
// 2) and the front (Goblin // Soldier, tgk1 4). Modal: a
// Charm, a Spree card and a Season, and Blackmail, which chooses one of some cards.
// Enters: in rules text (Mulldrifter) and in reminder text alone (Accomplished
// Automaton, Arcbound Worker). Companion: Lurrus of the Dream-Den, and a Doctor's
// companion (Ace, Fearless Rebel).
export const cardShapeLines: string[] = jsonLines("test/fixtures/search/card-shapes.jsonl");

// 15 real printings for the printing nicknames (#132), taken from the local full-card
// database as our import stored it (Scryfall's Nov 2, 2026 file). Scryfall previews:
// two Scryfall previewed, its link a Scryfall card page (Kraul Stinger war 165,
// Archmage's Charm h1r 7), one Scryfall's Secret Lair page lists (Baleful Strix slz 209)
// and one another site previewed (Snarespinner dmu 179). Final Fantasy: a Final Fantasy
// card (Aerith Rescue Mission fin 5), a Secret Lair one (Lightning Bolt sld 1871), a
// token (Bird tfin 16), and a prerelease promo with no Final Fantasy promo type (Cloud,
// Midgar Mercenary pfin 10s). Foreign black borders: Fourth Edition's (Abomination 4bb
// 117) and Rinascimento's (Abu Ja'far rin 1), and a German Fourth Edition card that
// isn't one (El-Hajjâj 4ed 134†). Extras: the token, Rules Lawyer as a judge promo (j17
// 9, an extra) and in its Un-set (ust 20, not one), and a Dungeon in a memorabilia set
// (Dungeon of the Mad Mage oafr 20, not one). And Grizzly Bears (10e 268).
export const printingNicknameLines: string[] = jsonLines(
  "test/fixtures/search/printing-nicknames.jsonl",
);

// 6 real printings for the lists and flags (#89), taken from the local full-card
// database as our import stored it (Oct 30, 2026): a Game Changer (Ad Nauseam ala 63),
// a Reserved List card (Abeyance wth 1), both in boosters; a Story Spotlight in
// boosters (Awakening of Vitu-Ghazi war 152) and its promo, not in boosters (pwar
// 152s); a plain booster card (Grizzly Bears 10e 268); and a precon card, neither in
// boosters nor a promo (Command Tower c13 281).
export const flagLines: string[] = jsonLines("test/fixtures/search/flags.jsonl");

// 9 more real printings for the extras hidden by default (#98), searched with
// criteriaLines, layoutLines and setKindLines and taken from the local full-card
// database as our import stored it (Oct 30, 2026): a holiday card (Gifts Given, hho
// 7), a Heroes of the Realm card (Sol, Advocate Eternal, ph18 3), a scheme (All in Good
// Time, oarc 1★), a vanguard (Barrin, pvan 201), a helper card typed Card (Storm
// Counter, sld 2422), Rules Lawyer in an Un-set (ust 20) and as a judge promo (j17 9),
// a Dungeon in a memorabilia set (Dungeon of the Mad Mage, oafr 20), and a sticker
// sheet outside the Un-sets (Sticker sheet, sld 335, #158; Nov 2, 2026). With the
// 15 sets of these and of the other files' extras, from Scryfall's set list.
export const extrasLines: string[] = jsonLines("test/fixtures/search/extras.jsonl");
export const extrasSetLines: string[] = jsonLines("test/fixtures/search/extras-sets.jsonl");

// Card-name autocomplete's test cards (npm run eval:suggest -- --write-cards): a real
// printing, trimmed, of each card the golden list's answers name, with their sets.
export const suggestCardLines: string[] = jsonLines("test/fixtures/suggest-cards.jsonl");
export const suggestSetLines: string[] = jsonLines("test/fixtures/suggest-sets.jsonl");

function jsonLines(path: string): string[] {
  return readFileSync(path, "utf8").trim().split("\n");
}

// The fixture printing of `name`, in `set` when the card has several.
export function searchLine(name: string, set?: string): string {
  const found = searchLines.filter((line) => {
    const printing = JSON.parse(line) as { name: string; set: string };
    return printing.name === name && (set === undefined || printing.set === set);
  });
  if (found.length !== 1) throw new Error(`${found.length} fixture printings of ${name} ${set}`);
  return found[0]!;
}

// A made-up printing: `base` with a new Scryfall ID and collector number, and
// `changes` on top. A key set to undefined is left out. One moved to another set names
// that set's ID too (setIdOf), as a printing's own set is the one its ID names
// (decision 145).
export function editedLine(base: string, n: number, changes: Record<string, unknown>): string {
  const movedSet = typeof changes.set === "string" ? { set_id: setIdOf(changes.set) } : {};
  return JSON.stringify({
    ...(JSON.parse(base) as Record<string, unknown>),
    id: syntheticId(n),
    collector_number: `s${n}`,
    ...movedSet,
    ...changes,
  });
}

let fixtureSetIds: Map<string, string> | undefined;

// The ID of the fixture set with this code, or for a code no fixture set has, one made
// from the code, which a made-up set of that code takes as its own.
export function setIdOf(code: string): string {
  fixtureSetIds ??= new Map(
    readdirSync("test/fixtures", { recursive: true, encoding: "utf8" })
      .filter((path) => path.endsWith("-sets.jsonl") || path.endsWith("set-list.jsonl"))
      .flatMap((path) => jsonLines(`test/fixtures/${path}`))
      .map((line) => JSON.parse(line) as { code: string; id: string })
      .map((set) => [set.code, set.id]),
  );
  const hex = Buffer.from(code).toString("hex").padStart(12, "0").slice(-12);
  return fixtureSetIds.get(code) ?? `00000000-0000-4000-a000-${hex}`;
}

// Loads a snapshot of sets and printings by running the Scryfall import through the fake
// Scryfall, with Scryfall's type catalogs (#426): printings, sets, keywords, types and
// digital-only printings are what the import stores. No card symbols: no search reads
// them, and merging 84 of them before every search test cost about 6 ms a test on
// Postgres (Nov 14, 2026). The digital-only printings are lines of the same card file
// (#427). Every printing must be kept but those: a line the import would skip, as an odd
// record or as not in paper, fails the load, as does a digital line the import keeps.
export async function importSnapshot(
  database: TestDatabase,
  snapshot: { sets?: string[]; printings: string[]; digitalPrintings?: string[] },
): Promise<void> {
  const digital = snapshot.digitalPrintings ?? [];
  const fake = fakeScryfall({
    lines: [...snapshot.printings, ...digital],
    sets: (snapshot.sets ?? []).map((line) => JSON.parse(line) as Record<string, unknown>),
    symbols: [],
  });
  const client = createHttpClient({
    fetch: fake.fetch,
    sleep: async () => {},
  });
  const outcome = await importScryfall({ db: database.db, client });
  if (outcome.status !== "succeeded") {
    throw new Error(
      `fixture snapshot: ${outcome.status === "failed" ? outcome.error : "unchanged"}`,
    );
  }
  const { digitalSkipped = 0, oddRecords = [] } = outcome.counts;
  const skipped = [
    ...(digitalSkipped !== digital.length
      ? [`${digitalSkipped} not in paper, of ${digital.length} digital lines`]
      : []),
    ...(oddRecords.length > 0 ? [JSON.stringify(oddRecords)] : []),
  ];
  if (skipped.length > 0) {
    throw new Error(`fixture printings the Scryfall import skipped: ${skipped.join("; ")}`);
  }
}

// Loads printings the way the Scryfall import keeps them: each must pass its shape check,
// and only the stored object goes in. Then the save's own derived steps run on them
// (#427): kw: knows the keywords of the printings held and of `digital`, the
// digital-only printings, which the print counts read too; t: knows Scryfall's type
// catalogs. Each call's digital-only printings replace an earlier call's, as a card
// file's do.
export async function loadPrintings(
  database: TestDatabase,
  lines: string[],
  { digital = [] }: { digital?: string[] } = {},
): Promise<void> {
  const kept = lines.map((line, i) => {
    const result = processPrintingLine(line, i + 1);
    if (result.kind !== "printing")
      throw new Error(`fixture line ${i + 1}: ${JSON.stringify(result)}`);
    return result.printing.json;
  });
  const skipped = digital.map((line, i) => {
    const result = processPrintingLine(line, i + 1);
    if (result.kind !== "digital")
      throw new Error(`fixture digital line ${i + 1}: ${JSON.stringify(result)}`);
    return result;
  });
  if (kept.length > 0) {
    const rows = sql.join(
      kept.map((json) => sql`(${json}::text::jsonb)`),
      sql`, `,
    );
    await database.rows(sql`INSERT INTO card_printing (data) VALUES ${rows}`);
  }
  await rebuildFromPrintings(database.db, {
    digitalKeywords: new Set(skipped.flatMap((result) => result.keywords)),
    digitalPrintings: skipped.map((result) => result.printing),
    oddIds: [],
  });
  await replaceTypes(
    database.db,
    Object.fromEntries(
      Object.entries(fixtureTypeCatalogs).map(([catalog, { data }]) => [catalog, data]),
    ) as TypeCatalogs,
  );
}

// Loads sets the way the Scryfall import keeps them: each must pass its shape check.
export async function loadSets(database: TestDatabase, lines: string[]): Promise<void> {
  const kept = lines.map((line) => JSON.stringify(setShape.parse(JSON.parse(line))));
  const rows = sql.join(
    kept.map((json) => sql`(${json}::text::jsonb)`),
    sql`, `,
  );
  await database.rows(sql`INSERT INTO card_set (data) VALUES ${rows}`);
}

// A real digital-only printing, from Scryfall's card file (Nov 1, 2026), for a keyword
// only digital-only printings list: Klement, Novice Acolyte (hbg 1, on Arena alone),
// whose one keyword is Specialize. Kept as our import stores a printing (without prices
// and purchase links), though the import keeps only what kw: and the print counts read.
export const digitalKeywordLines: string[] = jsonLines(
  "test/fixtures/search/digital-only-keywords.jsonl",
);

// The Scryfall ID of the fixture printing of `name`, in `set` when it has several.
export function printingId(name: string, set?: string): string {
  return (JSON.parse(searchLine(name, set)) as { id: string }).id;
}

// The middle of the test search area: near the BOK Center, downtown Tulsa.
export const downtownTulsa = { lat: 36.154, lng: -95.9928 };

// The test search area, ten miles around downtown Tulsa: takes in the downtown and
// midtown test shops, not the Oklahoma City one.
export const tulsaArea = { place: downtownTulsa, miles: 10 };

// Test shops, by how far each is from downtown Tulsa in a straight line.
export const testShops = [
  // About 0.7 miles.
  testShop("test-downtown", {
    name: "Test Downtown Games",
    location: { lat: 36.1539, lng: -95.9808, source: "manual" },
  }),
  // About 5.6 miles.
  testShop("test-midtown", {
    name: "Test Midtown Cards",
    location: { lat: 36.0742, lng: -95.9839, source: "manual" },
  }),
  // About 98 miles.
  testShop("test-oklahoma-city", {
    name: "Test OKC Collectibles",
    city: "Oklahoma City",
    location: { lat: 35.4676, lng: -97.5164, source: "manual" },
  }),
  // Downtown, but not listed.
  testShop("test-unlisted", {
    name: "Test Unlisted Hobby",
    listed: false,
    location: { ...downtownTulsa, source: "manual" },
  }),
];

export interface TestStockLine {
  shop: string;
  scryfallId: string;
  finish?: Finish;
  condition?: Condition;
  lang?: string;
  // Null when the shop says only whether it has the printing.
  quantity?: number | null;
  // Only for a line with no count; with one, the count decides.
  inStock?: boolean;
  shopPrice?: string | null;
}

// Writes made-up stock lines through the stock module, from the source "test", one
// shop's whole stock at a time (decision 66: only tests and the dev seeder write made-up
// stock). Each shop is named by slug; by default a line is one Near Mint English
// nonfoil copy at $1.00. Each call replaces the named shops' earlier test stock: it
// arrives after the last call's, even in the same millisecond (decision 142).
let lastArrival = 0;
export async function loadStock(database: TestDatabase, lines: TestStockLine[]): Promise<void> {
  lastArrival = Math.max(Date.now(), lastArrival + 1);
  const arrivedAt = new Date(lastArrival);
  for (const shop of new Set(lines.map((line) => line.shop))) {
    const shopLines = lines.filter((line) => line.shop === shop);
    await writeShopStock(database.db, {
      shop,
      source: "test",
      arrivedAt,
      lines: shopLines.map((line): ShopStockLine => {
        const quantity = line.quantity === undefined ? 1 : line.quantity;
        return {
          scryfallId: line.scryfallId,
          finish: line.finish ?? "nonfoil",
          condition: line.condition ?? "near_mint",
          lang: line.lang ?? "en",
          shopPrice: line.shopPrice === undefined ? "1.00" : line.shopPrice,
          ...(quantity === null ? { inStock: line.inStock ?? true } : { quantity }),
        };
      }),
    });
  }
}

// Marks printings missing, as the Scryfall import does when Scryfall stops listing
// them (decision 33). The full card database has none (Oct 30, 2026), so only a
// fixture can show one.
export async function markMissing(database: TestDatabase, scryfallIds: string[]): Promise<void> {
  const ids = sql.join(
    scryfallIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  await database.rows(
    sql`UPDATE card_printing SET missing_since = '2026-10-30' WHERE scryfall_id IN (${ids})`,
  );
}

// 21 real printings for the kinds of promo (#91), taken from the local full-card
// database as our import stored it (Oct 30, 2026), so that each of the 22 promo types
// the is: words read is on at least one: a prerelease promo that is also a set promo
// and date-stamped (Font of Agonies prna 74s), a stamped promo-pack set promo (Sacred
// Foundry pgrn 254p), set promos from an intro pack (Oran-Rief Hydra pbfz 181) and a
// league (Reliquary Tower pm19 254), a gift box Swamp that is also an in-store promo
// (g17 3), an FNM promo that is also a tournament prize (Disenchant f03 13), one
// printing for each of the other kinds, and a card that is no kind of promo (Grizzly
// Bears 10e 268).
export const promoKindLines: string[] = jsonLines("test/fixtures/search/promo-kinds.jsonl");

// 6 real printings for Universes Beyond and the special foils (#92), taken from the
// local full-card database as our import stored it (Oct 30, 2026), so that each promo
// type the is: words read is on at least one: a Universes Beyond surge foil (Blood
// Crypt trk 489) and the same card's plain printing (trk 278), a Universes Beyond
// fracture foil (April O'Neil, Hacktivist tmt 292), a glossy promo (God-Eternal Bontu
// ps19 92), a galaxy foil (Aerialephant unf 288), and a card that is none of them
// (Grizzly Bears 10e 268).
export const specialFoilLines: string[] = jsonLines("test/fixtures/search/special-foils.jsonl");

// 24 real printings for is:default and is:atypical (#95), taken from the local
// full-card database as our import stored it (Oct 30, 2026), with the set of the
// masterpiece. Default on Scryfall: a black-bordered 2003-frame card (Grizzly Bears 10e
// 268), a white-bordered 1997-frame one (Swamp dkm 42), a silver-bordered one
// (Applejack sld 1537), a foil-only one with a traditional foil (Pearl Collector mbc
// 65) and a surge foil that is also nonfoil (Spot, Felis catus trc 29). Atypical on
// Scryfall, each for one reason only: a future frame (Dust to Dust mbc 71), a gold
// border (Thoughtcast wc04 mb54), borderless (Elspeth, Storm Slayer slp 55),
// colorshifted (Merfolk Thaumaturgist plst PLC-56), extended art (Nyota Uhura,
// Communications pf26 19), an inverted frame (Konstrari Charm fra 433), showcase
// (Captain Kathryn Janeway trk 520), full art (Spell Pierce slz 272), textless (Goblin
// tgk2 6), etched only and thick (Urza, Chief Artificer brc 40), a foil-only galaxy foil
// (Super-Duper Lost unf 345) and surge foil (Captain America, Living Legend msh 449),
// stamped (Flickering Hound pfra 7p), date-stamped (Phoenix Fleet Airship ptla 114s),
// a playtest card (Auspicious Aquarium pf26 17), serialized (Mox Jasper tdm 419),
// booster fun (Grievous Wound dsk 416), a masterpiece (Jhoira, Weatherlight Captain
// sds 21) and oversized (Running Is Useless dsc 356).
// 9 more for the special finishes (Oct 31, 2026). Atypical on Scryfall, foil only: an
// embossed promo (Flumph pafr 15a), a ripple foil (Snapping Voidcraw mh3 517), a
// plastic token (Spirit wmkm 2), a thick card (Yennett, Cryptic Sovereign sld 1019) and
// a rainbow foil (Shrine sld 1835); and an upside-down card (Topsy Turvy und 29).
// Default on Scryfall: a ripple foil that is also nonfoil (Arcane Denial m3c 176), a
// nonfoil plastic token (Treasure wmom 9) and a foil-only dazzle foil (Deadly Dispute
// sld IFIYW-6).
// 1 more for etched-only printings (#104; Nov 1, 2026): default on Scryfall, Mox Opal
// sld 1072, etched only and no special finish (Urza, Chief Artificer brc 40, above, is
// etched only and thick, and atypical).
export const defaultLines: string[] = jsonLines("test/fixtures/search/default.jsonl");
export const defaultSetLines: string[] = jsonLines("test/fixtures/search/default-sets.jsonl");

// 2 real printings for the copy words (#107), taken from the local full-card database
// as our import stored it (Nov 1, 2026): one in all three finishes (Swords to
// Plowshares, sta 10: nonfoil, foil and etched) and one etched only (Mox Opal, sld 1072).
// 1 more for the price words (#109; Nov 1, 2026): one foil only (Sylvan Tutor, j20 8).
// searchLines has printings in nonfoil alone (Wasteland, Lightning Bolt lea) and in
// nonfoil and foil (Shock, Lightning Bolt m11).
export const copyLines: string[] = jsonLines("test/fixtures/search/copies.jsonl");

// The Scryfall ID of the one printing of `name` among `lines`.
export function idIn(lines: string[], name: string): string {
  const found = lines
    .map((line) => JSON.parse(line) as { id: string; name: string })
    .filter((printing) => printing.name === name);
  if (found.length !== 1) throw new Error(`${found.length} fixture printings of ${name}`);
  return found[0]!.id;
}

export interface TestMarketPrice {
  scryfallId: string;
  finish: Finish;
  price: string;
}

// Loads TCGplayer market prices, one per printing and finish, by running the price import
// through the fake MTGJSON (#428): each printing gets a made-up MTGJSON ID and a row in
// the card ID list, and each price a row in the price file, so only what the import stores
// goes in (decision 65's `usd`). A price the import wouldn't store, in a finish the
// printing doesn't come in, say, fails the load. No prices, no import: a file with no
// TCGplayer prices fails it (decision 53).
export async function loadPrices(database: TestDatabase, prices: TestMarketPrice[]): Promise<void> {
  if (prices.length === 0) return;
  const printings = [...new Set(prices.map((p) => p.scryfallId))];
  const fake = fakeMtgjson({
    prices: [
      priceLines[0]!,
      ...prices.map((p) =>
        priceRow({
          uuid: mtgjsonId(p.scryfallId),
          finish: MTGJSON_FINISH[p.finish],
          price: p.price,
        }),
      ),
    ],
    cardIdentifiers: [
      cardIdentifierLines[0]!,
      ...printings.map((scryfallId) => identifierRow({ uuid: mtgjsonId(scryfallId), scryfallId })),
    ],
    tokenIdentifiers: [tokenIdentifierLines[0]!],
  });
  const outcome = await importPrices({
    db: database.db,
    client: createHttpClient({ fetch: fake.fetch, sleep: async () => {} }),
  });
  if (outcome.status !== "succeeded") {
    throw new Error(`fixture prices: ${outcome.status === "failed" ? outcome.error : "unchanged"}`);
  }
  const { oddRecords } = outcome.counts;
  const stored = await database.rows<{ scryfall_id: string; finish: Finish }>(
    sql`SELECT scryfall_id, finish FROM card_price`,
  );
  const storedPairs = new Set(stored.map((row) => `${row.scryfall_id} ${row.finish}`));
  const refused = prices
    .filter((p) => !storedPairs.has(`${p.scryfallId} ${p.finish}`))
    .map((p) => `${p.finish} ${p.scryfallId}`);
  const problems = [...refused, ...oddRecords.map((record) => JSON.stringify(record))];
  if (problems.length > 0) {
    throw new Error(
      `fixture prices the price import refused (a printing not loaded, or a finish it doesn't come in): ${problems.join("; ")}`,
    );
  }
}

// MTGJSON's finish words, by Scryfall's.
const MTGJSON_FINISH: Record<Finish, string> = {
  nonfoil: "normal",
  foil: "foil",
  etched: "etched",
};

// A made-up MTGJSON ID for a fixture printing, the same every time: a version 5 UUID, as
// MTGJSON's are, from the Scryfall ID.
function mtgjsonId(scryfallId: string): string {
  const hex = createHash("sha1").update(scryfallId).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

// A small tag tree for the tag words (#117–#122; decisions 57 and 63), tagging
// searchLines' printings. Made up, with Scryfall's own slugs, labels and aliases where a
// later ticket searches one. Each tag is its own entry, so a ticket can add tags or
// taggings without touching the others'. A tagging is a card's name in searchLines (its
// oracle ID for a function tag; for an art tag its picture, `#1` for its back face's),
// or an ID we hold no printing of, as the tag files carry (decision 72).
export interface TestTag {
  id: string;
  kind: TagKind;
  slug: string;
  // The slug, as most of Scryfall's labels are, unless given.
  label?: string;
  aliases?: string[];
  // The broader tags of the same kind, by slug; the child tags follow from these.
  parents?: string[];
  taggings?: string[];
}

// An oracle ID no printing in the fixtures has.
const UNHELD_ORACLE_ID = "11111111-1111-4111-8111-111111111111";

export const testTags: TestTag[] = [
  // Function tags. A three-level chain, each level tagged: removal > burn > flashback-burn.
  { id: syntheticId(9001), kind: "function", slug: "removal", taggings: ["Abrupt Decay"] },
  {
    id: syntheticId(9002),
    kind: "function",
    slug: "burn",
    parents: ["removal"],
    // Lightning Bolt's two printings, and not Emeritus of Conflict // Lightning Bolt, a
    // card of its own with a face of that name.
    taggings: ["Lightning Bolt", "Shock", "Fire // Ice", UNHELD_ORACLE_ID],
  },
  {
    id: syntheticId(9003),
    kind: "function",
    slug: "flashback-burn",
    parents: ["burn"],
    taggings: ["Firebolt"],
  },
  // A parent with no taggings of its own, as on Scryfall (Scryfall's IDs).
  {
    id: "22aee825-b6ba-4175-8056-5f88fce1205a",
    kind: "function",
    slug: "sacrifice-matters",
    label: "sacrifice matters",
    aliases: ["synergy-sacrifice", "thank you for your sacrifice"],
  },
  {
    id: "af82f37d-a37d-4363-8c1c-6be4fbe1830f",
    kind: "function",
    slug: "synergy-sacrifice-self",
    parents: ["sacrifice-matters"],
    taggings: ["Westvale Abbey // Ormendahl, Profane Prince"],
  },
  // No taggings and no children.
  { id: syntheticId(9004), kind: "function", slug: "typal-eye" },
  // Tag names (#120): Scryfall's charm, with its alias modal-1/3, and a made-up tag with
  // an accented label and a non-Latin alias, which no function tag on Scryfall has.
  {
    id: "661d86a1-780b-49a1-8f2b-bb1222f61bba",
    kind: "function",
    slug: "charm",
    aliases: ["modal-1/3"],
    taggings: ["Fire // Ice"],
  },
  {
    id: syntheticId(9301),
    kind: "function",
    slug: "ninjutsu-matters",
    label: "ninjútsu matters",
    aliases: ["忍術"],
    taggings: ["Agents of HYDRA"],
  },

  // For child tags (#119). Two paths from two-paths down to one tag, as a tag on
  // Scryfall can have up to 10 parents (research note scryfall-tags.md §4).
  { id: syntheticId(9201), kind: "function", slug: "two-paths" },
  { id: syntheticId(9202), kind: "function", slug: "two-paths-left", parents: ["two-paths"] },
  { id: syntheticId(9203), kind: "function", slug: "two-paths-right", parents: ["two-paths"] },
  {
    id: syntheticId(9204),
    kind: "function",
    slug: "two-paths-bottom",
    parents: ["two-paths-left", "two-paths-right"],
    taggings: ["Shock"],
  },
  // A loop, which Scryfall's files don't hold: each is the other's parent.
  {
    id: syntheticId(9205),
    kind: "function",
    slug: "loop-a",
    parents: ["loop-b"],
    taggings: ["Aether Vial"],
  },
  {
    id: syntheticId(9206),
    kind: "function",
    slug: "loop-b",
    parents: ["loop-a"],
    taggings: ["Azorius Signet"],
  },

  // Art tags. animal > mammal > squirrel, animal untagged, as on Scryfall.
  { id: syntheticId(9101), kind: "art", slug: "animal" },
  {
    id: syntheticId(9102),
    kind: "art",
    slug: "mammal",
    parents: ["animal"],
    taggings: ["Ulvenwald Captive // Ulvenwald Abomination#1"],
  },
  {
    id: syntheticId(9103),
    kind: "art",
    slug: "squirrel",
    aliases: ["chipmunk"],
    parents: ["mammal"],
    taggings: ["Sprouting Thrinax"],
  },
  // A slug a function tag has too.
  { id: syntheticId(9104), kind: "art", slug: "burn", taggings: ["Boltwing Marauder"] },
  {
    id: "c75bcfff-b06a-4a73-92d0-c425f0546696",
    kind: "art",
    slug: "doppelganger",
    label: "doppelgänger",
    taggings: ["Glint-Eye Nephilim"],
  },
  {
    id: "4b766a07-b141-4cf0-a853-129e9a828d32",
    kind: "art",
    slug: "zettai-ryoiki",
    aliases: ["絶対領域"],
    taggings: ["Agent Venom"],
  },
  // Two tags whose names are the same once hyphens are dropped.
  { id: syntheticId(9105), kind: "art", slug: "sundial", taggings: ["Aether Vial"] },
  { id: syntheticId(9106), kind: "art", slug: "sun-dial", taggings: ["Azorius Signet"] },
  // No taggings and no children (Scryfall's ID).
  { id: "4798a711-5c1a-458d-9211-055207e5d0fe", kind: "art", slug: "zircon" },

  // For art tags (#118): one of a card's two pictures, Lightning Bolt lea's, the first
  // of its printings in searchLines, and not m11's.
  { id: syntheticId(9401), kind: "art", slug: "lightning-bolt-art", taggings: ["Lightning Bolt"] },
  // An alias with an apostrophe, as on Scryfall (made-up ID).
  {
    id: syntheticId(9402),
    kind: "art",
    slug: "kolaghan-clan",
    aliases: ["kolaghan's clan"],
    taggings: ["Boltwing Marauder"],
  },
];

// Loads tags and their taggings through the tag import and the fake Scryfall (#429), as
// the nightly run does: each tag a line of its kind's tag file, its child tags following
// from the file's child lists, and each tagging found in `lines`. A kind with no tags
// has no file, as the import fails a file that holds none. Throws if the import skips a
// tag, so a fixture it refuses is fixed rather than tested on.
export async function importTags(
  database: TestDatabase,
  tags: TestTag[],
  lines: string[],
): Promise<void> {
  const fileLines = (kind: TagKind) =>
    tags.filter((tag) => tag.kind === kind).map((tag) => tagFileLine(tag, tags, lines));
  const fake = fakeScryfallTags({ oracle_tags: fileLines("function"), art_tags: fileLines("art") });
  const client = createHttpClient({
    fetch: fake.fetch,
    sleep: async () => {},
  });
  for (const kind of TAG_KINDS) {
    if (!tags.some((tag) => tag.kind === kind)) continue;
    const outcome = await importTagFile({ kind, db: database.db, client });
    if (outcome.status !== "succeeded") {
      throw new Error(
        `fixture ${kind} tags: ${outcome.status === "failed" ? outcome.error : "unchanged"}`,
      );
    }
    if (outcome.counts.oddRecords.length > 0) {
      throw new Error(
        `fixture ${kind} tags the tag import skipped: ${JSON.stringify(outcome.counts.oddRecords)}`,
      );
    }
  }
}

// A test tag as a line of Scryfall's tag file of its kind: its parents and children by
// ID, the children those tags of its kind that name it a parent.
function tagFileLine(tag: TestTag, tags: TestTag[], lines: string[]): string {
  const sameKind = tags.filter((other) => other.kind === tag.kind);
  const idOf = (slug: string) => {
    const found = sameKind.find((other) => other.slug === slug);
    if (!found) throw new Error(`no test ${tag.kind} tag ${slug}`);
    return found.id;
  };
  const { lineType, taggedColumn } = TAG_FILES[tag.kind];
  return JSON.stringify({
    object: "tag",
    id: tag.id,
    label: tag.label ?? tag.slug,
    slug: tag.slug,
    type: lineType,
    description: null,
    parent_ids: (tag.parents ?? []).map(idOf),
    child_ids: sameKind
      .filter((child) => child.parents?.includes(tag.slug))
      .map((child) => child.id),
    aliases: tag.aliases ?? [],
    taggings: (tag.taggings ?? []).map((target) => ({
      [taggedColumn]: taggedId(tag.kind, target, lines),
    })),
  });
}

// The oracle or illustration ID a test tagging names.
export function taggedId(kind: TagKind, target: string, lines: string[]): string {
  if (/^[0-9a-f-]{36}$/.test(target)) return target;
  const [name, face] = target.split("#");
  const found = lines
    .map((line) => JSON.parse(line) as TaggedPrinting)
    .find((printing) => printing.name === name);
  if (!found) throw new Error(`no fixture printing of ${name}`);
  const front = found.illustration_id ?? found.card_faces?.[0]?.illustration_id;
  const picture = face === undefined ? front : found.card_faces?.[Number(face)]?.illustration_id;
  const id = kind === "function" ? found.oracle_id : picture;
  if (!id) throw new Error(`no ${kind} tagging target in ${target}`);
  return id;
}

interface TaggedPrinting {
  name: string;
  oracle_id?: string;
  illustration_id?: string;
  card_faces?: { illustration_id?: string }[];
}

// 19 real printings for the words about a card's printing history (#42, built in parts
// from #123), taken from the local full-card database as our import stored it (Nov 2,
// 2026). Shivan Dragon, printed again and again, in 14 of its 50 paper printings across
// 11 sets:
// - first printed in lea 174 (Aug 5, 1993: rare, 1993 frame, Melissa A. Benson's art,
//   flavour text "While it's true most Dragons are cruel…");
// - two printings released the same day in different sets, ced 175 and cei 175 (Dec 10,
//   1993), and two in one set each day: 5ed 267 and its variation 5ed 267† (Mar 24,
//   1997, the first in the 1997 frame, flavour text now "…most dragons…"), and 7ed 218
//   and 218★ (Apr 11, 2001: Donato Giancola's art and flavour text "The undisputed
//   master of the mountains…");
// - the first in the 2003 frame (8ed 221) and in the 2015 frame (m15 281); new art by
//   Justin Sweet (drb 13) and by Justine Jones in an inverted frame (slc 1993); the
//   first uncommon (fdn 206, Nov 15, 2024); and two Ian Miller printings released the
//   same day with different art and new flavour text (sld 2759 and 7180, Aug 31, 2026).
// Then Legion's Landing // Adanto, the First Fort in xln 22 and pxtc 22, one front-face
// artwork with two backs; Whiteout in ice 275 (uncommon) and mb2 77 (common, no art);
// and Brine Hag, printed once (leg 49).
export const historyLines: string[] = jsonLines("test/fixtures/search/history.jsonl");

// The history cards' names, as search shows them.
export const SHIVAN = "Shivan Dragon";
export const LANDING = "Legion's Landing // Adanto, the First Fort";
export const WHITEOUT = "Whiteout";
export const HAG = "Brine Hag";

// What the history tests read of a fixture line.
interface FixturePrinting {
  id: string;
  name: string;
  set: string;
  collector_number: string;
}

export const fixturePrinting = (line: string) => JSON.parse(line) as FixturePrinting;

// A fixture line's printing as "name set number", as everyPrinting (search-data.ts)
// gives it.
export function shown(line: string): string {
  const printing = fixturePrinting(line);
  return `${printing.name} ${printing.set} ${printing.collector_number}`;
}

// The Scryfall ID of the history fixture printing in `set` at collector number `number`.
export function historyId(set: string, number: string): string {
  const found = historyLines
    .map(fixturePrinting)
    .find((printing) => printing.set === set && printing.collector_number === number);
  if (!found) throw new Error(`no history fixture printing ${set} ${number}`);
  return found.id;
}

// The 16 sets of historyLines' printings, from Scryfall's set list as our import stored
// it (Nov 2, 2026), for in: (#124). Their set types: core (lea, 5ed, 7ed, 8ed, m15,
// fdn), memorabilia (ced, cei), from_the_vault (drb), box (slc, sld), expansion (xln,
// ice, leg), promo (pxtc) and masters (mb2).
export const historySetLines: string[] = jsonLines("test/fixtures/search/history-sets.jsonl");

// The print counts read digital-only printings too (#166), from what the Scryfall import
// keeps of them, so they are lines of the card file (#427). These are real ones, from
// Scryfall's card file (Nov 1, 2026), kept as our import stores a printing (without
// prices and purchase links), of the history cards and 2 more: Shivan Dragon's 4 on
// Magic Online and Arena, in prm (twice), me4 and j21, digital sets all; Whiteout's in
// me2; Mardu Hateblade's ktk 16y, on Arena alone, in a paper set; and Acid Rain's in
// me4. Brine Hag's is made up, a variation as Grafted Identity mid 57† is on Arena.
export const historyDigitalLines: string[] = [
  ...jsonLines("test/fixtures/search/digital-only-history.jsonl"),
  brineHagOnArena(),
];

function brineHagOnArena(): string {
  const paper = historyLines.find((line) => fixturePrinting(line).name === HAG)!;
  return editedLine(paper, 166, {
    digital: true,
    games: ["arena"],
    variation: true,
    variation_of: fixturePrinting(paper).id,
  });
}

// The paper printings of the 2 more cards (Mardu Hateblade ktk 16, Acid Rain leg 44),
// and the ktk set, from the local full-card database as our import stored them (Nov 2,
// 2026).
export const digitalHistoryLines: string[] = jsonLines(
  "test/fixtures/search/digital-history.jsonl",
);
export const digitalHistorySetLines: string[] = jsonLines(
  "test/fixtures/search/digital-history-sets.jsonl",
);
export const HATEBLADE = "Mardu Hateblade";
export const ACID_RAIN = "Acid Rain";

// 2 more real printings and their sets for in: (#42 review), beside historyLines, from
// the local full-card database as our import stored it (Nov 2, 2026): Rotting Rats in
// hop, the set named Planechase, and Indrik Umbra in pc2 (Planechase 2012), both sets
// of the planechase set type. Only those printings of the two cards.
export const planechaseLines: string[] = jsonLines("test/fixtures/search/planechase.jsonl");
export const planechaseSetLines: string[] = jsonLines("test/fixtures/search/planechase-sets.jsonl");

// 7 more real printings for the first-print words (#125), beside historyLines, taken
// from the local full-card database as our import stored it (Nov 2, 2026). Scryfall's
// reprint flag, not the release date, says which is new:
// - Aang, Airbending Master, printed twice in one set the same day (tle 74 and 171),
//   both new;
// - Abhorrent Overlord, its prerelease promo (pths 75★, Sep 21, 2013) a reprint though
//   six days older than the new one (ths 75);
// - Trophy Mage, new in aer 48 and a reprint in paer 48 the same day (Jan 20, 2017),
//   then in ddu 42.
export const firstPrintLines: string[] = jsonLines("test/fixtures/search/first-prints.jsonl");

// 15 more real printings for the new: words (#126), beside historyLines and
// firstPrintLines, taken from the local full-card database as our import stored it
// (Nov 2, 2026): each a card's first artwork printed more than once the same day, where
// Scryfall's choice of the first goes by its reprint flag, then the collector number:
// - Spellbook Vendor, new in woe 31 and woe 327, and a reprint in pwoe 31p and 31s;
// - Nissa, Worldsoul Speaker, new in drc 13 and drc 29, and its art-series
//   printing (adft 31), which Scryfall never counts new;
// - Storm Crow in por 69 and its variation por 69d, both reprints;
// - Shelob, Child of Ungoliant, new in ltr 230, ltr 374 and the promo pltr 230s, where
//   Scryfall's first at its rarity is another than its first with its art;
// - for new:flavor, Diabolic Machine, whose flavour text breaks its line before the
//   speaker's name in 4ed 314 where drk 101 has a space, and Jade Seedstones // Jadeheart
//   Attendant (lci 195), with flavour text on its back face alone.
export const newPrintingLines: string[] = jsonLines("test/fixtures/search/new-printings.jsonl");

// 8 real printings for the land nicknames (#127), taken from the local full-card
// database as our import stored it (Nov 2, 2026): Scalding Tarn (fetchland) in zen 223
// and mh2 254; Steam Vents (shockland) in gpt 164, and its reversible Lorwyn Eclipsed
// printing (ecl 348), named "Steam Vents // Steam Vents", which Scryfall's is:shockland
// finds too; Underground Sea (dual) in lea 285; Sulfur Falls (checkland) in isd 248;
// Shivan Reef (painland) in apc 142; and Tundra Wolves (leg 40), on no list, though its
// name starts with a dual's. #128 added one card for each of four more lists, and #129
// Frostboil Snarl (shadowland, stx 265), Prairie Stream (tangoland, bfz 241), Ketria
// Triome (tricycleland, iko 250) and Arcane Sanctum (triland, ala 220), from the same
// database; #131 added Mutavault (m14 228), a creatureland, for is:manland, its alias.
export const landListLines: string[] = jsonLines("test/fixtures/search/land-lists.jsonl");
