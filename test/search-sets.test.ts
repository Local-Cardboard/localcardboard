import { describe, expect, it } from "vitest";
import { SET_NICKNAMES, squashed } from "@/db/search/set-nicknames";
import { expectNames } from "./search-data";
import {
  editedLine,
  firstPrintLines,
  loadPrintings,
  loadSets,
  markMissing,
  setIdOf,
  setListLines,
  setsLines,
  twoCardReversibleLine,
} from "./search-fixtures";
import {
  EMERITUS,
  database,
  everyPrinting,
  expectIgnored,
  expectNameSearch,
  find,
  names,
  printings,
  searchSetData,
} from "./search-set-data";

// Sets, collector numbers, set types and oracle IDs (#70), as Scryfall matches them
// (research note §1.6, §1.14 and §2). Each expected list is worked out by hand from
// the fixture printings' Scryfall data.

searchSetData();

const CLOUD_SPRITE = ["Cloud Sprite 10e 75"];
const PROMO_DEMON = ["Pestilence Demon proe 124★"];

// Each search finds these printings.
async function expectPrintings(texts: string[], expected: string[]) {
  for (const text of texts) expect(await printings(text), text).toEqual(expected);
}

// Each search finds no card, with no warning.
async function expectNone(texts: string[]) {
  for (const text of texts) {
    const result = await find(text);
    expect(result.cards, text).toEqual([]);
    expect(result.warnings, text).toEqual([]);
  }
}

describe("s (set)", () => {
  it("finds printings in that set, by any of its spellings, whatever its capitals", async () => {
    expect(await printings("s:10e")).toEqual(CLOUD_SPRITE);
    expect(await printings("e:ROE")).toEqual(["Pestilence Demon roe 124"]);
    expect(await printings("set:proe")).toEqual(PROMO_DEMON);
    expect(await printings("edition=pecl")).toEqual(["Bloom Tender pecl 166p"]);
    expect(await names("s:ecl or s:ecc")).toEqual(["Bloom Tender", "Sol Ring"]);
  });

  it("reads a set code without its underscores and hyphens, as Scryfall's s: does", async () => {
    await expectPrintings(["s:1_0e", 's:"1_0e"'], CLOUD_SPRITE);
    expect(await printings("e:R-O-E")).toEqual(["Pestilence Demon roe 124"]);
    await expectPrintings(["s_et:proe", '"pestilence demon" -s:r_oe'], PROMO_DEMON);
  });

  // As on Scryfall (#608, LOC-150), where a colon stays in the name.
  it("reads a set code or name without a dot, a dash, a quote mark or a space in quotes (#608)", async () => {
    await expectPrintings(
      [...["s:1.0e", 's:"1 0e"', "e:‘1—0e’", "s:10e.", "S:1'0E", 's:"1\t0e"', 's:"1\u00a00e"']],
      CLOUD_SPRITE,
    );
    expect(await printings("s:Rise.of.the.Eldrazi")).toEqual(["Pestilence Demon roe 124"]);
    expect(await printings('"pestilence demon" -s:r.oe')).toEqual(PROMO_DEMON);
    await expectNames(["s:1,0e", 's:"Rise: of the Eldrazi"'], []);
  });

  it("takes a set's whole name too, whatever its capitals", async () => {
    expect(await printings('e:"rise of the eldrazi"')).toEqual(["Pestilence Demon roe 124"]);
    expect(await printings('set="Tenth Edition"')).toEqual(CLOUD_SPRITE);
    expect(await names("s:zendi")).toEqual([]);
  });

  it("reads æ as ae in a set name", async () => {
    await loadPrintings(
      database,
      firstPrintLines.filter((line) => line.includes('"set": "aer"')),
    );
    expect(await printings('s:"æther revolt"')).toEqual(["Trophy Mage aer 48"]);
  });

  // As on Scryfall, with no warning.
  it("finds nothing for a set code no printing has", async () => {
    expect(await names("s:zzz")).toEqual([]);
    expect((await find("s:zzz")).warnings).toEqual([]);
  });

  it("is rejected by a minus sign", async () => {
    expect(await names('"pestilence demon" -s:roe')).toEqual(["Pestilence Demon"]);
    expect(await printings('"pestilence demon" -s:proe')).toEqual(["Pestilence Demon roe 124"]);
  });

  it("searches a name for another comparison and warns on a colon pattern", async () => {
    await expectNameSearch("s>roe", "sroe");
    await expectNameSearch("set!=roe", "set=roe");
    await expectIgnored("s:/ro/", "s: takes no pattern");
  });
});

