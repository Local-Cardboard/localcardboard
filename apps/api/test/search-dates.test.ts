import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { expectFinds, expectNames } from "./search-data";
import { editedLine, loadPrintings, setsLines } from "./search-fixtures";
import {
  EMERITUS,
  database,
  expectIgnored,
  names,
  printings,
  searchSetData,
} from "./search-set-data";

// Release dates (#74) come from the fixture printings and sets.

searchSetData();

const OLD = ["Cloud Sprite", "Plains"];
const OF_2010 = ["Jace, the Mind Sculptor", "Pestilence Demon"];

describe("year", () => {
  it("compares the printing's release year, with every comparison", async () => {
    await expectNames(["year<=2009", "year<2010"], OLD);
    expect(await names("year=2010")).toEqual(OF_2010);
    expect(await names("year:2007")).toEqual(["Cloud Sprite"]);
    expect(await names("year>2010 year<2026")).toEqual([]);
    expect(await names("year>=2026 st:promo")).toEqual(["Bloom Tender", EMERITUS]);
    expect(await names("year!=2026")).toEqual(["Cloud Sprite", ...OF_2010, "Plains"]);
    expect(await names("-year:2026")).toEqual(await names("year!=2026"));
  });

  // As on Scryfall (research note §2, "A run of digits and dots"), each with no warning.
  it("compares a decimal or a negative number exactly", async () => {
    const everyCard = [
      ...["Bloom Tender", "Cloud Sprite", EMERITUS, "Jace, the Mind Sculptor"],
      ...["Pestilence Demon", "Plains", "Sol Ring"],
    ];
    for (const [text, expected] of [
      ["year<2009.5", OLD],
      ["year<=2009.5", OLD],
      ["year>=2009.5 year<2026", OF_2010],
      ["year=2010.0", OF_2010],
      ["year=2010.5", []],
      ["year>2025.5.5", ["Bloom Tender", EMERITUS, "Sol Ring"]],
      ["year>-1", everyCard],
      ["year>=-.5", everyCard],
      ["year<=-1", []],
      ["year=-0", []],
    ] as [string, string[]][]) {
      await expectFinds(text, expected);
    }
  });

  // As on Scryfall.
  it("finds nothing for a value that isn't a year, with no warning", async () => {
    for (const text of ["year>=abc", "year:21"]) await expectFinds(text, []);
  });

  it("takes no pattern", async () => {
    await expectIgnored("year:/2010/", "year: takes no pattern");
  });

  // As on Scryfall (research note §2): "Unknown keyword “year”".
  it("ignores a plus sign with : or =, and finds nothing with it otherwise", async () => {
    await expectIgnored("year=+2010", 'year: "+2010" has a plus sign');
    await expectFinds("year>=+1990", []);
  });
});

