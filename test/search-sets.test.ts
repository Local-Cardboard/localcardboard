import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "./db";
import { editedLine, loadPrintings, loadSets, setListLines, setsLines } from "./search-fixtures";

// Sets, collector numbers, set types and oracle IDs (#70), as Scryfall matches them
// (research note §1.6, §1.14 and §2). Each expected list is worked out by hand from
// the fixture printings' Scryfall data.

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadSets(database, setListLines);
  await loadPrintings(database, setsLines);
});

afterAll(async () => {
  await database.close();
});

// These tests load no stock, so they search every card (decision 60).
async function find(text: string) {
  const result = await search(database.db, { text: `${text} include:unstocked` });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result;
}

const names = async (text: string) => (await find(text)).cards.map((card) => card.name);

// The card and the printing that represents it: the newest of its matching printings.
const printings = async (text: string) =>
  (await find(text)).cards.map(
    (card) => `${card.name} ${card.printing.setCode} ${card.printing.collectorNumber}`,
  );

// Ignored with the warning, while the rest of the search (`!"Sol Ring"`) runs.
async function expectIgnored(text: string, reason: string) {
  const result = await find(`!"Sol Ring" ${text}`);
  expect(
    result.cards.map((card) => card.name),
    text,
  ).toEqual(["Sol Ring"]);
  expect(result.warnings, text).toEqual([{ text, kind: "unknown", reason }]);
}

// Every fixture printing `text` finds: a search shows one printing a card, so this
// searches each fixture set in turn.
async function everyPrinting(text: string) {
  const sets = [...new Set(setsLines.map((line) => (JSON.parse(line) as { set: string }).set))];
  const found = await Promise.all(sets.map((set) => printings(`(${text}) s:${set}`)));
  return found.flat();
}

const EMERITUS = "Emeritus of Conflict // Lightning Bolt";

describe("s (set)", () => {
  it("finds printings in that set, by any of its spellings, whatever its capitals", async () => {
    expect(await printings("s:10e")).toEqual(["Cloud Sprite 10e 75"]);
    expect(await printings("e:ROE")).toEqual(["Pestilence Demon roe 124"]);
    expect(await printings("set:proe")).toEqual(["Pestilence Demon proe 124★"]);
    expect(await printings("edition=pecl")).toEqual(["Bloom Tender pecl 166p"]);
    expect(await names("s:ecl or s:ecc")).toEqual(["Bloom Tender", "Sol Ring"]);
  });

  it("takes a set's whole name too, whatever its capitals", async () => {
    // Scryfall: s:zendikar gives zen's 269 printings, e:"rise of the eldrazi" roe's
    // 248, and s:zendi nothing (Oct 30, 2026).
    expect(await printings('e:"rise of the eldrazi"')).toEqual(["Pestilence Demon roe 124"]);
    expect(await printings('set="Tenth Edition"')).toEqual(["Cloud Sprite 10e 75"]);
    expect(await names("s:zendi")).toEqual([]);
  });

  it("finds nothing for a set code no printing has", async () => {
    // Scryfall: `t:pest or s:zzz` finds the 8 Pests, with no warning (Oct 30, 2026).
    expect(await names("s:zzz")).toEqual([]);
    expect((await find("s:zzz")).warnings).toEqual([]);
  });

  it("is rejected by a minus sign", async () => {
    expect(await names('"pestilence demon" -s:roe')).toEqual(["Pestilence Demon"]);
    expect(await printings('"pestilence demon" -s:proe')).toEqual(["Pestilence Demon roe 124"]);
  });

  it("takes only : and =, and no pattern", async () => {
    await expectIgnored("s>roe", 's: takes only ":", "="');
    await expectIgnored("set!=roe", 's: takes only ":", "="');
    await expectIgnored("s:/ro/", "s: takes no pattern");
  });
});

