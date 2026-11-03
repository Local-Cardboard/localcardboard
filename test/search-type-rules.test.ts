import { describe, expect, it } from "vitest";
import { namesWithExtras as names, others, searchData } from "./search-data";
import { typeRuleLines } from "./search-fixtures";

// The is: words that follow the type line (#87, part of #43), on the rules Scryfall
// publishes and as it was measured to apply them (research note §2, "Spells,
// permanents, historic, party and outlaw"). Each expected list is worked out by hand
// from the fixture printings' type lines and keywords (typeRuleLines).

searchData({ printings: typeRuleLines, control: "Island" });
// Each search here shows the extras too (#98): the expected lists count tokens and the like.

const VALAKUT = "Valakut Awakening // Valakut Stoneforge";
const WESTVALE = "Westvale Abbey // Ormendahl, Profane Prince";
const DOWSING = "Dowsing Dagger // Lost Vale";
const ISHGARD = "Ishgard, the Holy See // Faith & Grief";
const EVERY_CARD = [
  "Abbey Matron",
  "Amoeboid Changeling",
  "Atinlay Igpay",
  "Backup Plan",
  "Balloon Stand",
  "Counterspell",
  DOWSING,
  "Dryad Arbor",
  "Fathom Fleet Captain",
  "Grizzly Bears",
  "History of Benalia",
  ISHGARD,
  "Island",
  "Manifest",
  "Nameless Inversion",
  "Notorious Throng",
  "Old Fogey",
  "Robber of the Rich",
  "Soldier",
  "Spirit Sorcerer Token",
  "Urborg, Tomb of Yawgmoth",
  VALAKUT,
  WESTVALE,
];

// Each word, with the cards it finds.
const SPELLS = [
  "Abbey Matron",
  "Amoeboid Changeling",
  "Counterspell",
  DOWSING,
  "Fathom Fleet Captain",
  "Grizzly Bears",
  "History of Benalia",
  ISHGARD,
  "Nameless Inversion",
  "Notorious Throng",
  "Old Fogey",
  "Robber of the Rich",
  VALAKUT,
];
const PERMANENTS = [
  "Abbey Matron",
  "Amoeboid Changeling",
  "Balloon Stand",
  DOWSING,
  "Dryad Arbor",
  "Fathom Fleet Captain",
  "Grizzly Bears",
  "History of Benalia",
  ISHGARD,
  "Island",
  "Manifest",
  "Old Fogey",
  "Robber of the Rich",
  "Soldier",
  "Spirit Sorcerer Token",
  "Urborg, Tomb of Yawgmoth",
  VALAKUT,
  WESTVALE,
];
const HISTORIC = [
  "Balloon Stand",
  DOWSING,
  "History of Benalia",
  "Urborg, Tomb of Yawgmoth",
  WESTVALE,
];
const PARTY = ["Abbey Matron", "Amoeboid Changeling", "Robber of the Rich"];
const OUTLAWS = [
  "Amoeboid Changeling",
  "Fathom Fleet Captain",
  "Nameless Inversion",
  "Notorious Throng",
  "Robber of the Rich",
];

