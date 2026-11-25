import { describe, expect, it } from "vitest";
import {
  database,
  expectIgnored,
  find,
  names,
  placeAfter,
  printings,
  searchData,
} from "./search-data";
import {
  fixturePrinting,
  HAG,
  historyId,
  historyLines,
  historySetLines,
  LANDING,
  loadPrintings,
  loadSets,
  markMissing,
  planechaseLines,
  planechaseSetLines,
  SHIVAN,
  WHITEOUT,
} from "./search-fixtures";

// in: (#124), the cards that ever had a printing in a set, set type, game or rarity,
// found on every printing of the card (research note §2, "Printed in"). From the history
// fixtures (historyLines): Shivan Dragon has printings in lea, ced, cei, 5ed, 7ed, 8ed,
// drb (From the Vault), m15, slc, fdn (its one uncommon, on Arena) and sld; Legion's
// Landing in xln (on Arena) and pxtc (a promo set); Whiteout in ice (uncommon) and mb2
// (a masters set, common); Brine Hag in leg alone (uncommon, paper only).

searchData({ sets: historySetLines, printings: historyLines, control: HAG });

const EVERY_LANGUAGE = "it needs Scryfall's card file in every language, which we don't load";

describe("in: with a set", () => {
  it("finds every printing of a card printed in the set", async () => {
    // Scryfall: in:lea finds 289 cards, and !"Shivan Dragon" in:lea all 44 of its
    // printings (Nov 2, 2026).
    expect(await names("in:lea")).toEqual([SHIVAN]);
    expect(await printings("in:lea s:m15")).toEqual([`${SHIVAN} m15 281`]);
    expect(await printings("in:mb2 r:uncommon")).toEqual([`${WHITEOUT} ice 275`]);
  });

  it("takes the set's code whatever its capitals, or its whole name", async () => {
    // Scryfall: in:LEA and in:"Limited Edition Alpha" find in:lea's 289 cards, and
    // in:zendi nothing (Nov 2, 2026).
    expect(await names("in:LEA")).toEqual([SHIVAN]);
    expect(await names(`in:"Limited Edition Alpha"`)).toEqual([SHIVAN]);
  });

  it("finds the cards never printed there with a minus sign", async () => {
    expect(await names("-in:lea")).toEqual([HAG, LANDING, WHITEOUT]);
  });

  it("reads its value without underscores and hyphens, whatever it names", async () => {
    // Scryfall: t:dragon in:le_a gives in:lea's 2 cards, in:dragons_of_tarkir
    // in:dtk's 26, in:duel-deck in:dueldeck's 17, in:are_na in:arena's 222 and
    // in:my_thic in:mythic's 118, though r:my_thic and game:are_na are ignored as
    // unknown; and t:dragon i_n:lea and in:"le_a" give in:lea's 2 (Nov 23, 2026).
    expect(await names("in:le_a")).toEqual([SHIVAN]);
    expect(await names("in:L-E-A")).toEqual([SHIVAN]);
    expect(await names('in:"le_a"')).toEqual([SHIVAN]);
    expect(await names("in:limited_edition_alpha")).toEqual([SHIVAN]);
    expect(await names("in:from-the-vault")).toEqual([SHIVAN]);
    expect(await names("in:are_na")).toEqual(await names("in:arena"));
    expect(await names("in:un-common")).toEqual(await names("in:uncommon"));
    expect(await names("-in:le_a")).toEqual([HAG, LANDING, WHITEOUT]);
    expect(await names("i_n:lea")).toEqual([SHIVAN]);
    for (const text of ["in:le_a", "in:are_na", "in:un-common"]) {
      expect((await find(text)).warnings, text).toEqual([]);
    }
  });

  it("reads its value without a dot, a dash, a quote mark or a space in quotes (#608)", async () => {
    // Scryfall: t:dragon in:l.ea, in:"l e a", in:'l—ea' and in:“l ea” give in:lea's 2
    // cards, in:"dragons of tarkir" in:dtk's 26, in:"are na" in:arena's 222, in:"duel
    // deck" in:dueldeck's 17 and in:"m y t h i c" in:mythic's 118; in:l,ea and in:l:ea
    // find nothing (Nov 24, 2026).
    for (const text of [
      "in:l.ea",
      'in:"l e a"',
      "in:'l—ea'",
      "in:“l ea”",
      'in:"Limited Edition. Alpha"',
    ]) {
      expect(await names(text), text).toEqual([SHIVAN]);
    }
    expect(await names('in:"are na"')).toEqual(await names("in:arena"));
    expect(await names('in:"un common"')).toEqual(await names("in:uncommon"));
    expect(await names("-in:l.ea")).toEqual([HAG, LANDING, WHITEOUT]);
    expect((await find('in:"l e a"')).warnings).toEqual([]);
    await expectIgnored("in:l,ea", `in: "l,ea" isn't a set, set type, game, rarity or language`);
  });

  it("keeps a comma after a set's nickname or name (#635)", async () => {
    // Scryfall: t:dragon in:alpha, and in:dtk, find nothing, and in:"Warhammer 40,000
    // Commander" too, where s:alpha, finds lea's 289 cards (Nov 24, 2026). Ours ignores
    // them with a warning, as any in: value naming no set (docs/agents/search-words.md).
    const reason = (value: string) =>
      `in: "${value}" isn't a set, set type, game, rarity or language`;
    await expectIgnored("in:alpha,", reason("alpha,"));
    await expectIgnored('in:"Limited Edition Alpha,"', reason("Limited Edition Alpha,"));
  });

  it("takes Scryfall's set nicknames and a set's squashed name, as s: does (#167)", async () => {
    // Scryfall: in:alpha, in:a and in:"limited edition alpha" find in:lea's 289 cards,
    // in:fe in:fem's 102, and in:timespiral in:tsp's 286 (Nov 3, 2026).
    for (const text of ["in:alpha", "in:A", "in:limitededitionalpha", "in:fifth"]) {
      expect(await names(text), text).toEqual([SHIVAN]);
      expect((await find(text)).warnings, text).toEqual([]);
    }
  });

  it("leaves out missing printings", async () => {
    // A printing Scryfall no longer lists isn't searched (decision 77), so it isn't in
    // the card's history either (#123).
    await markMissing(database, [historyId("lea", "174")]);
    expect(await names("in:lea")).toEqual([]);
  });
});

