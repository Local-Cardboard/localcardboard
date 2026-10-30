import { describe, expect, it } from "vitest";
import { PROMO_TYPES } from "@/db/search/promo-kinds";
import { find, searchData } from "./search-data";
import { promoKindLines } from "./search-fixtures";

// The kinds of promo (#91, part of #43), as Scryfall matches them (research note §2,
// "Kinds of promo"). Each expected list is worked out by hand from the fixture
// printings' Scryfall promo types (promoKindLines).

searchData({ printings: promoKindLines, control: "Grizzly Bears" });

const printings = promoKindLines.map(
  (line) => JSON.parse(line) as { set: string; promo_types?: string[] },
);
const sets = [...new Set(printings.map((printing) => printing.set))];

// Every fixture printing `text` finds, as "name set number": a search shows one printing
// a card, so this searches each fixture set in turn.
async function everyPrinting(text: string): Promise<string[]> {
  const found = await Promise.all(
    sets.map(async (set) =>
      (await find(`(${text}) s:${set}`)).cards.map(
        (card) => `${card.name} ${card.printing.setCode} ${card.printing.collectorNumber}`,
      ),
    ),
  );
  return found.flat().sort();
}

const FONT = "Font of Agonies prna 74s";
const FOUNDRY = "Sacred Foundry pgrn 254p";
const HYDRA = "Oran-Rief Hydra pbfz 181";
const TOWER = "Reliquary Tower pm19 254";
const GIFT_SWAMP = "Swamp g17 3";
const STORE_SWAMP = "Swamp pgru 3";
const BEARS = "Grizzly Bears 10e 268";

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

// Each other spelling Scryfall takes, and the word it is.
const ALIASES: Record<string, string> = {
  intropack: "intro_pack",
  planeswalkerdeck: "planeswalker_deck",
  pwdeck: "planeswalker_deck",
  judgegift: "judge_gift",
  arenaleague: "arena_league",
  playerrewards: "player_rewards",
  mediainsert: "media_insert",
  setpromo: "set_promo",
};

describe("the kinds of promo", () => {
  it("each read a promo type every fixture printing set has among them", () => {
    // The local full-card database holds all 22 (Oct 30, 2026; research note §2).
    const fixtureTypes = new Set(printings.flatMap((printing) => printing.promo_types ?? []));
    expect(Object.keys(PROMO_TYPES).sort()).toEqual(Object.keys(FOUND).sort());
    for (const [word, promoType] of Object.entries(PROMO_TYPES)) {
      expect(fixtureTypes.has(promoType), `${word}: ${promoType}`).toBe(true);
    }
  });

  it("match the printings Scryfall lists as that kind of promo", async () => {
    for (const [word, found] of Object.entries(FOUND)) {
      expect(await everyPrinting(`is:${word}`), word).toEqual(found);
    }
  });

  it("read Scryfall's other spellings as their word", async () => {
    // Scryfall: is:judgegift, arenaleague, setpromo, playerrewards and mediainsert
    // give what their underscored words do (Oct 30, 2026).
    for (const [alias, word] of Object.entries(ALIASES)) {
      expect(await everyPrinting(`is:${alias}`), alias).toEqual(FOUND[word]);
    }
  });

  it("read has: as is:", async () => {
    for (const [word, found] of Object.entries(FOUND)) {
      expect(await everyPrinting(`has:${word}`), word).toEqual(found);
    }
  });

  it("leave out a word's printings when negated", async () => {
    // One condition answers every word, so a few words show it: one printing, several,
    // and a printing with other kinds too. Scryfall: not:fnm is:fnm finds nothing (Oct
    // 30, 2026).
    const every = await everyPrinting("-is:fnm or is:fnm");
    expect(every).toHaveLength(promoKindLines.length);
    expect(every).toContain(BEARS);
    for (const word of ["fnm", "set_promo", "instore", "judge_gift"]) {
      const others = every.filter((printing) => !FOUND[word]!.includes(printing));
      expect(await everyPrinting(`-is:${word}`), word).toEqual(others);
      expect(await everyPrinting(`not:${word}`), word).toEqual(others);
    }
    expect(await everyPrinting("not:fnm is:fnm")).toEqual([]);
  });
});
