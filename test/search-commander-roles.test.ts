import { describe, expect, it } from "vitest";
import { everyCard, names, others, searchData } from "./search-data";
import { commanderRoleLines } from "./search-fixtures";

// The commander-role nicknames (#130, part of #44): rules written from card fields
// (decision 64), as Scryfall was measured to apply them (research note §2, "Commander
// roles"). Each expected list is worked out by hand from the fixture printings' type
// lines, rules text, keywords and legalities (commanderRoleLines).

searchData({ printings: commanderRoleLines, control: "Grizzly Bears" });

const ACORNELIA = "Acornelia, Fashionable Filcher";
const JACE = "Jace, Vryn's Prodigy // Jace, Telepath Unbound";
// Banned as commander, which the card data gives as restricted: in Duel Commander
// (Edgar Markov), in Competitive Brawl (Light-Paws, Emperor's Voice), and in both (Old
// Stickfingers).
const EDGAR = "Edgar Markov";
const LIGHT_PAWS = "Light-Paws, Emperor's Voice";
const STICKFINGERS = "Old Stickfingers";
const EVERY_CARD = [
  "Ace, Fearless Rebel",
  ACORNELIA,
  "Agent of the Iron Throne",
  "Atraxa, Grand Unifier",
  "Black Lotus",
  "Brisela, Voice of Nightmares",
  "Bruna, the Fading Light",
  "Chakram Slinger",
  "Daretti, Scrap Savant",
  EDGAR,
  "Esika's Chariot",
  "Griselbrand",
  "Grist, the Hunger Tide",
  "Grizzly Bears",
  JACE,
  LIGHT_PAWS,
  STICKFINGERS,
  "Pir, Imaginative Rascal",
  "Teferi, Hero of Dominaria",
  "The Eternity Elevator",
  "The First Doctor",
  "Toothy, Imaginary Friend",
  "Wilson, Refined Grizzly",
];

// Each word, with the cards it finds.
const COMMANDERS = [
  "Ace, Fearless Rebel",
  ACORNELIA,
  "Agent of the Iron Throne",
  "Atraxa, Grand Unifier",
  "Bruna, the Fading Light",
  "Daretti, Scrap Savant",
  EDGAR,
  "Esika's Chariot",
  "Grist, the Hunger Tide",
  JACE,
  LIGHT_PAWS,
  STICKFINGERS,
  "Pir, Imaginative Rascal",
  "The First Doctor",
  "Toothy, Imaginary Friend",
  "Wilson, Refined Grizzly",
];
const BRAWLERS = [
  "Atraxa, Grand Unifier",
  "Bruna, the Fading Light",
  "Esika's Chariot",
  "Griselbrand",
  "Grist, the Hunger Tide",
  JACE,
  "Teferi, Hero of Dominaria",
];
const DUEL_COMMANDERS = [
  "Ace, Fearless Rebel",
  "Atraxa, Grand Unifier",
  "Bruna, the Fading Light",
  "Daretti, Scrap Savant",
  "Esika's Chariot",
  "Griselbrand",
  "Grist, the Hunger Tide",
  JACE,
  LIGHT_PAWS,
  "Pir, Imaginative Rascal",
  "The First Doctor",
  "Toothy, Imaginary Friend",
  "Wilson, Refined Grizzly",
];
const OATHBREAKERS = [
  "Daretti, Scrap Savant",
  "Grist, the Hunger Tide",
  "Teferi, Hero of Dominaria",
];
const PARTNERS = [
  "Ace, Fearless Rebel",
  "Agent of the Iron Throne",
  "Pir, Imaginative Rascal",
  "The First Doctor",
  "Toothy, Imaginary Friend",
  "Wilson, Refined Grizzly",
];

it("searches every fixture card", async () => {
  expect(await everyCard(EVERY_CARD.length)).toEqual(EVERY_CARD);
});

describe("is:commander", () => {
  it("finds the legendary creatures and Vehicles, Backgrounds and cards that say so", async () => {
    // Scryfall: is:commander -t:legendary finds nothing; is:commander -t:creature finds
    // Backgrounds (Agent of the Iron Throne), Vehicles and Spacecraft with power and
    // toughness (Esika's Chariot; not The Eternity Elevator or Deep Space 9), and
    // planeswalkers that say "~ can be your commander" (Daretti, Scrap Savant) or are
    // creatures off the battlefield (Grist, the Hunger Tide); o:"can be your commander"
    // -is:commander and t:background -is:commander find nothing (Nov 2, 2026).
    expect(await names("is:commander")).toEqual(COMMANDERS);
  });

  it("reads the front face, and leaves out meld results", async () => {
    // Scryfall: t:legendary t:creature -is:commander gives 42 cards, flip and
    // transforming cards whose front isn't a legendary creature and meld results
    // (Brisela, Voice of Nightmares), besides the banned ones (Nov 2, 2026).
    expect(await names("is:commander")).toContain(JACE);
    expect(await names("is:commander")).not.toContain("Brisela, Voice of Nightmares");
    expect(await names("is:commander")).not.toContain("Teferi, Hero of Dominaria");
  });

  it("leaves out cards banned in Commander, but not those legal nowhere", async () => {
    // Scryfall: is:commander banned:commander finds nothing, and t:legendary t:creature
    // banned:commander gives the 8 cards (Griselbrand among them) that t:legendary
    // t:creature -is:commander -f:commander does; is:commander -f:commander gives 312
    // cards, Acornelia, Fashionable Filcher among them (Nov 2, 2026).
    expect(await names("is:commander")).not.toContain("Griselbrand");
    expect(await names("is:commander")).toContain(ACORNELIA);
  });
});