describe("cn (collector number)", () => {
  it("matches a number by the digits in the collector number", async () => {
    // Scryfall: s:unh cn=104 finds 104 and 104★, s:atq cn=84 finds 84a to 84d, and
    // s:prwk cn=06 finds A06 (Oct 30, 2026).
    expect(await printings("cn:75")).toEqual(["Cloud Sprite 10e 75"]);
    expect(await names("s:10e cn=75")).toEqual(["Cloud Sprite"]);
    expect(await printings("s:proe number:124")).toEqual(["Pestilence Demon proe 124★"]);
    expect(await printings("cn=113")).toEqual([`${EMERITUS} psos 113p`]);
    expect(await printings("cn:233")).toEqual(["Plains zen 233a"]);
    expect(await printings("s:pecl cn:0166")).toEqual(["Bloom Tender pecl 166p"]);
  });

  it("takes ranges, comparing those numbers", async () => {
    // Scryfall: s:unh cn>=120 cn<=125 finds 11 printings, 121★ to 125★ among them, and
    // s:unh cn>125 cn<127 only 126 (Oct 30, 2026).
    expect(await names("cn>=124 cn<=166")).toEqual(["Bloom Tender", "Pestilence Demon"]);
    expect(await printings("s:proe cn>123 cn<125")).toEqual(["Pestilence Demon proe 124★"]);
    expect(await names("cn>166")).toEqual(["Plains"]);
    expect(await names("cn>2 cn<75")).toEqual(["Jace, the Mind Sculptor", "Sol Ring"]);
    expect(await names("s:10e cn<75")).toEqual([]);
    expect(await names("s:10e cn!=75")).toEqual([]);
    expect(await printings("s:proe cn!=75")).toEqual(["Pestilence Demon proe 124★"]);
  });

  it("joins every digit into one number, and counts no digits as 0", async () => {
    // Scryfall: s:pjsc cn=20251 finds 2025-1, and !"Viscera Seer" s:sld cn>=0 finds VS
    // (Oct 30, 2026).
    const [plains] = setsLines.filter((line) => line.includes('"name": "Plains"'));
    await loadPrintings(database, [
      editedLine(plains!, 1, { collector_number: "2025-1" }),
      editedLine(plains!, 2, { collector_number: "VS" }),
    ]);
    expect(await printings("s:zen cn=20251")).toEqual(["Plains zen 2025-1"]);
    expect(await printings("s:zen cn=2025")).toEqual([]);
    expect(await printings("s:zen cn<1")).toEqual(["Plains zen VS"]);
  });

  it("compares a number with a minus sign or decimals, but not a plus sign", async () => {
    // Scryfall: s:unh cn>1.5 cn<4 finds 2, 2★ and 3, s:unh cn=5.0 finds 5, s:unh cn>-1
    // and cn>.5 the whole set, and s:unh cn=+5 and cn>+5 nothing (Oct 30, 2026).
    expect(await printings("s:proe cn>123.5 cn<124.5")).toEqual(["Pestilence Demon proe 124★"]);
    expect(await names("s:10e cn=75.0")).toEqual(["Cloud Sprite"]);
    expect(await names("s:10e cn>-1")).toEqual(["Cloud Sprite"]);
    expect(await names("s:10e cn>.5")).toEqual(["Cloud Sprite"]);
    expect(await names("s:10e cn=-75")).toEqual([]);
    for (const text of ["s:10e cn=+75", "s:10e cn>+5"]) {
      const result = await find(text);
      expect(result.cards, text).toEqual([]);
      expect(result.warnings, text).toEqual([]);
    }
  });

  it("matches anything but a number as the whole collector number, ignoring capitals", async () => {
    // Scryfall: s:unh cn:"104★" finds 104★ alone, s:pbro cn:"105S" finds 105s, and
    // s:prwk cn:a10 finds A10 (Oct 30, 2026).
    expect(await printings('cn:"75★"')).toEqual(["Cloud Sprite 10e 75★"]);
    expect(await printings('cn="166P"')).toEqual(["Bloom Tender pecl 166p"]);
    expect(await printings('cn:"166"')).toEqual(["Bloom Tender ecl 166"]);
    expect(await printings('cn:"233A"')).toEqual(["Plains zen 233a"]);
    expect(await names('cn:"233b"')).toEqual([]);
  });

  it("reads the letters after a plain number as a name word, unless it has its own minus sign", async () => {
    // Scryfall: s:atq cn:84a finds 84a to 84d (all Urza's Power Plant), s:atq cn:84b
    // and s:unh cn:104★ find nothing, and s:atq -cn:84a leaves out 84a alone (Oct 30,
    // 2026).
    expect(await printings("cn:233A")).toEqual(["Plains zen 233a"]);
    expect(await names("cn:124e")).toEqual(["Pestilence Demon"]);
    expect(await names("cn:166p")).toEqual([]);
    expect(await names("cn:75★")).toEqual([]);
    expect(await printings("s:10e -cn:75★")).toEqual(["Cloud Sprite 10e 75"]);
  });

  it("finds nothing for any other comparison with anything but a number", async () => {
    // Scryfall: s:unh cn>="104", s:unh cn!="104★" and s:unh cn>abc find nothing, with
    // no warning (Oct 30, 2026).
    for (const text of ['cn>"124"', "cn>abc", 'cn!="75★"', 'cn<="233a"']) {
      const result = await find(text);
      expect(result.cards, text).toEqual([]);
      expect(result.warnings, text).toEqual([]);
    }
  });

  it("takes no pattern", async () => {
    await expectIgnored("cn:/1/", "cn: takes no pattern");
  });
});

