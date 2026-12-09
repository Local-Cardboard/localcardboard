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
  ...["Ace, Fearless Rebel", ACORNELIA, "Agent of the Iron Throne", "Atraxa, Grand Unifier"],
  ...["Black Lotus", "Brisela, Voice of Nightmares", "Bruna, the Fading Light"],
  ...["Chakram Slinger", "Daretti, Scrap Savant", EDGAR, "Esika's Chariot", "Griselbrand"],
  ...["Grist, the Hunger Tide", "Grizzly Bears", JACE, LIGHT_PAWS, STICKFINGERS],
  ...["Pir, Imaginative Rascal", "Teferi, Hero of Dominaria", "The Eternity Elevator"],
  ...["The First Doctor", "Toothy, Imaginary Friend", "Wilson, Refined Grizzly"],
];

// Each word, with the cards it finds.
const COMMANDERS = [
  ...["Ace, Fearless Rebel", ACORNELIA, "Agent of the Iron Throne", "Atraxa, Grand Unifier"],
  ...["Bruna, the Fading Light", "Daretti, Scrap Savant", EDGAR, "Esika's Chariot"],
  ...["Grist, the Hunger Tide", JACE, LIGHT_PAWS, STICKFINGERS, "Pir, Imaginative Rascal"],
  ...["The First Doctor", "Toothy, Imaginary Friend", "Wilson, Refined Grizzly"],
];
const BRAWLERS = [
  ...["Atraxa, Grand Unifier", "Bruna, the Fading Light", "Esika's Chariot", "Griselbrand"],
  ...["Grist, the Hunger Tide", JACE, "Teferi, Hero of Dominaria"],
];
const DUEL_COMMANDERS = [
  ...["Ace, Fearless Rebel", "Atraxa, Grand Unifier", "Bruna, the Fading Light"],
  ...["Daretti, Scrap Savant", "Esika's Chariot", "Griselbrand", "Grist, the Hunger Tide"],
  ...[JACE, LIGHT_PAWS, "Pir, Imaginative Rascal", "The First Doctor"],
  ...["Toothy, Imaginary Friend", "Wilson, Refined Grizzly"],
];
const OATHBREAKERS = [
  "Daretti, Scrap Savant",
  "Grist, the Hunger Tide",
  "Teferi, Hero of Dominaria",
];
const PARTNERS = [
  ...["Ace, Fearless Rebel", "Agent of the Iron Throne", "Pir, Imaginative Rascal"],
  ...["The First Doctor", "Toothy, Imaginary Friend", "Wilson, Refined Grizzly"],
];

it("searches every fixture card", async () => {
  expect(await everyCard(EVERY_CARD.length)).toEqual(EVERY_CARD);
});

describe("is:commander", () => {
  it("finds the legendary creatures and Vehicles, Backgrounds and cards that say so", async () => {
    // As on Scryfall: Backgrounds, Vehicles and Spacecraft with power and toughness, and
    // planeswalkers that say "~ can be your commander" or are creatures off the
    // battlefield.
    expect(await names("is:commander")).toEqual(COMMANDERS);
  });

  it("reads the front face, and leaves out meld results", async () => {
    // As on Scryfall.
    const commanders = await names("is:commander");
    expect(commanders).toContain(JACE);
    expect(commanders).not.toContain("Brisela, Voice of Nightmares");
    expect(commanders).not.toContain("Teferi, Hero of Dominaria");
  });

  it("leaves out cards banned in Commander, but not those legal nowhere", async () => {
    // As on Scryfall.
    const commanders = await names("is:commander");
    expect(commanders).not.toContain("Griselbrand");
    expect(commanders).toContain(ACORNELIA);
  });
});

describe("is:brawler", () => {
  // As on Scryfall, where is:brawlcommander is is:brawler too.
  it("finds the legendary creatures, Vehicles and planeswalkers legal in Brawl", async () => {
    expect(await names("is:brawler")).toEqual(BRAWLERS);
    expect(await names("is:brawlcommander")).toEqual(BRAWLERS);
  });

  it("leaves out the cards banned as commander in Competitive Brawl", async () => {
    // As on Scryfall, though most of them are legal in Brawl.
    const legal = await names("f:brawl is:commander");
    expect(legal).toEqual(expect.arrayContaining([LIGHT_PAWS, STICKFINGERS]));
    const brawlers = await names("is:brawler");
    expect(brawlers).not.toContain(LIGHT_PAWS);
    expect(brawlers).not.toContain(STICKFINGERS);
  });
});

describe("is:duelcommander", () => {
  it("finds the cards that can lead a deck, but no Background, legal in Duel Commander", async () => {
    // As on Scryfall, cards banned in Commander and legal in Duel Commander among them.
    expect(await names("is:duelcommander")).toEqual(DUEL_COMMANDERS);
  });

  it("leaves out the cards banned as commander in Duel Commander", async () => {
    // As on Scryfall.
    const legal = await names("f:duel is:commander");
    expect(legal).toEqual(expect.arrayContaining([EDGAR, STICKFINGERS]));
    const duelCommanders = await names("is:duelcommander");
    expect(duelCommanders).not.toContain(EDGAR);
    expect(duelCommanders).not.toContain(STICKFINGERS);
  });
});

describe("is:oathbreaker", () => {
  it("finds the planeswalkers legal in Oathbreaker, by their front face", async () => {
    // As on Scryfall, not a card with a planeswalker back only, or a meld result.
    expect(await names("is:oathbreaker")).toEqual(OATHBREAKERS);
  });
});

describe("is:partner", () => {
  it("finds the legendary cards that pair with another commander", async () => {
    // As on Scryfall: not a card with Partner with that isn't legendary; every
    // Background, Doctor's companion and Time Lord Doctor.
    expect(await names("is:partner")).toEqual(PARTNERS);
  });
});

describe("has: and not:", () => {
  it("follow is:", async () => {
    // As on Scryfall.
    expect(await names("has:commander")).toEqual(COMMANDERS);
    expect(await names("not:commander")).toEqual(others(EVERY_CARD, ...COMMANDERS));
    expect(await names("not:brawler")).toEqual(others(EVERY_CARD, ...BRAWLERS));
    expect(await names("not:duelcommander")).toEqual(others(EVERY_CARD, ...DUEL_COMMANDERS));
    expect(await names("not:oathbreaker")).toEqual(others(EVERY_CARD, ...OATHBREAKERS));
    expect(await names("has:partner")).toEqual(PARTNERS);
    expect(await names("-is:partner")).toEqual(others(EVERY_CARD, ...PARTNERS));
  });
});
