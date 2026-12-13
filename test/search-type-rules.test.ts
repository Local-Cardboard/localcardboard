import { describe, expect, it } from "vitest";
import { database, namesWithExtras as names, others, searchData } from "./search-data";
import { loadPrintings, markMissing, typeRuleLines } from "./search-fixtures";
import { syntheticId, syntheticPrinting } from "./scryfall-fixtures";

// The is: words that follow the type line (#87, part of #43), on the rules Scryfall
// publishes and as it was measured to apply them (research note §2, "Spells,
// permanents, historic, party and outlaw"). Each expected list is worked out by hand
// from the fixture printings' type lines and keywords (typeRuleLines).

const fixtures = searchData({ printings: typeRuleLines, control: "Island" });
// Each search here shows the extras too (#98): the expected lists count tokens and the like.

const VALAKUT = "Valakut Awakening // Valakut Stoneforge";
const WESTVALE = "Westvale Abbey // Ormendahl, Profane Prince";
const DOWSING = "Dowsing Dagger // Lost Vale";
const ISHGARD = "Ishgard, the Holy See // Faith & Grief";
const EVERY_CARD = [
  ...["Abbey Matron", "Amoeboid Changeling", "Atinlay Igpay", "Backup Plan", "Balloon Stand"],
  ...["Counterspell", DOWSING, "Dryad Arbor", "Fathom Fleet Captain", "Grizzly Bears"],
  ...["History of Benalia", ISHGARD, "Island", "Manifest", "Nameless Inversion"],
  ...["Notorious Throng", "Old Fogey", "Robber of the Rich", "Soldier", "Spirit Sorcerer Token"],
  ...["Urborg, Tomb of Yawgmoth", VALAKUT, WESTVALE],
];

// Each word, with the cards it finds.
const SPELLS = [
  ...["Abbey Matron", "Amoeboid Changeling", "Counterspell", DOWSING, "Fathom Fleet Captain"],
  ...["Grizzly Bears", "History of Benalia", ISHGARD, "Nameless Inversion", "Notorious Throng"],
  ...["Old Fogey", "Robber of the Rich", VALAKUT],
];
const PERMANENTS = [
  ...["Abbey Matron", "Amoeboid Changeling", "Balloon Stand", DOWSING, "Dryad Arbor"],
  ...["Fathom Fleet Captain", "Grizzly Bears", "History of Benalia", ISHGARD, "Island"],
  ...["Manifest", "Old Fogey", "Robber of the Rich", "Soldier", "Spirit Sorcerer Token"],
  ...["Urborg, Tomb of Yawgmoth", VALAKUT, WESTVALE],
];
const HISTORIC = [
  ...["Balloon Stand", DOWSING, "History of Benalia", "Urborg, Tomb of Yawgmoth", WESTVALE],
];
const PARTY = ["Abbey Matron", "Amoeboid Changeling", "Robber of the Rich"];
const OUTLAWS = [
  ...["Amoeboid Changeling", "Fathom Fleet Captain", "Nameless Inversion", "Notorious Throng"],
  ...["Robber of the Rich"],
];

describe("is:spell", () => {
  it("finds cards cast by a face with a spell type and no land, but no Attraction", async () => {
    // As on Scryfall: the cards with a spell type that aren't spells are those with a
    // land in front, Attractions and Contraptions.
    expect(await names("is:spell")).toEqual(SPELLS);
  });

  it("finds a land whose Adventure is cast, but not a land that transforms", async () => {
    // As on Scryfall.
    expect(await names("is:spell t:land")).toEqual([DOWSING, ISHGARD, VALAKUT]);
  });

  it("leaves out tokens, though they are permanents", async () => {
    // As on Scryfall, with extras: Manifest's type line is "Creature".
    const spells = await names("is:spell");
    for (const token of ["Manifest", "Soldier", "Spirit Sorcerer Token"]) {
      expect(spells).not.toContain(token);
    }
    expect(await names("is:permanent")).toContain("Manifest");
  });

  it("counts an old Summon card as a creature, but no other type line naming no card type", async () => {
    // As on Scryfall. Not followed: Atinlay Igpay ("Eaturecray — Igpay") is a spell and a
    // permanent there too, which its type line doesn't say.
    expect(await names("is:spell is:permanent t:summon")).toEqual(["Old Fogey"]);
    expect(await names("is:party t:summon")).toEqual([]);
    expect(await names("is:spell")).not.toContain("Atinlay Igpay");
    expect(await names("is:permanent")).not.toContain("Atinlay Igpay");
  });
});