describe("st (set type)", () => {
  it("finds printings whose set has that set type", async () => {
    expect(await names("st:core")).toEqual(["Cloud Sprite"]);
    expect(await names("st:expansion")).toEqual([
      "Bloom Tender",
      "Jace, the Mind Sculptor",
      "Pestilence Demon",
      "Plains",
    ]);
    expect(await printings("st=PROMO")).toEqual([
      "Bloom Tender pecl 166p",
      `${EMERITUS} psos 113p`,
      "Pestilence Demon proe 124★",
    ]);
    expect(await names("st:commander")).toEqual(["Sol Ring"]);
    expect(await names("st:token")).toEqual(["Elemental", "Elk"]);
    expect(await printings('"pestilence demon" -st:promo')).toEqual(["Pestilence Demon roe 124"]);
  });

  it("takes a set type with or without its underscores", async () => {
    // Scryfall: st:dueldeck and st:duel_deck each find 1,315 cards (Oct 30, 2026).
    await loadSets(database, [
      JSON.stringify({
        ...(JSON.parse(setListLines[0]!) as Record<string, unknown>),
        id: "00000000-0000-4000-8000-0000000000dd",
        code: "tdd",
        set_type: "duel_deck",
      }),
    ]);
    const [cloudSprite] = setsLines.filter((line) => line.includes('"name": "Cloud Sprite"'));
    await loadPrintings(database, [editedLine(cloudSprite!, 1, { set: "tdd" })]);
    expect(await printings("st:duel_deck")).toEqual(["Cloud Sprite tdd s1"]);
    expect(await printings("st:dueldeck")).toEqual(["Cloud Sprite tdd s1"]);
    expect(await names("st:draftinnovation")).toEqual([]);
  });

  it("ignores a set type Scryfall doesn't have, with a warning", async () => {
    // Scryfall: `st:zzz` warns "Unknown set type “zzz”" (Oct 30, 2026).
    await expectIgnored("st:zzz", 'unknown value "zzz" for st:');
  });

  it("takes only : and =, and no pattern", async () => {
    await expectIgnored("st>core", 'st: takes only ":", "="');
    await expectIgnored("st:/core/", "st: takes no pattern");
  });
});

describe("oracleid", () => {
  const PESTILENCE_DEMON = "2572add6-c0b1-44bd-8713-1e94e3fe69d6";

  it("finds the card with that oracle ID, whatever its capitals", async () => {
    expect(await names(`oracleid:${PESTILENCE_DEMON}`)).toEqual(["Pestilence Demon"]);
    expect(await names(`oracleid=${PESTILENCE_DEMON.toUpperCase()}`)).toEqual(["Pestilence Demon"]);
    expect(await names("oracleid:00000000-0000-4000-8000-000000000000")).toEqual([]);
  });

  it("ignores a value that isn't an oracle ID, with a warning", async () => {
    // Scryfall: `oracleid:abc` warns "You must provide a valid v4 UUID." (Oct 30, 2026).
    await expectIgnored("oracleid:abc", 'oracleid: "abc" isn\'t an oracle ID');
    await expectIgnored(`oracleid!=${PESTILENCE_DEMON}`, 'oracleid: takes only ":", "="');
  });
});

