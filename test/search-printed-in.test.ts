import { describe, expect, it } from "vitest";
import {
  database,
  expectIgnored,
  expectNames,
  expectNameSearch,
  find,
  names,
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
const reason = (value: string) => `in: "${value}" isn't a set, set type, game, rarity or language`;

// Each search finds the cards with no warning.
async function expectQuiet(texts: string[], expected: string[]) {
  for (const text of texts) {
    expect(await names(text), text).toEqual(expected);
    expect((await find(text)).warnings, text).toEqual([]);
  }
}

describe("in: with a set", () => {
  it("finds every printing of a card printed in the set", async () => {
    expect(await names("in:lea")).toEqual([SHIVAN]);
    expect(await printings("in:lea s:m15")).toEqual([`${SHIVAN} m15 281`]);
    expect(await printings("in:mb2 r:uncommon")).toEqual([`${WHITEOUT} ice 275`]);
  });

  it("takes the set's code whatever its capitals, or its whole name", async () => {
    await expectNames(["in:LEA", `in:"Limited Edition Alpha"`], [SHIVAN]);
  });

  it("finds the cards never printed there with a minus sign", async () => {
    expect(await names("-in:lea")).toEqual([HAG, LANDING, WHITEOUT]);
  });

  // As on Scryfall, though r:my_thic and game:are_na are ignored there as unknown.
  it("reads its value without underscores and hyphens, whatever it names", async () => {
    await expectNames(
      [
        ...["in:le_a", "in:L-E-A", 'in:"le_a"', "in:limited_edition_alpha", "in:from-the-vault"],
        ...["i_n:lea"],
      ],
      [SHIVAN],
    );
    expect(await names("in:are_na")).toEqual(await names("in:arena"));
    expect(await names("in:un-common")).toEqual(await names("in:uncommon"));
    expect(await names("-in:le_a")).toEqual([HAG, LANDING, WHITEOUT]);
    for (const text of ["in:le_a", "in:are_na", "in:un-common"]) {
      expect((await find(text)).warnings, text).toEqual([]);
    }
  });

  it("reads its value without a dot, a dash, a quote mark or a space in quotes (#608)", async () => {
    await expectNames(
      ["in:l.ea", 'in:"l e a"', "in:'l—ea'", "in:“l ea”", 'in:"Limited Edition. Alpha"'],
      [SHIVAN],
    );
    expect(await names('in:"are na"')).toEqual(await names("in:arena"));
    expect(await names('in:"un common"')).toEqual(await names("in:uncommon"));
    expect(await names("-in:l.ea")).toEqual([HAG, LANDING, WHITEOUT]);
    expect((await find('in:"l e a"')).warnings).toEqual([]);
    await expectIgnored("in:l,ea", reason("l,ea"));
  });

  // Scryfall finds nothing for these. Ours ignores them with a warning, as any in: value
  // naming no set (docs/agents/search-words.md).
  it("keeps a comma after a set's nickname or name (#635)", async () => {
    await expectIgnored("in:alpha,", reason("alpha,"));
    await expectIgnored('in:"Limited Edition Alpha,"', reason("Limited Edition Alpha,"));
  });

  it("takes Scryfall's set nicknames and a set's squashed name, as s: does (#167)", async () => {
    await expectQuiet(["in:alpha", "in:A", "in:limitededitionalpha", "in:fifth"], [SHIVAN]);
  });

  // A printing Scryfall no longer lists isn't searched (decision 33), so it isn't in the
  // card's history either (#123).
  it("leaves out missing printings", async () => {
    await markMissing(database, [historyId("lea", "174")]);
    expect(await names("in:lea")).toEqual([]);
  });
});

describe("in: with a set type", () => {
  it("finds the cards printed in a set of that type", async () => {
    expect(await names("in:masters")).toEqual([WHITEOUT]);
    expect(await printings("in:masters s:ice")).toEqual([`${WHITEOUT} ice 275`]);
    await expectNames(["in:from_the_vault", "in:fromthevault"], [SHIVAN]);
    expect(await names("in:Promo")).toEqual([LANDING]);
    expect(await names("-in:expansion")).toEqual([SHIVAN]);
  });
});

describe("in: with a set named like a set type", () => {
  // As on Scryfall, where planechase and archenemy are the only sets named like another
  // in: value.
  it("reads the set, not the set type", async () => {
    await loadSets(database, planechaseSetLines);
    await loadPrintings(database, planechaseLines);
    await expectNames(["in:planechase", "in:Planechase"], ["Rotting Rats"]);
    expect(await names("st:planechase")).toEqual(["Indrik Umbra", "Rotting Rats"]);
  });
});

describe("in: with a game", () => {
  it("finds the cards with a printing in that game", async () => {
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
    expect(await names("in:uncommon")).toEqual([HAG, SHIVAN, WHITEOUT]);
    expect(await printings("in:uncommon s:lea")).toEqual([`${SHIVAN} lea 174`]);
    expect(await names("in:common")).toEqual([WHITEOUT]);
    expect(await names("in:RARE")).toEqual([LANDING, SHIVAN]);
    expect(await names("-in:rare")).toEqual([HAG, WHITEOUT]);
  });

  // As on Scryfall, where the box sets slc, slz and mgb still count.
  it("leaves out promo, masterpiece, From the Vault, memorabilia and Secret Lair Drop printings", async () => {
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
  it.each(["in:ru", "in:japanese"])(
    "ignores %s, a language, as we load no card file in every language",
    (text) => expectIgnored(text, EVERY_LANGUAGE, "no-data"),
  );

  // Scryfall finds nothing for these, a rarity's letter among them, with no warning. alph
  // and 4th aren't Scryfall's set nicknames.
  it.each(["zzz", "r", "zendi", "alph", "4th"])(
    "ignores in:%s, naming no set, set type, game or rarity",
    (value) => expectIgnored(`in:${value}`, reason(value)),
  );

  // As on Scryfall, which reads in>rare as the name word inrare and ignores in:/lea/.
  it("ignores a comparison other than : and =, and a pattern", async () => {
    expect(await names("in=lea")).toEqual([SHIVAN]);
    await expectNameSearch("in!=lea", "in=lea");
    await expectNameSearch("in>rare", "inrare");
    await expectIgnored("in:/lea/", "in: takes no pattern");
  });
});
