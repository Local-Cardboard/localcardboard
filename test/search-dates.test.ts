import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { editedLine, loadPrintings, setsLines } from "./search-fixtures";
import {
  EMERITUS,
  database,
  expectIgnored,
  find,
  names,
  printings,
  searchSetData,
} from "./search-set-data";

// Dates (#74), as Scryfall matches them (research note §1.5 and §2). Each expected
// list is worked out by hand from the fixture printings' and sets' Scryfall data.

searchSetData();

describe("year", () => {
  it("compares the printing's release year, with every comparison", async () => {
    expect(await names("year<=2009")).toEqual(["Cloud Sprite", "Plains"]);
    expect(await names("year=2010")).toEqual(["Jace, the Mind Sculptor", "Pestilence Demon"]);
    expect(await names("year:2007")).toEqual(["Cloud Sprite"]);
    expect(await names("year<2010")).toEqual(["Cloud Sprite", "Plains"]);
    expect(await names("year>2010 year<2026")).toEqual([]);
    expect(await names("year>=2026 st:promo")).toEqual(["Bloom Tender", EMERITUS]);
    expect(await names("year!=2026")).toEqual([
      "Cloud Sprite",
      "Jace, the Mind Sculptor",
      "Pestilence Demon",
      "Plains",
    ]);
    expect(await names("-year:2026")).toEqual(await names("year!=2026"));
  });

  it("compares a decimal or a negative number exactly", async () => {
    // Scryfall, each after t:creature date<2026-11-01 (Nov 26, 2026; research note §2,
    // "A run of digits and dots"): year>2020.5, year>=2020.5 and year>2020.5.5 give the
    // 10,655 cards year>2020 does, year<2020.5 and year<=2020.5 year<=2020's 11,304,
    // year=2020.0 and year:2020.00 year=2020's 1,746, year=2020.5 none, year>-1 and
    // year>=-.5 all 18,288, and year<=-1 and year=-0 none, each with no warning.
    const everyCard = [
      "Bloom Tender",
      "Cloud Sprite",
      EMERITUS,
      "Jace, the Mind Sculptor",
      "Pestilence Demon",
      "Plains",
      "Sol Ring",
    ];
    for (const [text, expected] of [
      ["year<2009.5", ["Cloud Sprite", "Plains"]],
      ["year<=2009.5", ["Cloud Sprite", "Plains"]],
      ["year>=2009.5 year<2026", ["Jace, the Mind Sculptor", "Pestilence Demon"]],
      ["year=2010.0", ["Jace, the Mind Sculptor", "Pestilence Demon"]],
      ["year=2010.5", []],
      ["year>2025.5.5", ["Bloom Tender", EMERITUS, "Sol Ring"]],
      ["year>-1", everyCard],
      ["year>=-.5", everyCard],
      ["year<=-1", []],
      ["year=-0", []],
    ] as const) {
      const result = await find(text);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(expected);
      expect(result.warnings, text).toEqual([]);
    }
  });

  it("finds nothing for a value that isn't a year, with no warning", async () => {
    // Scryfall: `t:pest or year>=abc` and `t:pest or year:21` find the 8 Pests, with no
    // warning (Oct 30, 2026).
    for (const text of ["year>=abc", "year:21"]) {
      const result = await find(text);
      expect(result.cards, text).toEqual([]);
      expect(result.warnings, text).toEqual([]);
    }
  });

  it("takes no pattern", async () => {
    // Scryfall: "Unknown regular expression keyword “year”" (Oct 30, 2026).
    await expectIgnored("year:/2010/", "year: takes no pattern");
  });

  it("ignores a plus sign with : or =, and finds nothing with it otherwise", async () => {
    // Scryfall: !"Signal Pest" year=+2010 is ignored ("Unknown keyword “year”"), and
    // t:pest year>=+1990 finds nothing, with no warning (Oct 30, 2026; research note §2).
    await expectIgnored("year=+2010", 'year: "+2010" has a plus sign');
    const result = await find("year>=+1990");
    expect(result.cards).toEqual([]);
    expect(result.warnings).toEqual([]);
  });
});

