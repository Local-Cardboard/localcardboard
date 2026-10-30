import { describe, expect, it } from "vitest";
import { namesWithExtras as names, searchData } from "./search-data";
import { statManaRuleLines } from "./search-fixtures";

// The is: words that read a card's stats and mana symbols (#88, part of #43), as
// Scryfall was measured to apply them (research note §2, "Bears, vanilla, hybrid and
// Phyrexian"). Each expected list is worked out by hand from the fixture printings'
// power, toughness, mana value, costs and rules text (statManaRuleLines).

searchData({ printings: statManaRuleLines, control: "Serra Angel" });
// Each search here shows the extras too (#98): the expected lists count tokens and the like.

const AETHERBLADE = "Aetherblade Agent // Gitaxian Mindstinger";
const ASSURE = "Assure // Assemble";
const BELUNA = "Beluna's Gatekeeper // Entry Denied";
const BLOODSOAKED = "Bloodsoaked Insight // Sanguine Morass";
const CHOSEN = "Chosen of Markov // Markov's Servant";
const ERA = "Era of Enlightenment // Hand of Enlightenment";
const GREMLIN = "Gremlin // Energy Reserve";
const HALLWAY = "Hallway Heckler // Vicious Verse";
const HINTERLAND = "Hinterland Logger // Timber Shredder";
const JUSHI = "Jushi Apprentice // Tomoya the Revealer";
const PLARGG = "Plargg, Dean of Chaos // Augusta, Dean of Order";
const SAPROLING = "Saproling // Elf Knight";
const EVERY_CARD = [
  AETHERBLADE,
  "Agrus Kos, Eternal Soldier",
  ASSURE,
  BELUNA,
  "Birthing Pod",
  BLOODSOAKED,
  CHOSEN,
  "Dismember",
  "Dryad Arbor",
  ERA,
  "Gray Ogre",
  GREMLIN,
  "Grizzly Bears",
  HALLWAY,
  "High-Speed Hoverbike",
  HINTERLAND,
  "Icehide Golem",
  JUSHI,
  "Kitchen Finks",
  PLARGG,
  SAPROLING,
  "Season of Gathering",
  "Serra Angel",
  "Spectral Procession",
  "Tamiyo, Compleated Sage",
];
const others = (...left: string[]) => EVERY_CARD.filter((name) => !left.includes(name));

// Each word, with the cards it finds.
const BEARS = ["Grizzly Bears", "High-Speed Hoverbike", PLARGG];
const VANILLA = [BELUNA, "Gray Ogre", GREMLIN, "Grizzly Bears", "Icehide Golem", SAPROLING];
const HYBRID = [
  ASSURE,
  BLOODSOAKED,
  "Kitchen Finks",
  "Spectral Procession",
  "Tamiyo, Compleated Sage",
];
const PHYREXIAN = [AETHERBLADE, "Birthing Pod", "Dismember", "Tamiyo, Compleated Sage"];

describe("is:bear", () => {
  it("finds a 2/2 with mana value 2, creature or not, by its front face", async () => {
    // Scryfall: is:bear -(pow=2 tou=2 mv=2) finds nothing; is:bear -t:creature finds 5
    // Vehicles and Spacecraft (High-Speed Hoverbike); !"Era of Enlightenment" is:bear
    // nothing, a Saga for two whose back is a 2/2, and t:creature pow=2 tou=2 mv=2
    // -is:bear 14 two-faced cards whose 2 and 2 are on different faces (Hinterland
    // Logger) or the back (Oct 30, 2026).
    expect(await names("is:bear")).toEqual(BEARS);
  });
});