// As on Scryfall: each list finds what the sets joined by or find.
describe("s: with sets between commas (#635)", () => {
  const both = ["Cloud Sprite 10e 75", "Pestilence Demon roe 124"];

  it("finds the printings in any of the sets, each named as s: names one", async () => {
    await expectPrintings(
      [
        ...["s:10e,roe", "e:ROE,10E", "set=10e,roe", 's:"10e, roe"', "s:1.0e,r_oe"],
        ...["edition:tenth,riseoftheeldrazi", 's:"tenth,rise of the eldrazi"'],
      ],
      both,
    );
  });

  it("finds nothing for a set no printing has, and leaves out a comma at the end", async () => {
    for (const text of ["s:10e,zzz", "s:10e,", 's:"10e,"', "s:10e,,", "s:10e,."]) {
      expect(await printings(text), text).toEqual(CLOUD_SPRITE);
      expect((await find(text)).warnings, text).toEqual([]);
    }
    expect(await names('s:"Rise of the, Eldrazi"')).toEqual([]);
  });

  it("is rejected by a minus sign as one set is", async () => {
    expect(await printings('"pestilence demon" -s:roe,10e')).toEqual(PROMO_DEMON);
  });

  it("reads a set made only of marks as naming no set, with no warning", async () => {
    for (const mark of [".", "_", "-", "–", "—", "'", "‘", "’", "“", "”", "..", "!"]) {
      for (const text of [`s:${mark}`, `e:${mark}`]) {
        expect(await names(text), text).toEqual([]);
        expect((await find(text)).warnings, text).toEqual([]);
      }
      await expectPrintings([`s:${mark},10e`, `set:10e,${mark}`], CLOUD_SPRITE);
      expect(await printings(`s:10e,${mark},roe`), mark).toEqual(both);
    }
    for (const text of [`s:'"'`, "s:'.'", "s:“.”", "s:‘.’", 's:" . "']) {
      expect(await names(text), text).toEqual([]);
      expect((await find(text)).warnings, text).toEqual([]);
    }
    await expectPrintings(
      [
        ...["s:10e,--,roe", "s:10e,:,roe", `s:'10e,",roe'`, 's:"10e,.,roe"', "s:'10e,.,roe'"],
        ...['s:"10e, . ,roe"'],
      ],
      both,
    );
    expect(await names('"pestilence demon" -s:.')).toEqual(["Pestilence Demon"]);
    expect((await find('"pestilence demon" -s:.')).warnings).toEqual([]);
    expect(await printings('"pestilence demon" -s:roe,.,10e')).toEqual(PROMO_DEMON);
  });

  // As on Scryfall: "You must provide at least one set code".
  it("ignores a set left blank, with a warning", async () => {
    const blank: [string, string][] = [
      ["s:,10e", ",10e"],
      ["-s:,10e", ",10e"],
      ["e:10e,,roe", "10e,,roe"],
      ["s:,", ","],
      ['s:" "', " "],
      ['s:"  "', "  "],
      ['set:" "', " "],
      ['-s:" "', " "],
      ['s:"10e, ,roe"', "10e, ,roe"],
      ['edition:"10e, ,roe"', "10e, ,roe"],
      ['s:" ,10e"', " ,10e"],
      ['s:"10e, "', "10e, "],
      ['s:"10e, , "', "10e, , "],
      ['s:"10e,\t,roe"', "10e,\t,roe"],
      ['s:"10e,\u00a0,roe"', "10e,\u00a0,roe"],
    ] as [string, string][];
    for (const [text, value] of blank) {
      await expectIgnored(text, `s: "${value}" leaves a set blank`);
    }
    expect(await printings('s:"10e ,"')).toEqual(CLOUD_SPRITE);
    expect((await find('s:"10e ,"')).warnings).toEqual([]);
  });
});