describe("spell types on unusual faces", () => {
  const spells = [
    ["Single", "instant"],
    ["Mixed", "lEgEnDaRy CrEaTuRe — ElF"],
    ["Hyphen", "Artifact-Creature"],
    ["Tight", "Creature—Human"],
    ["Question", "Creature — Elemental?"],
    ["Dashes", "Creature — Human — Wizard"],
    ["Substring", "Creature — Lander"],
    ["Accented", "Creature — Landé"],
    ["Unicode", "Creature — Humané"],
    ["Third", "Land // Artifact — Attraction // Sorcery", "split"],
    ["Front", "Creature // Land // Token", "transform"],
    ["Empty", " // Instant", "split"],
  ] as const;
  const nonSpells = [
    ["Attraction", "artifact — attraction"],
    ["Upper", "LAND Creature"],
    ["Joined", "Creature-Land"],
    ["Underscore", "Creature_1"],
    ["Token", "Creature — Human — Token"],
    ["Suffix", "Creatureé"],
    ["Foreign", "Land — Château"],
    ["None", "Land // Token Creature // Artifact — Contraption", "split"],
    ["Back", "Land // Creature // Instant", "transform"],
    ["Blank", " // Instant", "transform"],
    ["Double", "Creature // Instant", "double_faced_token"],
    ["Missing", ""],
  ] as const;
  const expected = spells.map(([name]) => `Edge ${name}`).sort();
  const excluded = nonSpells.map(([name]) => `Edge ${name}`).sort();
  const lines = [...spells, ...nonSpells].map(([name, type, layout = "normal"], i) =>
    syntheticPrinting(500 + i, {
      name: `Edge ${name}`,
      oracle_id: syntheticId(600 + i),
      layout,
      type_line: type,
    }),
  );
  fixtures.also(() => loadPrintings(database, lines));

  it("matches whole words on the same castable face, ignoring case", async () => {
    expect(await names("name:Edge is:spell")).toEqual(expected);
    expect(await names("name:Edge -is:spell")).toEqual(excluded);
    expect(await names("name:Edge not:spell")).toEqual(excluded);
    expect(await names("name:Edge has:spell")).toEqual(expected);
  });

  it("combines a spell face with another filter and drops a missing printing", async () => {
    expect(await names("name:Edge is:spell t:land")).toEqual(["Edge Front", "Edge Third"]);
    expect(await names("name:Edge (is:spell or t:land)")).toEqual(
      [...expected, "Edge Back", "Edge Foreign", "Edge None", "Edge Upper"].sort(),
    );
    await markMissing(database, [syntheticId(500)]);
    expect(await names("name:Edge is:spell")).toEqual(
      expected.filter((name) => name !== "Edge Single"),
    );
    expect(await names("name:Edge -is:spell")).toEqual(excluded);
  });
});

describe("is:permanent", () => {
  it("finds cards with a permanent type on any face", async () => {
    // As on Scryfall: Valakut Awakening by its land back.
    expect(await names("is:permanent")).toEqual(PERMANENTS);
  });
});

describe("is:historic", () => {
  it("finds artifacts, legendaries and Sagas, on any face", async () => {
    // As on Scryfall; Westvale Abbey's back is legendary.
    expect(await names("is:historic")).toEqual(HISTORIC);
  });
});

describe("is:party", () => {
  it("finds creatures that are Clerics, Rogues, Warriors or Wizards, or changelings", async () => {
    // As on Scryfall: Kindred Rogues and changeling instants aren't.
    expect(await names("is:party")).toEqual(PARTY);
  });
});

describe("is:outlaw", () => {
  it("finds Assassins, Mercenaries, Pirates, Rogues and Warlocks, or changelings", async () => {
    // As on Scryfall, creature or not.
    expect(await names("is:outlaw")).toEqual(OUTLAWS);
  });
});

describe("negation and has:", () => {
  // As on Scryfall.
  it.each([
    ["spell", SPELLS],
    ["permanent", PERMANENTS],
    ["historic", HISTORIC],
    ["party", PARTY],
    ["outlaw", OUTLAWS],
  ])("finds every other card with -is:%s and not:, and the same with has:", async (word, found) => {
    expect(await names(`-is:${word}`), word).toEqual(others(EVERY_CARD, ...found));
    expect(await names(`not:${word}`), word).toEqual(others(EVERY_CARD, ...found));
    expect(await names(`has:${word}`), word).toEqual(found);
    expect(await names(`-not:${word}`), word).toEqual(found);
  });

  it("combines with other words", async () => {
    // As on Scryfall, where -is:spell -is:permanent finds conspiracies, stickers and
    // dungeons.
    const nonPermanents = ["Counterspell", "Nameless Inversion", "Notorious Throng"];
    expect(await names("is:spell -is:permanent")).toEqual(nonPermanents);
    expect(await names("-is:spell -is:permanent")).toEqual(["Atinlay Igpay", "Backup Plan"]);
    const outlaws = ["Fathom Fleet Captain", "Nameless Inversion", "Notorious Throng"];
    expect(await names("is:outlaw -is:party")).toEqual(outlaws);
  });
});