describe("date", () => {
  it("compares the printing's release date with a date, with every comparison", async () => {
    expect(await printings("date:2010-04-23")).toEqual(["Pestilence Demon roe 124"]);
    expect(await printings('date="2010-07-30"')).toEqual(["Pestilence Demon proe 124★"]);
    expect(await names("date<2009-10-02")).toEqual(["Cloud Sprite"]);
    expect(await names("date<=2009-10-02")).toEqual(["Cloud Sprite", "Plains"]);
    expect(await names("date>2010-04-23 date<2026-01-01")).toEqual(["Pestilence Demon"]);
    expect(await names("date>=2026-04-24")).toEqual([EMERITUS]);
    expect(await names("date!=2026-01-23 date>2009-10-02")).toEqual([
      EMERITUS,
      "Jace, the Mind Sculptor",
      "Pestilence Demon",
    ]);
  });

  it("takes a year, or a year and month, as that whole stretch of time", async () => {
    // Scryfall: of the Pests, `date=2021` and `date=2021-04` find Blex (Apr 23, 2021),
    // `date<2021` and `date<2021-04` don't, `date<=2021` and `date<=2021-04` do, and
    // `date>2021` and `date!=2021` find the 7 Pests printed only in other years (Oct 30,
    // 2026).
    expect(await names("date=2010")).toEqual(["Jace, the Mind Sculptor", "Pestilence Demon"]);
    expect(await names("date<2010")).toEqual(["Cloud Sprite", "Plains"]);
    expect(await names("date<=2009")).toEqual(["Cloud Sprite", "Plains"]);
    expect(await names("date>2009 date<2026")).toEqual([
      "Jace, the Mind Sculptor",
      "Pestilence Demon",
    ]);
    expect(await names("date>=2010 date<2026")).toEqual([
      "Jace, the Mind Sculptor",
      "Pestilence Demon",
    ]);
    expect(await printings("date:2010-04")).toEqual(["Pestilence Demon roe 124"]);
    expect(await printings("date>2010-04 date<2026")).toEqual(["Pestilence Demon proe 124★"]);
    expect(await names("date<=2010-02 date>2009-10")).toEqual(["Jace, the Mind Sculptor"]);
    expect(await names("date>=2010-02 date<2010-04")).toEqual(["Jace, the Mind Sculptor"]);
    expect(await names("date!=2026 date!=2010")).toEqual(["Cloud Sprite", "Plains"]);
  });

  it("takes a year from 0001 to 0999 as that year, before every card", async () => {
    // Scryfall: `date>=0001`, `date>=0070` and `date>=0001-01-01` find every card, and
    // `date<=0099` and `date<0050` none, with no warning (Nov 23, 2026).
    const everyCard = await names("date>=1000");
    for (const text of ["date>=0001", "date>=0070", "date>=0099", "date>=0001-01-01"]) {
      expect(await names(text), text).toEqual(everyCard);
    }
    for (const text of ["date<=0099", "date<0050", "date=0009", "date<=0009"]) {
      const result = await find(text);
      expect(result.cards, text).toEqual([]);
      expect(result.warnings, text).toEqual([]);
    }
  });

  it("takes the year 0000 as a date before every card", async () => {
    // Scryfall: `date>=0000` finds every card, and `date<0000`, `date=0000-01-01`,
    // `date:0000` and `date=0000-03` none, with no warning (Nov 23, 2026).
    const everyCard = await names("date>=1000");
    expect(await names("date>=0000")).toEqual(everyCard);
    expect(await names("date>0000-12-31")).toEqual(everyCard);
    for (const text of ["date<0000", "date=0000-01-01", "date:0000", "date=0000-03"]) {
      const result = await find(text);
      expect(result.cards, text).toEqual([]);
      expect(result.warnings, text).toEqual([]);
    }
  });

  it("takes a set code for that set's release date, whatever its capitals", async () => {
    // proe was released Apr 23, 2010, though its Pestilence Demon was released Jul 30.
    expect(await printings("date=proe")).toEqual(["Pestilence Demon roe 124"]);
    expect(await printings("date>PROE date<ecl")).toEqual(["Pestilence Demon proe 124★"]);
    expect(await names("date<wwk")).toEqual(["Cloud Sprite", "Plains"]);
    expect(await names("date<=wwk")).toEqual(["Cloud Sprite", "Jace, the Mind Sculptor", "Plains"]);
    expect(await names("date>=sos")).toEqual([EMERITUS]);
    expect(await names("date!=ecl date>wwk")).toEqual([EMERITUS, "Pestilence Demon"]);
    // A set the set list has, though no printing here is in it.
    expect(await names("date:pzen")).toEqual(["Plains"]);
  });

  it("takes now or today for today's date, whatever their capitals", async () => {
    // A printing released today, by the database's own clock, so the test holds on
    // any day.
    const [row] = await database.rows<{ today: string }>(sql`SELECT current_date::text AS today`);
    const [plains] = setsLines.filter((line) => line.includes('"name": "Plains"'));
    await loadPrintings(database, [editedLine(plains!, 1, { released_at: row!.today })]);
    expect(await printings("date=today")).toEqual(["Plains zen s1"]);
    expect(await printings("date:NOW")).toEqual(["Plains zen s1"]);
    expect(await printings("date>=now")).toEqual(["Plains zen s1"]);
    expect(await names("date>Today")).toEqual([]);
    expect(await printings("date<now s:zen")).toEqual(["Plains zen 233a"]);
    expect(await printings("date<=today s:zen")).toEqual(["Plains zen s1"]);
    expect(await names("date!=today s:zen")).toEqual(["Plains"]);
  });

  it("runs a day past the end of its month into the next", async () => {
    // Scryfall: of Signal Pest's printings (Feb 4 and Feb 28, 2011), date=2011-02-30
    // finds neither, and date<2011-02-30 both (Oct 30, 2026).
    const [plains] = setsLines.filter((line) => line.includes('"name": "Plains"'));
    await loadPrintings(database, [editedLine(plains!, 1, { released_at: "2010-03-02" })]);
    expect(await printings("date=2010-02-30")).toEqual(["Plains zen s1"]);
    expect(await printings("date<2010-02-31 date>2010-02-28")).toEqual(["Plains zen s1"]);
  });

  it("ignores a value that is neither a date nor a set code, with a warning", async () => {
    // Scryfall: `t:pest date>=zzz` finds the 8 Pests, and says "Invalid date or unknown
    // set code “zzz”"; so too date<1 and date>=2021-4-23. `date>=2021-13` says
    // "Invalid date “2021-13”" (Oct 30, 2026).
    await expectIgnored("date:zzz", 'date: "zzz" isn\'t a date or a set code');
    await expectIgnored("date<1", 'date: "1" isn\'t a date or a set code');
    await expectIgnored("date>=2010-4-23", 'date: "2010-4-23" isn\'t a date or a set code');
    await expectIgnored("date>=2021-13", 'date: "2021-13" isn\'t a date');
    await expectIgnored("date=2021-01-00", 'date: "2021-01-00" isn\'t a date');
  });

  it("takes no pattern", async () => {
    // Scryfall: "Unknown regular expression keyword “date”" (Oct 30, 2026).
    await expectIgnored("date:/2010/", "date: takes no pattern");
  });
});
