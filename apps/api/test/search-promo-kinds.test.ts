import { describe, expect, it } from "vitest";
import { everyPrinting, searchData } from "./search-data";
import { promoKindLines } from "./search-fixtures";

// The kinds of promo (#91, part of #43), as Scryfall matches them (research note §2,
// "Kinds of promo"). Each expected list is worked out by hand from the fixture
// printings' Scryfall promo types (promoKindLines).

searchData({ printings: promoKindLines, control: "Grizzly Bears" });

const FONT = "Font of Agonies prna 74s";
const FOUNDRY = "Sacred Foundry pgrn 254p";
const HYDRA = "Oran-Rief Hydra pbfz 181";
const TOWER = "Reliquary Tower pm19 254";
const GIFT_SWAMP = "Swamp g17 3";
const STORE_SWAMP = "Swamp pgru 3";

// What each is: word finds among the fixture printings.
const FOUND: Record<string, string[]> = {
  prerelease: [FONT],
  release: ["Counterspell dmr 457"],
  buyabox: ["Mana Confluence cmr 721"],
  giftbox: [GIFT_SWAMP],
  gameday: ["Abrade plst HOU-83"],
  fnm: ["Disenchant f03 13"],
  judge_gift: ["Swamp j14 3★"],
  league: [TOWER],
  arena_league: ["Swamp parl 3"],
  player_rewards: ["Cancel p10 2"],
  media_insert: ["Swamp phuk 32"],
  instore: [GIFT_SWAMP, STORE_SWAMP].sort(),
  convention: ["Bloodthrone Vampire purl 3"],
  set_promo: [FONT, FOUNDRY, HYDRA, TOWER].sort(),
  intro_pack: [HYDRA],
  planeswalker_deck: ["Swamp grn 262"],
  starterdeck: ["Volcanic Dragon plst M20-336"],
  startercollection: ["Swamp fdn 287"],
  beginnerbox: ["Helpful Hunter plst FDN-16"],
  datestamped: [FONT],
  stamped: [FOUNDRY],
  playtest: ["Mox Poison unk RA11b"],
};

describe("the kinds of promo", () => {
  // Each word searches every fixture printing: on PGlite, beside the other test files,
  // that can take longer than vitest's 5 seconds.
  it("match the printings Scryfall lists as that kind of promo", { timeout: 15_000 }, async () => {
    for (const [word, found] of Object.entries(FOUND)) {
      expect(await everyPrinting(`is:${word}`), word).toEqual(found);
    }
  });
});