describe("s: with Scryfall's set nicknames and squashed names (#167)", () => {
  // src/db/search/set-nicknames.ts.
  it("takes a nickname Scryfall's s: takes for the set, by any set word", async () => {
    await expectPrintings(["s:tenth", "e:TENTH", 'set:"tenth"', "edition=Tenth"], CLOUD_SPRITE);
    expect(await names("s:10th")).toEqual([]);
  });

  // A list compares each way of naming a set once, for all its sets (LOC-155).
  it("names each set of a list by its code, its name or its nickname", async () => {
    await expectNames(
      ["s:tenth,riseoftheeldrazi", "s:roe,tenth", 's:"10e, rise of the eldrazi"'],
      ["Cloud Sprite", "Pestilence Demon"],
    );
    expect(await names("s:tenth,zzz")).toEqual(["Cloud Sprite"]);
    const neither = await printings("-s:tenth,riseoftheeldrazi");
    expect(neither.length).toBeGreaterThan(0);
    expect(neither).toEqual(await printings("-s:10e -s:roe"));
  });

  // As on Scryfall: a colon, a slash or ! stays.
  it("reads a nickname or name without its spaces, hyphens, underscores, dots and apostrophes", async () => {
    await expectNames(
      [
        ...["s:riseoftheeldrazi", 's:"rise-of-the eldrazi"', "s:Rise_of_the.Eldrazi"],
        ...['s:"rise of the eldrazi,"', `s:"rise of the'eldrazi"`],
      ],
      ["Pestilence Demon"],
    );
    expect(await names('s:"ten-th"')).toEqual(["Cloud Sprite"]);
    await expectNames(['s:"rise:of the eldrazi"', 's:"tenth!"'], []);
  });

  // As on Scryfall (#572).
  it("drops a typed curly apostrophe too", async () => {
    await expectNames(
      ['s:"rise of the’eldrazi"', 's:"rise of the‘eldrazi"', 'in:"rise of the‘eldrazi"'],
      ["Pestilence Demon"],
    );
  });

  // As on Scryfall, which finds purl (URL/Convention Promos) by s:urlconventionpromos and
  // ulst by s:"thelist(unfinityfoiledition)"; a slash typed in the value stays. The
  // fixture's purl and ulst have no printing here, so in: shows which it knows.
  it("squashes a set's name without its slashes and ampersands, but not its brackets", async () => {
    for (const text of ["in:urlconventionpromos", 'in:"thelist(unfinityfoiledition)"']) {
      expect((await find(text)).warnings, text).toEqual([]);
    }
    const reason = (value: string) =>
      `in: "${value}" isn't a set, set type, game, rarity or language`;
    await expectIgnored('in:"url/conventionpromos"', reason("url/conventionpromos"));
    await expectIgnored("in:thelistunfinityfoiledition", reason("thelistunfinityfoiledition"));
  });

  it("lists each nickname once, as setNicknameOf reads a value", () => {
    const nicknames = Object.values(SET_NICKNAMES).flat();
    expect(nicknames.filter((nickname) => squashed(nickname) !== nickname)).toEqual([]);
    expect(new Set(nicknames).size).toBe(nicknames.length);
  });
});