describe("in: with a set type", () => {
  it("finds the cards printed in a set of that type", async () => {
    // Scryfall: in:masters finds 9,254 cards, and in:duel_deck and in:dueldeck the
    // same 1,307 (Nov 2, 2026).
    expect(await names("in:masters")).toEqual([WHITEOUT]);
    expect(await printings("in:masters s:ice")).toEqual([`${WHITEOUT} ice 275`]);
    expect(await names("in:from_the_vault")).toEqual([SHIVAN]);
    expect(await names("in:fromthevault")).toEqual([SHIVAN]);
    expect(await names("in:Promo")).toEqual([LANDING]);
    expect(await names("-in:expansion")).toEqual([SHIVAN]);
  });
});

describe("in: with a set named like a set type", () => {
  it("reads the set, not the set type", async () => {
    // Scryfall: in:planechase finds in:hop's 146 cards, not st:planechase's 274, and
    // in:archenemy in:arc's 141, not st:archenemy's 234 (Nov 2, 2026). Those are the
    // only sets named like another in: value, on Scryfall's set list too.
    await loadSets(database, planechaseSetLines);
    await loadPrintings(database, planechaseLines);
    expect(await names("in:planechase")).toEqual(["Rotting Rats"]);
    expect(await names("in:Planechase")).toEqual(["Rotting Rats"]);
    expect(await names("st:planechase")).toEqual(["Indrik Umbra", "Rotting Rats"]);
  });
});

describe("in: with a game", () => {
  it("finds the cards with a printing in that game", async () => {
    // Scryfall: in:paper finds every paper card, in:mtgo 31,357 and in:arena 15,723;
    // -in:paper nothing (Nov 2, 2026).
    expect(await names("in:arena")).toEqual([LANDING, SHIVAN]);
    expect(await printings("in:arena s:lea")).toEqual([`${SHIVAN} lea 174`]);
    expect(await names("-in:arena")).toEqual([HAG, WHITEOUT]);
    expect(await names("in:mtgo")).toEqual([LANDING, SHIVAN, WHITEOUT]);
    expect(await names("-in:mtgo")).toEqual([HAG]);
    expect(await names("in:Paper")).toEqual([HAG, LANDING, SHIVAN, WHITEOUT]);
    expect(await names("-in:paper")).toEqual([]);
  });
});

