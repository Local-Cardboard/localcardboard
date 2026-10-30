import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import type { WordGroup } from "./word-group";

// The kinds of promo (#91), as Scryfall matches them (research note §2, "Kinds of
// promo"): each is: word, as words.ts lists it, and the promo type in Scryfall's card
// data that it reads. The spellings differ (judge_gift is judgegift).
export const PROMO_TYPES: Record<string, string> = {
  prerelease: "prerelease",
  release: "release",
  buyabox: "buyabox",
  giftbox: "giftbox",
  gameday: "gameday",
  fnm: "fnm",
  judge_gift: "judgegift",
  league: "league",
  arena_league: "arenaleague",
  player_rewards: "playerrewards",
  media_insert: "mediainsert",
  instore: "instore",
  convention: "convention",
  set_promo: "setpromo",
  intro_pack: "intropack",
  planeswalker_deck: "planeswalkerdeck",
  starterdeck: "starterdeck",
  startercollection: "startercollection",
  beginnerbox: "beginnerbox",
  datestamped: "datestamped",
  stamped: "stamped",
  playtest: "playtest",
};

export const promoKindWords: WordGroup = {
  isWords: Object.fromEntries(
    Object.entries(PROMO_TYPES).map(([word, promoType]) => [word, () => hasPromoType(promoType)]),
  ),
};

// The printings whose promo types hold this one, as Scryfall's card data spells it.
// Exported for is:default (#95).
export function hasPromoType(promoType: string): SQL {
  return sql`${cardPrinting.promoTypes} ? ${promoType}`;
}