// As on Scryfall.
describe("cn (collector number)", () => {
  it("matches a number by the digits in the collector number", async () => {
    expect(await printings("cn:75")).toEqual(CLOUD_SPRITE);
    expect(await names("s:10e cn=75")).toEqual(["Cloud Sprite"]);
    expect(await printings("s:proe number:124")).toEqual(PROMO_DEMON);
    expect(await printings("cn=113")).toEqual([`${EMERITUS} psos 113p`]);
    expect(await printings("cn:233")).toEqual(["Plains zen 233a"]);
    expect(await printings("s:pecl cn:0166")).toEqual(["Bloom Tender pecl 166p"]);
  });

  it("takes ranges, comparing those numbers", async () => {
    expect(await names("cn>=124 cn<=166")).toEqual(["Bloom Tender", "Pestilence Demon"]);
    expect(await printings("s:proe cn>123 cn<125")).toEqual(PROMO_DEMON);
    expect(await names("cn>166")).toEqual(["Plains"]);
    expect(await names("cn>2 cn<75")).toEqual(["Jace, the Mind Sculptor", "Sol Ring"]);
    await expectNames(["s:10e cn<75", "s:10e cn!=75"], []);
    expect(await printings("s:proe cn!=75")).toEqual(PROMO_DEMON);
  });

  it("joins every digit into one number, and counts no digits as 0", async () => {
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
    expect(await printings("s:proe cn>123.5 cn<124.5")).toEqual(PROMO_DEMON);
    await expectNames(["s:10e cn=75.0", "s:10e cn>-1", "s:10e cn>.5"], ["Cloud Sprite"]);
    expect(await names("s:10e cn=-75")).toEqual([]);
    await expectNone(["s:10e cn=+75", "s:10e cn>+5"]);
  });

  it("matches anything but a number as the whole collector number, ignoring capitals", async () => {
    expect(await printings('cn:"75★"')).toEqual(["Cloud Sprite 10e 75★"]);
    expect(await printings('cn="166P"')).toEqual(["Bloom Tender pecl 166p"]);
    expect(await printings('cn:"166"')).toEqual(["Bloom Tender ecl 166"]);
    expect(await printings('cn:"233A"')).toEqual(["Plains zen 233a"]);
    expect(await names('cn:"233b"')).toEqual([]);
  });

  it("reads a backslash in the whole collector number as making the next character plain (LOC-37)", async () => {
    expect(await printings(String.raw`cn:"75\★"`)).toEqual(["Cloud Sprite 10e 75★"]);
    await expectPrintings(
      [String.raw`cn:"1\66P"`, String.raw`cn:\166p`],
      ["Bloom Tender pecl 166p"],
    );
    expect(await printings(String.raw`cn:"1\66"`)).toEqual(["Bloom Tender ecl 166"]);
    await expectNone([String.raw`cn:"1\\66"`, String.raw`cn:"166\"`]);
  });

  it("reads the letters after a plain number as a name word, unless it has its own minus sign", async () => {
    expect(await printings("cn:233A")).toEqual(["Plains zen 233a"]);
    expect(await names("cn:124e")).toEqual(["Pestilence Demon"]);
    await expectNames(["cn:166p", "cn:75★"], []);
    expect(await printings("s:10e -cn:75★")).toEqual(CLOUD_SPRITE);
  });

  it("finds nothing for any other comparison with anything but a number", async () => {
    await expectNone(['cn>"124"', "cn>abc", 'cn!="75★"', 'cn<="233a"']);
  });

  it("takes no pattern", async () => {
    await expectIgnored("cn:/1/", "cn: takes no pattern");
  });

  it("takes collector: and collectornumber: as cn:", async () => {
    expect(await printings("collector:75")).toEqual(await printings("cn:75"));
    expect(await printings("collectornumber=113")).toEqual(await printings("cn=113"));
    expect(await names("collector>=124 collector<=166")).toEqual(await names("cn>=124 cn<=166"));
    expect(await printings('collector:"75★"')).toEqual(await printings('cn:"75★"'));
    expect((await find("collector:75")).warnings).toEqual([]);
  });
});

