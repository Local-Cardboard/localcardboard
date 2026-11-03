import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { hasKeyword } from "./keywords";
import { BANNED, LEGAL, legalityIn, RESTRICTED } from "./legality";
import { CREATURE, frontTypeLine, wholeWords } from "./type-line";
import type { WordGroup } from "./word-group";

// The commander-role nicknames (#130, part of #44): rules we write from card fields, as
// Scryfall publishes none (decision 64), measured against its counts (research note §2,
// "Commander roles"). Each reads the front face's type line (a transforming card leads a
// deck by its front), and none is a meld result, which is never cast.

const LEGENDARY = wholeWords(["Legendary"]);
const VEHICLE = wholeWords(["Vehicle", "Spacecraft"]);
const BACKGROUND = wholeWords(["Background"]);
const PLANESWALKER = wholeWords(["Planeswalker"]);
const TIME_LORD_DOCTOR = wholeWords(["Time Lord Doctor"]);
// The card's own line saying so (Daretti, Scrap Savant: "~ can be your commander.").
const SAYS_COMMANDER = "(^|\\n)~ can be your commander";
// A creature card wherever it isn't a permanent (Grist, the Hunger Tide: "As long as ~
// isn't on the battlefield, it's a 1/1 Insect creature in addition to its other types.").
const CREATURE_OFF_BATTLEFIELD =
  "(^|\\n)As long as ~ isn't on the battlefield, it's an? [^.\\n]*\\mcreature\\M";
// The keyword abilities that pair a commander with another, folded as kw: reads them:
// Partner (the card data lists its variants, such as Friends forever, as Partner),
// Partner with, Choose a Background and Doctor's companion.
const PAIRING_KEYWORDS = ["partner", "partnerwith", "chooseabackground", "doctorscompanion"];

const front = (pattern: string): SQL => sql`${frontTypeLine} ~* ${pattern}`;
const rulesTextMatches = (pattern: string): SQL =>
  sql`array_to_string(${cardPrinting.faceTildeOracleText}, E'\\n') ~* ${pattern}`;
// Legal in the format, or not banned there. A format missing from the card data counts
// as neither legal nor banned, never null, so a negated word still finds the card.
const legalIn = (format: string): SQL => sql`COALESCE(${legalityIn(format, LEGAL)}, false)`;
const notMarkedIn = (format: string, statuses: string[]): SQL =>
  sql`NOT COALESCE(${legalityIn(format, statuses)}, false)`;
const notBannedIn = (format: string): SQL => notMarkedIn(format, BANNED);
// Banned as commander in the format, which the card data gives as restricted there
// (Duel Commander's published list; Wizards' list for Competitive Brawl): Scryfall's
// restricted:duel and restricted:competitivebrawl give exactly those lists' paper
// cards (Nov 3, 2026).
const notBannedAsCommanderIn = (format: string): SQL => notMarkedIn(format, RESTRICTED);

const notMeldResult = sql`${cardPrinting.meldRole} IS DISTINCT FROM 'meld_result'`;
const legendary = front(LEGENDARY);
// A legendary creature, or a legendary Vehicle or Spacecraft with power and toughness on
// its front (Esika's Chariot; not The Eternity Elevator), or a legendary card that is a
// creature off the battlefield (Grist).
const legendaryLeader = sql`(${legendary} AND (${front(CREATURE)}
  OR (${front(VEHICLE)} AND ${cardPrinting.facePower}[1] IS NOT NULL)
  OR ${rulesTextMatches(CREATURE_OFF_BATTLEFIELD)}))`;
// What can lead a Commander deck by itself: the above, or a card that says it can.
const leader = sql`(${notMeldResult} AND (${legendaryLeader} OR ${rulesTextMatches(SAYS_COMMANDER)}))`;
const background = sql`(${legendary} AND ${front(BACKGROUND)})`;
const planeswalker = sql`(${notMeldResult} AND ${front(PLANESWALKER)})`;

export const commanderRoleWords: WordGroup = {
  isWords: {
    // Can be your commander: a leader or a Background, not banned in Commander. A card
    // legal nowhere still is one (an Un-card such as Acornelia, Fashionable Filcher).
    commander: () => sql`((${leader} OR ${background}) AND ${notBannedIn("commander")})`,
    // Can be your Brawl commander: a leader or any planeswalker, legal in Brawl, and not
    // banned as commander in Competitive Brawl (Light-Paws, Emperor's Voice), as
    // Scryfall applies that list to Brawl too.
    brawler: () =>
      sql`((${leader} OR ${planeswalker}) AND ${legalIn("brawl")}
        AND ${notBannedAsCommanderIn("competitivebrawl")})`,
    // Can be your Duel Commander commander: a leader, legal in Duel Commander and not
    // banned as commander there (Edgar Markov). Not a Background unless it is also a
    // creature (Faceless One).
    duelcommander: () =>
      sql`(${leader} AND ${legalIn("duel")} AND ${notBannedAsCommanderIn("duel")})`,
    // Can be your oathbreaker: a planeswalker in front, legal in Oathbreaker.
    oathbreaker: () => sql`(${planeswalker} AND ${legalIn("oathbreaker")})`,
    // Pairs with another commander: a legendary card with Partner, Partner with, Choose
    // a Background or Doctor's companion, a Background, or a Time Lord Doctor (whom a
    // Doctor's companion pairs with). A card that isn't legendary with Partner with
    // (Chakram Slinger) isn't one.
    partner: () =>
      sql`(${legendary} AND (${hasKeyword(PAIRING_KEYWORDS)} OR ${front(BACKGROUND)}
        OR ${front(TIME_LORD_DOCTOR)}))`,
  },
};