describe("b (block)", () => {
  it("takes the code of any set in the block and finds printings from every set in it", async () => {
    // Scryfall: b:wwk, b:zen, b:pzen and b:proe each give the Zendikar block's 701
    // printings (Oct 30, 2026).
    const zendikar = [
      "Jace, the Mind Sculptor wwk 31",
      "Pestilence Demon proe 124★",
      "Pestilence Demon roe 124",
      "Plains zen 233a",
    ];
    for (const text of ["b:wwk", "block:ZEN", "b=proe", "b:pzen"]) {
      expect((await everyPrinting(text)).sort(), text).toEqual(zendikar);
    }
    expect(await names("b:10e")).toEqual(["Cloud Sprite"]);
    expect(await names("b:ecc")).toEqual(["Sol Ring"]);
  });

  it("takes a set's name too, but not the block's", async () => {
    // Scryfall: b:"rise of the eldrazi" gives the Zendikar block's 701 printings, and
    // b:"core set" nothing (Oct 30, 2026).
    expect(await names('b:"Rise of the Eldrazi"')).toEqual([
      "Jace, the Mind Sculptor",
      "Pestilence Demon",
      "Plains",
    ]);
    expect(await names('b:"core set"')).toEqual([]);
  });

  it("finds a set in no block, with its parent but not its children", async () => {
    // Scryfall: b:ecl gives ecl's 408 printings alone, b:pecl 488 (pecl and ecl), and
    // b:tecc 189 (tecc and ecc, not the rest of ecc's Commander block) (Oct 30, 2026).
    expect(await everyPrinting("b:ecl")).toEqual(["Bloom Tender ecl 166"]);
    expect((await everyPrinting("b:pecl")).sort()).toEqual([
      "Bloom Tender ecl 166",
      "Bloom Tender pecl 166p",
    ]);
    expect(await names("b:tecc")).toEqual(["Elemental", "Sol Ring"]);
  });

  it("finds nothing for a set the set list doesn't have", async () => {
    // Scryfall: `b:zzz` finds nothing, with no warning (Oct 30, 2026).
    expect(await names("b:zzz")).toEqual([]);
    expect((await find("b:zzz")).warnings).toEqual([]);
  });

  it("takes only : and =, and no pattern", async () => {
    await expectIgnored("b>wwk", 'b: takes only ":", "="');
    await expectIgnored("b:/wwk/", "b: takes no pattern");
  });
});

describe("g (set group)", () => {
  it("finds the set, its parent, its siblings and its children", async () => {
    // Scryfall: g:ecc gives 777 printings, from ecl, pecl, aecl, tecl, tecc and ecc
    // (Oct 30, 2026). aecl is in the set list with no fixture printing.
    expect((await everyPrinting("g:ecc")).sort()).toEqual([
      "Bloom Tender ecl 166",
      "Bloom Tender pecl 166p",
      "Elemental tecc 2",
      "Elk tecl 2",
      "Sol Ring ecc 57",
    ]);
    expect(await names("group=ECC")).toEqual(await names("g:ecc"));
  });

  it("leaves out a grandchild and a grandparent", async () => {
    // Scryfall: g:ecl s:tecc and g:tecc s:pecl find nothing; g:tecc gives tecc and
    // ecc's 189 printings (Oct 30, 2026).
    expect(await names("g:ecl")).toEqual(["Bloom Tender", "Elk", "Sol Ring"]);
    expect(await names("g:tecc")).toEqual(["Elemental", "Sol Ring"]);
    expect(await names("g:wwk")).toEqual(["Jace, the Mind Sculptor"]);
  });

  it("takes a set's name too", async () => {
    // Scryfall: g:"lorwyn eclipsed commander" gives g:ecc's 777 (Oct 30, 2026).
    expect(await names('g:"Lorwyn Eclipsed Commander"')).toEqual(await names("g:ecc"));
  });

  it("finds nothing for a set the set list doesn't have", async () => {
    // Scryfall: `t:pest or g:zzz` gives the Pests alone, with no warning (Oct 30, 2026).
    expect(await names("g:zzz")).toEqual([]);
    expect((await find("g:zzz")).warnings).toEqual([]);
  });

  it("takes only : and =, and no pattern", async () => {
    await expectIgnored("g!=ecc", 'g: takes only ":", "="');
    await expectIgnored("g:/ecc/", "g: takes no pattern");
  });
});

// ---- Dates (#74) ----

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

