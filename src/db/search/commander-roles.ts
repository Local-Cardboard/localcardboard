import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { hasKeyword } from "./keywords";
import { BANNED, LEGAL, legalityIn, RESTRICTED } from "./legality";
import { CREATURE, frontTypeLine, wholeWords } from "./type-line";
import type { WordGroup } from "./word-group";

const LEGENDARY = wholeWords(["Legendary"]);
const VEHICLE = wholeWords(["Vehicle", "Spacecraft"]);
const BACKGROUND = wholeWords(["Background"]);
const PLANESWALKER = wholeWords(["Planeswalker"]);
const TIME_LORD_DOCTOR = wholeWords(["Time Lord Doctor"]);
const SAYS_COMMANDER = "(^|\\n)~ can be your commander";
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
const legendaryLeader = sql`(${legendary} AND (${front(CREATURE)}
  OR (${front(VEHICLE)} AND ${cardPrinting.facePower}[1] IS NOT NULL)
  OR ${rulesTextMatches(CREATURE_OFF_BATTLEFIELD)}))`;
const leader = sql`(${notMeldResult} AND (${legendaryLeader} OR ${rulesTextMatches(SAYS_COMMANDER)}))`;
const background = sql`(${legendary} AND ${front(BACKGROUND)})`;
const planeswalker = sql`(${notMeldResult} AND ${front(PLANESWALKER)})`;

export const commanderRoleWords: WordGroup = {
  isWords: {
    commander: () => sql`((${leader} OR ${background}) AND ${notBannedIn("commander")})`,
    // Can be your Brawl commander: a leader or any planeswalker, legal in Brawl, and not
    // banned as commander in Competitive Brawl (Light-Paws, Emperor's Voice), as
    // Scryfall applies that list to Brawl too.
    brawler: () =>
      sql`((${leader} OR ${planeswalker}) AND ${legalIn("brawl")}
        AND ${notBannedAsCommanderIn("competitivebrawl")})`,
    duelcommander: () =>
      sql`(${leader} AND ${legalIn("duel")} AND ${notBannedAsCommanderIn("duel")})`,
    oathbreaker: () => sql`(${planeswalker} AND ${legalIn("oathbreaker")})`,
    partner: () =>
      sql`(${legendary} AND (${hasKeyword(PAIRING_KEYWORDS)} OR ${front(BACKGROUND)}
        OR ${front(TIME_LORD_DOCTOR)}))`,
  },
};