describe("is:brawler", () => {
  it("finds the legendary creatures, Vehicles and planeswalkers legal in Brawl", async () => {
    // Scryfall: is:brawler -f:brawl and is:brawler t:background find nothing;
    // is:brawler -is:commander gives 228 cards, all planeswalkers (Nov 2, 2026).
    expect(await names("is:brawler")).toEqual(BRAWLERS);
  });

  it("is also is:brawlcommander", async () => {
    // Scryfall: is:brawlcommander gives is:brawler's 2,306 cards (Nov 2, 2026).
    expect(await names("is:brawlcommander")).toEqual(BRAWLERS);
  });

  it("leaves out the cards banned as commander in Competitive Brawl", async () => {
    // Scryfall: restricted:competitivebrawl gives the 11 paper cards on Wizards' list of
    // those banned as commander there, and restricted:competitivebrawl is:brawler finds
    // nothing, though 9 of them are legal in Brawl (Nov 3, 2026).
    expect(await names("f:brawl is:commander")).toEqual(
      expect.arrayContaining([LIGHT_PAWS, STICKFINGERS]),
    );
    expect(await names("is:brawler")).not.toContain(LIGHT_PAWS);
    expect(await names("is:brawler")).not.toContain(STICKFINGERS);
  });
});

describe("is:duelcommander", () => {
  it("finds the cards that can lead a deck, but no Background, legal in Duel Commander", async () => {
    // Scryfall: is:duelcommander -f:duel finds nothing; is:duelcommander t:background
    // finds Faceless One alone, a creature; is:duelcommander -is:commander gives the 7
    // cards banned in Commander and legal in Duel Commander, Griselbrand among them (Nov
    // 2, 2026).
    expect(await names("is:duelcommander")).toEqual(DUEL_COMMANDERS);
  });

  it("leaves out the cards banned as commander in Duel Commander", async () => {
    // Scryfall: restricted:duel gives the 27 cards on Duel Commander's list of those
    // banned as commander, and restricted:duel is:duelcommander finds nothing (Nov 3,
    // 2026).
    expect(await names("f:duel is:commander")).toEqual(
      expect.arrayContaining([EDGAR, STICKFINGERS]),
    );
    expect(await names("is:duelcommander")).not.toContain(EDGAR);
    expect(await names("is:duelcommander")).not.toContain(STICKFINGERS);
  });
});

describe("is:oathbreaker", () => {
  it("finds the planeswalkers legal in Oathbreaker, by their front face", async () => {
    // Scryfall: is:oathbreaker -t:planeswalker and is:oathbreaker -f:oathbreaker find
    // nothing; f:oathbreaker t:planeswalker -is:oathbreaker gives 15 cards, those with a
    // planeswalker back only (Jace, Vryn's Prodigy) and a meld result (Nov 2, 2026).
    expect(await names("is:oathbreaker")).toEqual(OATHBREAKERS);
  });
});

describe("is:partner", () => {
  it("finds the legendary cards that pair with another commander", async () => {
    // Scryfall: is:partner -kw:partner -kw:"choose a background" -t:background
    // -kw:"doctor's companion" -t:doctor finds nothing; kw:partner -is:partner gives the
    // 10 cards with Partner with that aren't legendary (Chakram Slinger); every
    // t:background, Doctor's companion and Time Lord Doctor is one (Nov 2, 2026).
    expect(await names("is:partner")).toEqual(PARTNERS);
  });
});

describe("has: and not:", () => {
  it("follow is:", async () => {
    // Scryfall: has:commander gives is:commander's 3,809 cards, and not:commander
    // -is:commander's 29,548 (Nov 2, 2026).
    expect(await names("has:commander")).toEqual(COMMANDERS);
    expect(await names("not:commander")).toEqual(others(EVERY_CARD, ...COMMANDERS));
    expect(await names("not:brawler")).toEqual(others(EVERY_CARD, ...BRAWLERS));
    expect(await names("not:duelcommander")).toEqual(others(EVERY_CARD, ...DUEL_COMMANDERS));
    expect(await names("not:oathbreaker")).toEqual(others(EVERY_CARD, ...OATHBREAKERS));
    expect(await names("has:partner")).toEqual(PARTNERS);
    expect(await names("-is:partner")).toEqual(others(EVERY_CARD, ...PARTNERS));
  });
});