describe("r (rarity)", () => {
  it("takes a rarity's name or letter, whatever its capitals", async () => {
    expect(await names("r:mythic")).toEqual(["Bloom Tender", EMERITUS, "Jace, the Mind Sculptor"]);
    expect(await names("rarity=M")).toEqual(["Bloom Tender", EMERITUS, "Jace, the Mind Sculptor"]);
    expect(await names("r:u")).toEqual(["Sol Ring"]);
    expect(await names("r:rare")).toEqual(["Pestilence Demon"]);
    expect(await names("r:c -t:token")).toEqual(["Cloud Sprite", "Plains"]);
    expect(await names("r:special")).toEqual([]);
  });

  it("compares in Scryfall's order: common, uncommon, rare, special, mythic, bonus", async () => {
    // Scryfall: r>rare r<mythic finds the 358 special printings, and r>mythic the 9
    // bonus ones (Oct 30, 2026).
    const sprite = setsLines.find((line) => line.includes('"name": "Cloud Sprite"'));
    const plains = setsLines.find((line) => line.includes('"name": "Plains"'));
    await loadPrintings(database, [
      editedLine(sprite!, 1, { rarity: "special" }),
      editedLine(plains!, 2, { rarity: "bonus" }),
    ]);
    expect(await printings("r>rare r<mythic")).toEqual(["Cloud Sprite 10e s1"]);
    expect(await printings("r:s")).toEqual(["Cloud Sprite 10e s1"]);
    expect(await printings("r>mythic")).toEqual(["Plains zen s2"]);
    expect(await printings("r=b")).toEqual(["Plains zen s2"]);
    expect(await names("r>=r -t:token")).toEqual([
      "Bloom Tender",
      "Cloud Sprite",
      EMERITUS,
      "Jace, the Mind Sculptor",
      "Pestilence Demon",
      "Plains",
    ]);
    expect(await names("r<=u -t:token")).toEqual(["Cloud Sprite", "Plains", "Sol Ring"]);
    expect(await names("r!=common -t:token")).toEqual([
      "Bloom Tender",
      "Cloud Sprite",
      EMERITUS,
      "Jace, the Mind Sculptor",
      "Pestilence Demon",
      "Plains",
      "Sol Ring",
    ]);
  });

  it("ignores a rarity Scryfall doesn't have, or a pattern, with a warning", async () => {
    // Scryfall: `r:zzz` warns "Unknown rarity “zzz.”", and `r:/rare/` "Unknown regular
    // expression keyword “r”" (Oct 30, 2026).
    await expectIgnored("r:zzz", 'unknown value "zzz" for r:');
    await expectIgnored("r:/rare/", "r: takes no pattern");
  });
});

describe("edhrec (EDHREC rank)", () => {
  // The fixtures' ranks: Sol Ring 1, Bloom Tender 249, Jace 3262, Emeritus 6645,
  // Pestilence Demon 10457, Cloud Sprite 21442; Plains and the tokens have none.
  it("works with every comparison", async () => {
    expect(await names("edhrec<100")).toEqual(["Sol Ring"]);
    expect(await names("edhrec:1")).toEqual(["Sol Ring"]);
    expect(await names("edhrecrank=249")).toEqual(["Bloom Tender"]);
    expect(await names("edhrec<=249")).toEqual(["Bloom Tender", "Sol Ring"]);
    expect(await names("edhrec>10457")).toEqual(["Cloud Sprite"]);
    expect(await names("edhrec>=10457")).toEqual(["Cloud Sprite", "Pestilence Demon"]);
    expect(await names("edhrec>249 edhrec<10000")).toEqual([EMERITUS, "Jace, the Mind Sculptor"]);
    // Scryfall: edhrec<1.5 finds Sol Ring (Oct 30, 2026).
    expect(await names("edhrec<1.5")).toEqual(["Sol Ring"]);
  });

  it("never matches a card without a rank, as a basic land", async () => {
    // Scryfall: !"Plains" edhrec>=0 finds nothing, and edhrec!=1 t:pest finds the
    // Pests it ranks (Oct 30, 2026).
    expect(await names("edhrec!=1")).toEqual([
      "Bloom Tender",
      "Cloud Sprite",
      EMERITUS,
      "Jace, the Mind Sculptor",
      "Pestilence Demon",
    ]);
    expect(await names("edhrec>=0 or edhrec<0")).not.toContain("Plains");
    // A minus sign means "not", as Scryfall's syntax guide says (research note §2).
    expect(await names("-edhrec>0")).toEqual(["Elemental", "Elk", "Plains"]);
  });

  it("ignores a value that isn't a number, or a pattern, with a warning", async () => {
    // Scryfall: `edhrec:abc` and `edhrec:/1/` are ignored with a warning (Oct 30, 2026).
    await expectIgnored("edhrec:abc", 'edhrec: "abc" isn\'t a number');
    await expectIgnored("edhrec:/1/", "edhrec: takes no pattern");
  });

  it("ignores a plus sign with : or =, and finds nothing with it otherwise", async () => {
    // Scryfall: !"Sol Ring" edhrec=+1 is ignored ("Unknown keyword “edhrec”"), and
    // edhrec<+2 finds nothing, with no warning (Oct 30, 2026; research note §2).
    await expectIgnored("edhrec=+1", 'edhrec: "+1" has a plus sign');
    const result = await find('!"Sol Ring" edhrec<+2');
    expect(result.cards).toEqual([]);
    expect(result.warnings).toEqual([]);
  });
});