describe("in: with a rarity", () => {
  it("finds the cards ever printed at that rarity", async () => {
    // Scryfall: in:rare finds 10,814 cards, in:RARE the same, and in:rare -r:rare
    // 1,312 (Nov 2, 2026).
    expect(await names("in:uncommon")).toEqual([HAG, SHIVAN, WHITEOUT]);
    expect(await printings("in:uncommon s:lea")).toEqual([`${SHIVAN} lea 174`]);
    expect(await names("in:common")).toEqual([WHITEOUT]);
    expect(await names("in:RARE")).toEqual([LANDING, SHIVAN]);
    expect(await names("-in:rare")).toEqual([HAG, WHITEOUT]);
  });

  it("leaves out promo, masterpiece, From the Vault, memorabilia and Secret Lair Drop printings", async () => {
    // Scryfall: !"Abrade" in:rare, its rare printings all in sld, finds nothing, nor
    // do !"Access Tunnel" (pw26, a promo set), !"Power Depot" (eos, masterpiece),
    // !"Dragon Whelp" (drb, From the Vault) and !"Dark Banishing" (olep, memorabilia);
    // while !"Beta Ray Bill" (slc), !"Eternity Vessel" (slz) and !"Bull Elephant"
    // (mgb), box sets too, are found (Nov 2, 2026).
    const kept = ["ced 175", "cei 175", "drb 13", "slc 1993", "sld 2759", "sld 7180"];
    const shivanRares = historyLines
      .map(fixturePrinting)
      .filter((printing) => printing.name === SHIVAN && printing.set !== "fdn")
      .filter((printing) => !kept.includes(`${printing.set} ${printing.collector_number}`));
    await markMissing(database, [
      ...shivanRares.map((printing) => printing.id),
      historyId("xln", "22"),
    ]);
    expect(await names("in:rare")).toEqual([SHIVAN]);
    await markMissing(database, [historyId("slc", "1993")]);
    expect(await names("in:rare")).toEqual([]);
    // Their sets and set types still count.
    expect(await names("in:sld")).toEqual([SHIVAN]);
    expect(await names("in:promo")).toEqual([LANDING]);
  });
});

describe("in: with anything else", () => {
  it("ignores a language, as we load no card file in every language", async () => {
    // Scryfall: in:ru finds 15,965 cards (Nov 2, 2026).
    for (const text of ["in:ru", "in:japanese"]) {
      const result = await find(`!"${HAG}" ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual([HAG]);
      const span = placeAfter(`!"${HAG}" `, text);
      expect(result.warnings, text).toEqual([
        { text, kind: "no-data", reason: EVERY_LANGUAGE, span },
      ]);
    }
  });

  it("ignores a value naming no set, set type, game or rarity", async () => {
    // Scryfall finds nothing for in:zzz, and for a rarity's letter (in:r, in:m), with
    // no warning: t:pest or in:zzz finds the 8 Pests (Nov 2, 2026).
    const reason = (value: string) =>
      `in: "${value}" isn't a set, set type, game, rarity or language`;
    await expectIgnored("in:zzz", reason("zzz"));
    await expectIgnored("in:r", reason("r"));
    await expectIgnored("in:zendi", reason("zendi"));
    // Not one of Scryfall's set nicknames: s:alph and s:4th find nothing (Nov 3, 2026).
    await expectIgnored("in:alph", reason("alph"));
    await expectIgnored("in:4th", reason("4th"));
  });

  it("ignores a comparison other than : and =, and a pattern", async () => {
    // Scryfall: in=lea is in:lea; in!=lea finds nothing; in>rare and in<rare find 1
    // card, Shinra Reinforcements, read as the name word inrare; in:/lea/ is ignored
    // ("Unknown regular expression keyword “in”"; Nov 2, 2026).
    expect(await names("in=lea")).toEqual([SHIVAN]);
    await expectIgnored("in!=lea", `in: takes only ":", "="`);
    await expectIgnored("in>rare", `in: takes only ":", "="`);
    await expectIgnored("in:/lea/", "in: takes no pattern");
  });
});
