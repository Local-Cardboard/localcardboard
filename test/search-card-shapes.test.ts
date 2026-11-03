import { describe, expect, it } from "vitest";
import { everyCard, names, namesWithExtras, others, searchData } from "./search-data";
import { cardShapeLines } from "./search-fixtures";

// The card-shape nicknames (#131, part of #44): rules written from card fields
// (decision 64), as Scryfall was measured to apply them (research note §2, "Card
// shapes"). Each expected list is worked out by hand from the fixture printings' rules
// text and keywords (cardShapeLines).

searchData({ printings: cardShapeLines, control: "Grizzly Bears" });

const YUE = "Yue, the Moon Spirit";
const EVERY_CARD = [
  "Abbey Gargoyles",
  "Abzan Charm",
  "Accomplished Automaton",
  "Ace, Fearless Rebel",
  "Arcbound Worker",
  "Bayou Dragonfly",
  "Black Knight",
  "Blackmail",
  "Bloodbraid Challenger",
  "Boros Recruit",
  "Djinn of Fool's Fall",
  "Final Showdown",
  "Geyser Leaper",
  "Grizzly Bears",
  "Igneous Pouncer",
  "Lurrus of the Dream-Den",
  "Mulldrifter",
  "Season of Gathering",
  YUE,
];

// Each word, with the cards it finds.
const FRENCH_VANILLA = ["Abbey Gargoyles", "Bloodbraid Challenger", "Igneous Pouncer"];
const MODAL = ["Abzan Charm", "Final Showdown", "Season of Gathering"];
const ETB = ["Accomplished Automaton", "Arcbound Worker", "Mulldrifter"];
const COMPANION = ["Lurrus of the Dream-Den"];

it("searches every fixture card", async () => {
  expect(await everyCard(EVERY_CARD.length)).toEqual(EVERY_CARD);
});

describe("is:frenchvanilla", () => {
  it("finds the creatures whose every line starts with a keyword ability", async () => {
    // Scryfall: is:frenchvanilla gives 1,089 cards, among them Abbey Gargoyles ("Flying,
    // protection from red"), Igneous Pouncer ("Swampcycling {2}, mountaincycling {2}")
    // and Bloodbraid Challenger ("Escape—{3}{R}{G}, Exile three other cards …");
    // is:frenchvanilla -t:creature and is:frenchvanilla t:land find nothing, and
    // is:frenchvanilla -is:vanilla gives all 1,089 (Nov 2, 2026).
    expect(await names("is:frenchvanilla")).toEqual(FRENCH_VANILLA);
  });

  it("leaves out a line that goes on in another way after its keyword", async () => {
    // Scryfall leaves out Black Knight ("Protection from white" on its own line), Arcbound
    // Worker ("Modular 1"), Bayou Dragonfly ("Flying; swampwalk"), Boros Recruit (a line
    // of hybrid reminder text), Geyser Leaper ("Waterbend {4}: …"), Yue ("Waterbend {5},
    // {T}: …"), Djinn of Fool's Fall ("Plot {3}{U}") and Mulldrifter (Nov 2, 2026).
    const found = await names("is:frenchvanilla");
    for (const card of [
      "Black Knight",
      "Arcbound Worker",
      "Bayou Dragonfly",
      "Boros Recruit",
      "Geyser Leaper",
      YUE,
      "Djinn of Fool's Fall",
      "Mulldrifter",
      "Grizzly Bears",
    ]) {
      expect(found).not.toContain(card);
    }
  });
});

describe("is:frenchvanilla on a double-faced token", () => {
  it("passes over a later face with no rules text, but not a front face", async () => {
    // Scryfall, with extras: is:frenchvanilla t:token gives 272 cards, Soldier // Soldier
    // (tgk1 2: Lifelink, then a face with none) among them, but not Goblin // Soldier
    // (tgk1 4: a face with none, then Lifelink) (Nov 2, 2026).
    expect(await namesWithExtras("is:frenchvanilla")).toEqual([
      ...FRENCH_VANILLA,
      "Soldier // Soldier",
    ]);
  });
});

describe("is:modal", () => {
  it("finds the cards with modes: bullets, Spree's + costs and paw prints", async () => {
    // Scryfall: is:modal gives 820 cards, every one with a line starting "•", "+ {" or
    // "{P} —"; o:"choose one" -is:modal gives 48 cards that choose one of some cards,
    // such as Blackmail; kw:spree -is:modal finds nothing (Nov 2, 2026).
    expect(await names("is:modal")).toEqual(MODAL);
  });
});

describe("is:etb", () => {
  it("finds the cards whose rules text, reminder text included, says enters", async () => {
    // Scryfall: is:etb -fo:"enters" and not:etb fo:"enters" find nothing; is:etb
    // -o:"enters" gives 641 cards with enters in reminder text alone, such as
    // Accomplished Automaton (Nov 2, 2026).
    expect(await names("is:etb")).toEqual(ETB);
  });
});

describe("is:companion", () => {
  it("finds the cards with the Companion keyword, not Doctor's companion", async () => {
    // Scryfall: is:companion gives kw:companion's 10 cards, and each without the other
    // none (Nov 2, 2026).
    expect(await names("is:companion")).toEqual(COMPANION);
  });
});

describe("has: and not:", () => {
  it("follow is:", async () => {
    // Scryfall: has:companion gives is:companion's 10 cards, and not:modal every card
    // but is:modal's 820 (Nov 2, 2026).
    expect(await names("has:frenchvanilla")).toEqual(FRENCH_VANILLA);
    expect(await names("not:frenchvanilla")).toEqual(others(EVERY_CARD, ...FRENCH_VANILLA));
    expect(await names("has:modal")).toEqual(MODAL);
    expect(await names("not:modal")).toEqual(others(EVERY_CARD, ...MODAL));
    expect(await names("has:etb")).toEqual(ETB);
    expect(await names("-is:etb")).toEqual(others(EVERY_CARD, ...ETB));
    expect(await names("has:companion")).toEqual(COMPANION);
    expect(await names("not:companion")).toEqual(others(EVERY_CARD, ...COMPANION));
  });
});