describe("f (format)", () => {
  // The fixtures' legalities: Sol Ring is banned in Legacy, Duel Commander, Oathbreaker
  // and tlr, and restricted in Vintage; the tokens are legal nowhere.
  const NOT_TOKENS = [
    "Bloom Tender",
    "Cloud Sprite",
    EMERITUS,
    "Jace, the Mind Sculptor",
    "Pestilence Demon",
    "Plains",
    "Sol Ring",
  ];
  const withoutSolRing = NOT_TOKENS.filter((name) => name !== "Sol Ring");

  it("finds cards legal in the format, whatever its capitals", async () => {
    expect(await names("f:modern")).toEqual(withoutSolRing);
    expect(await names("format=MODERN")).toEqual(withoutSolRing);
    expect(await names("f:pauper")).toEqual(["Cloud Sprite", "Plains"]);
    expect(await names("f:standard")).toEqual(["Bloom Tender", EMERITUS, "Plains"]);
    expect(await names("f:commander")).toEqual(NOT_TOKENS);
    expect(await names("f:legacy")).toEqual(withoutSolRing);
  });

  it("takes every format in Scryfall's card data, tlr included", async () => {
    expect(await names("f:tlr")).toEqual(["Bloom Tender", "Cloud Sprite", EMERITUS, "Plains"]);
    expect(await names("f:paupercommander")).toEqual(["Cloud Sprite", "Plains"]);
    expect(await names("f:penny")).toEqual([
      "Bloom Tender",
      "Cloud Sprite",
      "Pestilence Demon",
      "Plains",
    ]);
    for (const format of [
      "future historic timeless gladiator pioneer vintage oathbreaker standardbrawl brawl",
      "competitivebrawl alchemy duel oldschool premodern predh",
    ]
      .join(" ")
      .split(" ")) {
      expect((await find(`f:${format}`)).warnings, format).toEqual([]);
    }
  });

  it("counts a card restricted in the format as legal there", async () => {
    // Scryfall: !"Sol Ring" f:vintage finds Sol Ring (Oct 30, 2026).
    expect(await names("f:vintage")).toEqual(NOT_TOKENS);
  });

  it("takes Scryfall's shortcuts for formats", async () => {
    // Measured on Scryfall, Oct 30, 2026 (research note §2): each gives the same count
    // as the format it stands for.
    expect(await names("f:edh")).toEqual(NOT_TOKENS);
    expect(await names("f:c")).toEqual(NOT_TOKENS);
    expect(await names("f:dc")).toEqual(withoutSolRing);
    expect(await names("f:pd")).toEqual(await names("f:penny"));
    expect(await names("f:s")).toEqual(["Bloom Tender", EMERITUS, "Plains"]);
    expect(await names("f:t2")).toEqual(["Bloom Tender", EMERITUS, "Plains"]);
    expect(await names("f:m")).toEqual(withoutSolRing);
    expect(await names("f:l")).toEqual(withoutSolRing);
    expect(await names("f:v")).toEqual(NOT_TOKENS);
    expect(await names("f:1")).toEqual(NOT_TOKENS);
    expect(await names("f:p")).toEqual(["Cloud Sprite", "Plains"]);
    expect(await names("f:pdh")).toEqual(["Cloud Sprite", "Plains"]);
    // Shortcuts no 2017 list names, found by trying every one- and two-letter value.
    expect(await names("f:1.5")).toEqual(withoutSolRing);
    expect(await names("f:ch")).toEqual(NOT_TOKENS);
    expect(await names("f:ok")).toEqual(withoutSolRing);
    expect(await names("f:ex")).toEqual(["Bloom Tender", EMERITUS, "Plains"]);
  });

  it("is rejected by a minus sign", async () => {
    expect(await names("-f:modern")).toEqual(["Elemental", "Elk", "Sol Ring"]);
  });

  it("ignores an unknown format, another comparison or a pattern, with a warning", async () => {
    // Scryfall: `t:pest f:zzz` finds the Pests and warns "Unknown game format “zzz”";
    // f!=modern and f>modern find nothing; f:/modern/ is ignored (Oct 30, 2026).
    await expectIgnored("f:zzz", 'unknown value "zzz" for f:');
    await expectIgnored("f:extended", 'unknown value "extended" for f:');
    await expectIgnored("f!=modern", 'f: takes only ":", "="');
    await expectIgnored("f:/modern/", "f: takes no pattern");
  });
});