describe("st (set type)", () => {
  it("finds printings whose set has that set type", async () => {
    expect(await names("st:core")).toEqual(["Cloud Sprite"]);
    expect(await names("st:expansion")).toEqual([
      ...["Bloom Tender", "Jace, the Mind Sculptor", "Pestilence Demon", "Plains"],
    ]);
    expect(await printings("st=PROMO")).toEqual([
      ...["Bloom Tender pecl 166p", `${EMERITUS} psos 113p`, "Pestilence Demon proe 124★"],
    ]);
    expect(await names("st:commander")).toEqual(["Sol Ring"]);
    // A token set's printings are extras, which st: doesn't show (#98).
    expect(await names("st:token")).toEqual([]);
    expect(await names("st:token t:token")).toEqual(["Elemental", "Elk"]);
    expect(await printings('"pestilence demon" -st:promo')).toEqual(["Pestilence Demon roe 124"]);
  });

  // As on Scryfall (#608), which ignores st:duel,deck: "Unknown set type".
  it("takes a set type with or without its underscores", async () => {
    await loadSets(database, [
      JSON.stringify({
        ...(JSON.parse(setListLines[0]!) as Record<string, unknown>),
        id: setIdOf("tdd"),
        code: "tdd",
        set_type: "duel_deck",
      }),
    ]);
    const [cloudSprite] = setsLines.filter((line) => line.includes('"name": "Cloud Sprite"'));
    await loadPrintings(database, [editedLine(cloudSprite!, 1, { set: "tdd" })]);
    await expectPrintings(
      [
        ...["st:duel_deck", "st:dueldeck", "st:duel-deck", "st:Du_El_Deck", "set_type:duel_deck"],
        ...["settype:duel-deck", 'st:"duel deck"', "st:duel.deck", "st:duel—deck"],
        ...["st:‘Duel Deck’"],
      ],
      ["Cloud Sprite tdd s1"],
    );
    expect(await printings("-st:-duel-deck s:tdd")).toEqual([]);
    await expectIgnored("st:duel,deck", 'unknown value "duel,deck" for st:');
    expect(await names("st:draftinnovation")).toEqual([]);
  });

  // As on Scryfall: "Unknown set type “zzz”".
  it("ignores a set type Scryfall doesn't have, with a warning", async () => {
    await expectIgnored("st:zzz", 'unknown value "zzz" for st:');
  });

  it("searches a name for another comparison and warns on a pattern", async () => {
    await expectNameSearch("st>core", "stcore");
    await expectIgnored("st:/core/", "st: takes no pattern");
  });
});

describe("oracleid", () => {
  const PESTILENCE_DEMON = "2572add6-c0b1-44bd-8713-1e94e3fe69d6";

  it("finds the card with that oracle ID, whatever its capitals", async () => {
    await expectNames(
      [`oracleid:${PESTILENCE_DEMON}`, `oracleid=${PESTILENCE_DEMON.toUpperCase()}`],
      ["Pestilence Demon"],
    );
    expect(await names("oracleid:00000000-0000-4000-8000-000000000000")).toEqual([]);
  });

  it("keeps a printing with no oracle ID when negated", async () => {
    // A reversible card whose sides are different cards has none (decision 47).
    await loadPrintings(database, [twoCardReversibleLine()]);
    expect(await everyPrinting(`-oracleid:${PESTILENCE_DEMON}`)).toContain(
      "Mechtitan // Mechtitan sld s189",
    );
  });

  // As on Scryfall: "You must provide a valid v4 UUID."
  it("ignores a value that isn't an oracle ID, with a warning", async () => {
    await expectIgnored("oracleid:abc", 'oracleid: "abc" isn\'t an oracle ID');
    await expectNameSearch(`oracleid!=${PESTILENCE_DEMON}`, `oracleid=${PESTILENCE_DEMON}`);
  });
});

describe("a missing printing (decision 33)", () => {
  // The fixture printing in `set` at `number`.
  const idAt = (set: string, number: string) =>
    setsLines
      .map((line) => JSON.parse(line) as { id: string; set: string; collector_number: string })
      .find((printing) => printing.set === set && printing.collector_number === number)!.id;

  it("matches no search, even one naming its set and collector number", async () => {
    await markMissing(database, [idAt("roe", "124"), idAt("10e", "75")]);
    expect(await printings("s:roe cn:124")).toEqual([]);
    expect(await printings("s:roe")).toEqual([]);
    // Cloud Sprite's other 10e printing, 75★, is still listed.
    expect(await printings("s:10e cn:75")).toEqual(["Cloud Sprite 10e 75★"]);
  });
});