describe("is:spell", () => {
  it("finds cards cast by a face with a spell type and no land, but no Attraction", async () => {
    // Scryfall: !"Valakut Awakening" is:spell finds the instant with a land back, and
    // !"Westvale Abbey" and !"Dryad Arbor" is:spell nothing; the cards with a spell type
    // that aren't spells are those with a land in front, Attractions and Contraptions
    // (Oct 30, 2026).
    expect(await names("is:spell")).toEqual(SPELLS);
  });

  it("finds a land whose Adventure is cast, but not a land that transforms", async () => {
    // Scryfall: !"Ishgard, the Holy See" and !"Value Town" is:spell find them, lands
    // with an Adventure sorcery; !"Westvale Abbey" is:spell nothing (Oct 30, 2026).
    expect(await names("is:spell t:land")).toEqual([DOWSING, ISHGARD, VALAKUT]);
  });

  it("leaves out tokens, though they are permanents", async () => {
    // Scryfall, with extras: is:spell is:token (which takes token layouts and Token
    // type lines) and !Manifest is:spell find nothing; !Manifest is:permanent finds the
    // token, whose type line is "Creature", and t:token -is:permanent nothing (Oct 30,
    // 2026).
    expect(await names("is:spell")).not.toContain("Manifest");
    expect(await names("is:spell")).not.toContain("Soldier");
    expect(await names("is:spell")).not.toContain("Spirit Sorcerer Token");
    expect(await names("is:permanent")).toContain("Manifest");
  });

  it("counts an old Summon card as a creature, but no other type line naming no card type", async () => {
    // Scryfall: t:summon gives 7 cards, all of them with is:spell and is:permanent, none
    // with t:creature, is:party or is:historic (Oct 31, 2026). Not followed: Atinlay
    // Igpay ("Eaturecray — Igpay") is a spell and a permanent there too, which its type
    // line doesn't say.
    expect(await names("is:spell is:permanent t:summon")).toEqual(["Old Fogey"]);
    expect(await names("is:party t:summon")).toEqual([]);
    expect(await names("is:spell")).not.toContain("Atinlay Igpay");
    expect(await names("is:permanent")).not.toContain("Atinlay Igpay");
  });
});

describe("is:permanent", () => {
  it("finds cards with a permanent type on any face", async () => {
    // Scryfall: !"Valakut Awakening" is:permanent finds it by its land back; every card
    // with t:land is a permanent, and every card with a permanent type is one (Oct 30,
    // 2026).
    expect(await names("is:permanent")).toEqual(PERMANENTS);
  });
});

describe("is:historic", () => {
  it("finds artifacts, legendaries and Sagas, on any face", async () => {
    // Scryfall: is:historic is exactly t:artifact or t:legendary or t:saga, both ways
    // (Oct 30, 2026); Westvale Abbey's back is legendary.
    expect(await names("is:historic")).toEqual(HISTORIC);
  });
});

describe("is:party", () => {
  it("finds creatures that are Clerics, Rogues, Warriors or Wizards, or changelings", async () => {
    // Scryfall: is:party is t:creature with t:cleric, t:rogue, t:warrior, t:wizard or
    // kw:changeling; Kindred Rogues and changeling instants aren't (Oct 30, 2026).
    expect(await names("is:party")).toEqual(PARTY);
  });
});

describe("is:outlaw", () => {
  it("finds Assassins, Mercenaries, Pirates, Rogues and Warlocks, or changelings", async () => {
    // Scryfall: is:outlaw is exactly t:assassin, t:mercenary, t:pirate, t:rogue,
    // t:warlock or kw:changeling, creature or not (Oct 30, 2026).
    expect(await names("is:outlaw")).toEqual(OUTLAWS);
  });
});

describe("negation and has:", () => {
  const words: [string, string[]][] = [
    ["spell", SPELLS],
    ["permanent", PERMANENTS],
    ["historic", HISTORIC],
    ["party", PARTY],
    ["outlaw", OUTLAWS],
  ];

  it("finds every other card with -is:x and not:x, and the same with has:x", async () => {
    // Scryfall: -is:spell and not:spell give the same 1,348 cards, has:spell what
    // is:spell does (Oct 30, 2026).
    for (const [word, found] of words) {
      expect(await names(`-is:${word}`), word).toEqual(others(EVERY_CARD, ...found));
      expect(await names(`not:${word}`), word).toEqual(others(EVERY_CARD, ...found));
      expect(await names(`has:${word}`), word).toEqual(found);
      expect(await names(`-not:${word}`), word).toEqual(found);
    }
  });

  it("combines with other words", async () => {
    // Scryfall: is:spell is:permanent gives 25,302 cards; -is:spell -is:permanent the 78
    // conspiracies, stickers and dungeons (Oct 30, 2026).
    expect(await names("is:spell -is:permanent")).toEqual([
      "Counterspell",
      "Nameless Inversion",
      "Notorious Throng",
    ]);
    expect(await names("-is:spell -is:permanent")).toEqual(["Atinlay Igpay", "Backup Plan"]);
    expect(await names("is:outlaw -is:party")).toEqual([
      "Fathom Fleet Captain",
      "Nameless Inversion",
      "Notorious Throng",
    ]);
  });
});