describe("date", () => {
  it("compares the printing's release date with a date, with every comparison", async () => {
    expect(await printings("date:2010-04-23")).toEqual(["Pestilence Demon roe 124"]);
    expect(await printings('date="2010-07-30"')).toEqual(["Pestilence Demon proe 124★"]);
    expect(await names("date<2009-10-02")).toEqual(["Cloud Sprite"]);
    expect(await names("date<=2009-10-02")).toEqual(OLD);
    expect(await names("date>2010-04-23 date<2026-01-01")).toEqual(["Pestilence Demon"]);
    expect(await names("date>=2026-04-24")).toEqual([EMERITUS]);
    expect(await names("date!=2026-01-23 date>2009-10-02")).toEqual([EMERITUS, ...OF_2010]);
  });

  // As on Scryfall.
  it("takes a year, or a year and month, as that whole stretch of time", async () => {
    expect(await names("date=2010")).toEqual(OF_2010);
    await expectNames(["date<2010", "date<=2009"], OLD);
    await expectNames(["date>2009 date<2026", "date>=2010 date<2026"], OF_2010);
    expect(await printings("date:2010-04")).toEqual(["Pestilence Demon roe 124"]);
    expect(await printings("date>2010-04 date<2026")).toEqual(["Pestilence Demon proe 124★"]);
    await expectNames(
      ["date<=2010-02 date>2009-10", "date>=2010-02 date<2010-04"],
      ["Jace, the Mind Sculptor"],
    );
    expect(await names("date!=2026 date!=2010")).toEqual(OLD);
  });

  // Keep months and full dates before year 1000 in calendar order (#594).
  // Comparing unpadded years as text put 0100-06-15 before 0050-06-15 on Scryfall.
  it("takes a year from 0001 to 0999 as that year, before every card", async () => {
    const everyCard = await names("date>=1000");
    await expectNames(["date>=0001", "date>=0070", "date>=0099", "date>=0001-01-01"], everyCard);
    for (const text of [
      "date<=0099",
      "date<0050",
      "date=0009",
      "date<=0009",
      "date<0050-06",
      "date<0050-06-15 date>0100-06-15",
    ]) {
      await expectFinds(text, []);
    }
  });

  // As on Scryfall, with no warning.
  it("takes the year 0000 as a date before every card", async () => {
    const everyCard = await names("date>=1000");
    await expectNames(["date>=0000", "date>0000-12-31"], everyCard);
    for (const text of ["date<0000", "date=0000-01-01", "date:0000", "date=0000-03"]) {
      await expectFinds(text, []);
    }
  });

  it("takes a set code for that set's release date, whatever its capitals", async () => {
    // proe was released Apr 23, 2010, though its Pestilence Demon was released Jul 30.
    expect(await printings("date=proe")).toEqual(["Pestilence Demon roe 124"]);
    expect(await printings("date>PROE date<ecl")).toEqual(["Pestilence Demon proe 124★"]);
    expect(await names("date<wwk")).toEqual(OLD);
    expect(await names("date<=wwk")).toEqual(["Cloud Sprite", "Jace, the Mind Sculptor", "Plains"]);
    expect(await names("date>=sos")).toEqual([EMERITUS]);
    expect(await names("date!=ecl date>wwk")).toEqual([EMERITUS, "Pestilence Demon"]);
    // A set the set list has, though no printing here is in it.
    expect(await names("date:pzen")).toEqual(["Plains"]);
  });

  const plains = setsLines.find((line) => line.includes('"name": "Plains"'))!;

  it("takes now or today for today's date, whatever their capitals", async () => {
    // A printing released today, by the database's own clock, so the test holds on
    // any day.
    const [row] = await database.rows<{ today: string }>(sql`SELECT current_date::text AS today`);
    await loadPrintings(database, [editedLine(plains, 1, { released_at: row!.today })]);
    for (const text of ["date=today", "date:NOW", "date>=now", "date<=today s:zen"]) {
      expect(await printings(text), text).toEqual(["Plains zen s1"]);
    }
    expect(await names("date>Today")).toEqual([]);
    expect(await printings("date<now s:zen")).toEqual(["Plains zen 233a"]);
    expect(await names("date!=today s:zen")).toEqual(["Plains"]);
  });

  // As on Scryfall.
  it("runs a day past the end of its month into the next", async () => {
    await loadPrintings(database, [editedLine(plains, 1, { released_at: "2010-03-02" })]);
    expect(await printings("date=2010-02-30")).toEqual(["Plains zen s1"]);
    expect(await printings("date<2010-02-31 date>2010-02-28")).toEqual(["Plains zen s1"]);
  });

  // As on Scryfall: "Invalid date or unknown set code “zzz”", and "Invalid date
  // “2021-13”".
  it.each([
    ["date:zzz", 'date: "zzz" isn\'t a date or a set code'],
    ["date<1", 'date: "1" isn\'t a date or a set code'],
    ["date>=2010-4-23", 'date: "2010-4-23" isn\'t a date or a set code'],
    ["date>=2021-13", 'date: "2021-13" isn\'t a date'],
    ["date=2021-01-00", 'date: "2021-01-00" isn\'t a date'],
    ["date:/2010/", "date: takes no pattern"],
  ])("ignores %s, with a warning", expectIgnored);
});