describe("is:vanilla", () => {
  it("finds a creature whose front face has no rules text but reminder text, but no land", async () => {
    // Scryfall: !"Icehide Golem" is:vanilla finds it, whose text is only reminder text;
    // !"Dryad Arbor" is:vanilla nothing; is:vanilla -t:creature and is:vanilla t:land
    // nothing (Oct 30, 2026).
    expect(await names("is:vanilla")).toEqual(VANILLA);
  });

  it("reads the front face's text alone", async () => {
    // Scryfall, with extras: is:vanilla o:/./ gives 12 Adventure creatures (Beluna's
    // Gatekeeper); is:vanilla is:dfc gives 18 two-faced tokens, among them Saproling //
    // Elf Knight, whose back has vigilance, and Gremlin // Energy Reserve, whose back
    // has reminder text alone; none of them is a card whose front has text and whose
    // back is a vanilla creature (Chosen of Markov // Markov's Servant) (Oct 30, 2026).
    expect(await names("is:vanilla o:/./")).toEqual([BELUNA, SAPROLING]);
    expect(await names("is:vanilla fo:/./")).toEqual([BELUNA, GREMLIN, "Icehide Golem", SAPROLING]);
    expect(await names("is:vanilla")).not.toContain(CHOSEN);
  });
});

describe("is:hybrid", () => {
  it("finds hybrid symbols in the front face's mana cost", async () => {
    // Scryfall: m:{2/w} -is:hybrid finds nothing; is:hybrid is:phyrexian gives 4 cards,
    // Tamiyo, Compleated Sage ({G/U/P}) among them; is:hybrid is:split 25 and is:hybrid
    // is:dfc 11, Bloodsoaked Insight among them (Oct 30, 2026).
    expect(await names("is:hybrid")).toEqual(HYBRID);
  });

  it("reads neither rules text nor a prepare card's second face", async () => {
    // Scryfall: o:/\smh/ -is:hybrid gives 110 cards (Agrus Kos, Eternal Soldier), and
    // !"Hallway Heckler" is:hybrid nothing, though !"Hallway Heckler" m:{b/r} finds it
    // (Oct 30, 2026).
    expect(await names("is:hybrid")).not.toContain("Agrus Kos, Eternal Soldier");
    expect(await names("is:hybrid")).not.toContain(HALLWAY);
  });

  it("answers to splitmana too", async () => {
    // Scryfall: is:splitmana gives the 624 cards is:hybrid does (Oct 30, 2026).
    expect(await names("is:splitmana")).toEqual(HYBRID);
  });
});

describe("is:phyrexian", () => {
  it("finds Phyrexian symbols in the mana cost or the rules text", async () => {
    // Scryfall: is:phyrexian gives 73 cards, 42 with o:/\smp/ (Aetherblade Agent, whose
    // only one is in an ability) and 31 without (Dismember); fo:/\smp/ -is:phyrexian
    // nothing (Oct 30, 2026).
    expect(await names("is:phyrexian")).toEqual(PHYREXIAN);
  });

  it("leaves out the paw print {P}, and answers to phyrexia too", async () => {
    // Scryfall: !"Season of Gathering" is:phyrexian finds nothing; is:phyrexia gives the
    // 73 cards is:phyrexian does (Oct 30, 2026).
    expect(await names("is:phyrexian")).not.toContain("Season of Gathering");
    expect(await names("is:phyrexia")).toEqual(PHYREXIAN);
  });
});

describe("negation and has:", () => {
  const words: [string, string[]][] = [
    ["bear", BEARS],
    ["vanilla", VANILLA],
    ["hybrid", HYBRID],
    ["phyrexian", PHYREXIAN],
  ];

  it("finds every other card with -is:x and not:x, and the same with has:x", async () => {
    // Scryfall: -is:bear and not:bear give the same 32,973 cards, has:bear what is:bear
    // does; not:hybrid and not:phyrexian likewise (Oct 30, 2026).
    for (const [word, found] of words) {
      expect(await names(`-is:${word}`), word).toEqual(others(...found));
      expect(await names(`not:${word}`), word).toEqual(others(...found));
      expect(await names(`has:${word}`), word).toEqual(found);
      expect(await names(`-not:${word}`), word).toEqual(found);
    }
  });

  it("combines with other words", async () => {
    // Scryfall: is:hybrid is:phyrexian gives 4 cards (Oct 30, 2026).
    expect(await names("is:hybrid is:phyrexian")).toEqual(["Tamiyo, Compleated Sage"]);
    expect(await names("is:bear is:vanilla")).toEqual(["Grizzly Bears"]);
  });
});