describe("banned and restricted", () => {
  it("find cards banned or restricted in the format, by any of its spellings", async () => {
    expect(await names("banned:legacy")).toEqual(["Sol Ring"]);
    expect(await names("banned:l")).toEqual(["Sol Ring"]);
    expect(await names("banned:tlr")).toEqual(["Sol Ring"]);
    expect(await names("banned:vintage")).toEqual([]);
    expect(await names("restricted:vintage")).toEqual(["Sol Ring"]);
    // Scryfall: restricted:1 finds the 52 cards restricted:vintage does (Oct 30, 2026).
    expect(await names("restricted=1")).toEqual(["Sol Ring"]);
    expect(await names("restricted:legacy")).toEqual([]);
  });

  it("ignore an unknown format, another comparison or a pattern, with a warning", async () => {
    // Scryfall: `t:pest banned:zzz` warns "Unknown constructed format “zzz”" (Oct 30, 2026).
    await expectIgnored("banned:zzz", 'unknown value "zzz" for banned:');
    await expectIgnored("restricted:zzz", 'unknown value "zzz" for restricted:');
    await expectIgnored("banned!=modern", 'banned: takes only ":", "="');
    await expectIgnored("restricted:/vintage/", "restricted: takes no pattern");
  });
});

describe("game", () => {
  it("finds paper printings that are also in that game", async () => {
    // Our data holds only paper printings (decision 31).
    expect(await names("game:arena")).toEqual(["Bloom Tender", "Jace, the Mind Sculptor"]);
    expect(await printings("game:ARENA")).toEqual([
      "Bloom Tender ecl 166",
      "Jace, the Mind Sculptor wwk 31",
    ]);
    expect(await names("game=mtgo")).toEqual([
      "Bloom Tender",
      "Cloud Sprite",
      "Jace, the Mind Sculptor",
      "Pestilence Demon",
      "Plains",
      "Sol Ring",
    ]);
    // A card is found by its printings that aren't on Magic Online.
    expect(await printings("-game:mtgo")).toEqual([
      "Bloom Tender pecl 166p",
      "Elemental tecc 2",
      "Elk tecl 2",
      `${EMERITUS} psos 113p`,
      "Pestilence Demon proe 124★",
    ]);
    expect(await names("game:paper")).toHaveLength(9);
  });

  it("finds nothing for Scryfall's other games, with no warning", async () => {
    // Scryfall: game:astral and game:sega find nothing, with no warning (Oct 30, 2026).
    expect(await names("game:astral")).toEqual([]);
    expect((await find("game:sega")).warnings).toEqual([]);
  });

  it("ignores an unknown game, another comparison or a pattern, with a warning", async () => {
    // Scryfall: `t:pest game:zzz` warns "Unknown game `zzz`" (Oct 30, 2026).
    await expectIgnored("game:zzz", 'unknown value "zzz" for game:');
    await expectIgnored("game!=arena", 'game: takes only ":", "="');
    await expectIgnored("game:/arena/", "game: takes no pattern");
  });
});
