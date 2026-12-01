import { describe, expect, it } from "vitest";
import { SET_NICKNAMES, squashed } from "@/db/search/set-nicknames";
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

describe("s (set)", () => {
  it("finds printings in that set, by any of its spellings, whatever its capitals", async () => {
    expect(await printings("s:10e")).toEqual(["Cloud Sprite 10e 75"]);
    expect(await printings("e:ROE")).toEqual(["Pestilence Demon roe 124"]);
    expect(await printings("set:proe")).toEqual(["Pestilence Demon proe 124★"]);
    expect(await printings("edition=pecl")).toEqual(["Bloom Tender pecl 166p"]);
    expect(await names("s:ecl or s:ecc")).toEqual(["Bloom Tender", "Sol Ring"]);
  });

  it("reads a set code without its underscores and hyphens, as Scryfall's s: does", async () => {
    // Scryfall: t:dragon s:dt_k, s:d-t-k, e:dt_k, s_et:dtk and s:"dt_k" give s:dtk's 26
    // cards (Nov 23, 2026).
    expect(await printings("s:1_0e")).toEqual(["Cloud Sprite 10e 75"]);
    expect(await printings("e:R-O-E")).toEqual(["Pestilence Demon roe 124"]);
    expect(await printings("s_et:proe")).toEqual(["Pestilence Demon proe 124★"]);
    expect(await printings('s:"1_0e"')).toEqual(["Cloud Sprite 10e 75"]);
    expect(await printings('"pestilence demon" -s:r_oe')).toEqual(["Pestilence Demon proe 124★"]);
  });

  it("reads a set code or name without a dot, a dash, a quote mark or a space in quotes (#608)", async () => {
    // Scryfall: t:dragon s:d.tk, s:"d tk", s:‘d—tk’, s:d'tk and S:D.TK give s:dtk's 26
    // cards, and s:"dragons of tarkir" and s:dragons.of.tarkir too; s:d,tk and s:d:tk
    // find nothing; t:elf s:"duel decks elves vs goblins" gives dd1's 19, and
    // s:"Duel Decks: Elves vs. Goblins" and s:"duel decks: elves vs goblins" nothing, as
    // the colon stays (Nov 24, 2026).
    // A tab or a no-break space in quotes too: s:"d<tab>tk" gives the 26 (Nov 27, 2026;
    // LOC-150).
    for (const text of [
      "s:1.0e",
      's:"1 0e"',
      "e:‘1—0e’",
      "s:10e.",
      "S:1'0E",
      's:"1\t0e"',
      's:"1\u00a00e"',
    ]) {
      expect(await printings(text), text).toEqual(["Cloud Sprite 10e 75"]);
    }
    expect(await printings("s:Rise.of.the.Eldrazi")).toEqual(["Pestilence Demon roe 124"]);
    expect(await printings('"pestilence demon" -s:r.oe')).toEqual(["Pestilence Demon proe 124★"]);
    expect(await names("s:1,0e")).toEqual([]);
    expect(await names('s:"Rise: of the Eldrazi"')).toEqual([]);
  });

  it("takes a set's whole name too, whatever its capitals", async () => {
    // Scryfall: s:zendikar gives zen's 269 printings, e:"rise of the eldrazi" roe's
    // 248, and s:zendi nothing (Oct 30, 2026).
    expect(await printings('e:"rise of the eldrazi"')).toEqual(["Pestilence Demon roe 124"]);
    expect(await printings('set="Tenth Edition"')).toEqual(["Cloud Sprite 10e 75"]);
    expect(await names("s:zendi")).toEqual([]);
  });

  it("reads æ as ae in a set name", async () => {
    await loadPrintings(
      database,
      firstPrintLines.filter((line) => line.includes('"set": "aer"')),
    );
    expect(await printings('s:"æther revolt"')).toEqual(["Trophy Mage aer 48"]);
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

  it("searches a name for another comparison and warns on a colon pattern", async () => {
    await expectNameSearch("s>roe", "sroe");
    await expectNameSearch("set!=roe", "set=roe");
    await expectIgnored("s:/ro/", "s: takes no pattern");
  });
});

describe("s: with sets between commas (#635)", () => {
  const both = ["Cloud Sprite 10e 75", "Pestilence Demon roe 124"];

  it("finds the printings in any of the sets, each named as s: names one", async () => {
    // Scryfall: t:dragon s:dtk,m19, e:, set:, edition:, S:DTK,M19, s=, s:d.tk,m19,
    // s:"dtk, m19", s:dragons,m19 and s:"dragons of tarkir,m19" give s:dtk's 26 cards and
    // s:m19's 13, 39 in all, as (s:dtk or s:m19) does (Nov 24, 2026).
    for (const text of [
      "s:10e,roe",
      "e:ROE,10E",
      "set=10e,roe",
      's:"10e, roe"',
      "s:1.0e,r_oe",
      "edition:tenth,riseoftheeldrazi",
      's:"tenth,rise of the eldrazi"',
    ]) {
      expect(await printings(text), text).toEqual(both);
    }
  });

  it("finds nothing for a set no printing has, and leaves out a comma at the end", async () => {
    // Scryfall: t:dragon s:dtk,zzz, s:dtk,, s:"dtk," and s:dtk,. give s:dtk's 26, and
    // s:"Warhammer 40,000 Commander" nothing, as s:warhammer40000commander gives 286
    // (Nov 24, 2026).
    for (const text of ["s:10e,zzz", "s:10e,", 's:"10e,"', "s:10e,,", "s:10e,."]) {
      expect(await printings(text), text).toEqual(["Cloud Sprite 10e 75"]);
      expect((await find(text)).warnings, text).toEqual([]);
    }
    expect(await names('s:"Rise of the, Eldrazi"')).toEqual([]);
  });

  it("is rejected by a minus sign as one set is", async () => {
    // Scryfall: t:dragon -s:dtk,m19 gives 424 cards, as -s:dtk does: 4 of its dragons
    // have no printing outside dtk and m19 (Nov 24, 2026).
    expect(await printings('"pestilence demon" -s:roe,10e')).toEqual([
      "Pestilence Demon proe 124★",
    ]);
  });

  it("reads a set made only of marks as naming no set, with no warning", async () => {
    // Scryfall: t:dragon s: of each mark below, s:'"', s:'.', s:“.”, s:‘.’ and s:" . " give
    // nothing, with no warning, and so do e:., set:_ and edition:-; s:.,dtk, s:_,dtk,
    // s:dtk,. and s:dtk,_ give s:dtk's 26; s:dtk,.,m19 gives 39, as do s:dtk,-,m19 and the
    // same with –, —, ', ’, ”, .., --, ! or :, s:'dtk,",m19', s:"dtk,.,m19",
    // s:'dtk,.,m19', s:"dtk, . ,m19" and e:dtk,.,m19; -s:. gives t:dragon's 428, and
    // -s:dtk,.,m19 and -e:.,dtk 424 (Nov 24, 2026).
    for (const mark of [".", "_", "-", "–", "—", "'", "‘", "’", "“", "”", "..", "!"]) {
      for (const text of [`s:${mark}`, `e:${mark}`]) {
        expect(await names(text), text).toEqual([]);
        expect((await find(text)).warnings, text).toEqual([]);
      }
      expect(await printings(`s:${mark},10e`), mark).toEqual(["Cloud Sprite 10e 75"]);
      expect(await printings(`set:10e,${mark}`), mark).toEqual(["Cloud Sprite 10e 75"]);
      expect(await printings(`s:10e,${mark},roe`), mark).toEqual(both);
    }
    for (const text of [`s:'"'`, "s:'.'", "s:“.”", "s:‘.’", 's:" . "']) {
      expect(await names(text), text).toEqual([]);
      expect((await find(text)).warnings, text).toEqual([]);
    }
    for (const text of [
      "s:10e,--,roe",
      "s:10e,:,roe",
      `s:'10e,",roe'`,
      's:"10e,.,roe"',
      "s:'10e,.,roe'",
      's:"10e, . ,roe"',
    ]) {
      expect(await printings(text), text).toEqual(both);
    }
    expect(await names('"pestilence demon" -s:.')).toEqual(["Pestilence Demon"]);
    expect((await find('"pestilence demon" -s:.')).warnings).toEqual([]);
    expect(await printings('"pestilence demon" -s:roe,.,10e')).toEqual([
      "Pestilence Demon proe 124★",
    ]);
  });

  it("ignores a set left blank, with a warning", async () => {
    // Scryfall: t:dragon s:,dtk, -s:,dtk, s:dtk,,m19 and s:, give t:dragon's 428 cards,
    // "You must provide at least one set code", and so do s:" ", s:"  ", set:" ",
    // -s:" ", s:"dtk, ,m19", edition:"dtk, ,m19", -s:"dtk, ,m19", s:" ,dtk", s:"dtk, "
    // and s:"dtk, , ", and s:"dtk, ,m19" with a tab or a no-break space for its middle
    // space; s:"dtk ," gives s:dtk's 26 (Nov 24, 2026).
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
      ['s:"10e, ,roe"', "10e, ,roe"],
    ];
    for (const [text, value] of blank) {
      await expectIgnored(text, `s: "${value}" leaves a set blank`);
    }
    expect(await printings('s:"10e ,"')).toEqual(["Cloud Sprite 10e 75"]);
    expect((await find('s:"10e ,"')).warnings).toEqual([]);
  });
});

describe("s: with Scryfall's set nicknames and squashed names (#167)", () => {
  it("takes a nickname Scryfall's s: takes for the set, by any set word", async () => {
    // Scryfall: s:tenth, e:TENTH and set:"tenth" give 10e's 368 cards, as s:10e does,
    // and s:10th nothing (Nov 3, 2026; src/db/search/set-nicknames.ts).
    for (const text of ["s:tenth", "e:TENTH", 'set:"tenth"', "edition=Tenth"]) {
      expect(await printings(text), text).toEqual(["Cloud Sprite 10e 75"]);
    }
    expect(await names("s:10th")).toEqual([]);
  });

  // A list compares each way of naming a set once, for all its sets (LOC-155).
  it("names each set of a list by its code, its name or its nickname", async () => {
    const both = ["Cloud Sprite", "Pestilence Demon"];
    for (const text of [
      "s:tenth,riseoftheeldrazi",
      "s:roe,tenth",
      's:"10e, rise of the eldrazi"',
    ]) {
      expect(await names(text), text).toEqual(both);
    }
    expect(await names("s:tenth,zzz")).toEqual(["Cloud Sprite"]);
    const neither = await printings("-s:tenth,riseoftheeldrazi");
    expect(neither.length).toBeGreaterThan(0);
    expect(neither).toEqual(await printings("-s:10e -s:roe"));
  });

  it("reads a nickname or name without its spaces, hyphens, underscores, dots and apostrophes", async () => {
    // Scryfall: s:khansoftarkir and s:"urzas saga" find the set, as do
    // s:Time.Spiral, s:time_spiral, s:"time-spiral", s:"al-pha" and s:"alpha,"; but
    // s:"al:pha", s:"al/pha" and s:"Alpha!" find nothing (Nov 3, 2026).
    for (const text of [
      "s:riseoftheeldrazi",
      's:"rise-of-the eldrazi"',
      "s:Rise_of_the.Eldrazi",
      's:"rise of the eldrazi,"',
      `s:"rise of the'eldrazi"`,
    ]) {
      expect(await names(text), text).toEqual(["Pestilence Demon"]);
    }
    expect(await names('s:"ten-th"')).toEqual(["Cloud Sprite"]);
    expect(await names('s:"rise:of the eldrazi"')).toEqual([]);
    expect(await names('s:"tenth!"')).toEqual([]);
  });

  it("drops a typed curly apostrophe too", async () => {
    // Scryfall: s:"urza’s saga" and s:"urza’ssaga" give usg's 335 cards (Nov 3, 2026),
    // and so do s:"urza‘s saga" and s:urza‘ssaga (Nov 23, 2026; #572).
    expect(await names('s:"rise of the’eldrazi"')).toEqual(["Pestilence Demon"]);
    expect(await names('s:"rise of the‘eldrazi"')).toEqual(["Pestilence Demon"]);
    expect(await names('in:"rise of the‘eldrazi"')).toEqual(["Pestilence Demon"]);
  });

  it("squashes a set's name without its slashes and ampersands, but not its brackets", async () => {
    // Scryfall: s:urlconventionpromos finds purl (URL/Convention Promos), as
    // s:summermagicedgar and s:globalseriesjiangyanggumuyanling find sum and gs1; but
    // s:thelistunfinityfoiledition finds nothing and s:"thelist(unfinityfoiledition)"
    // finds ulst, as s:"magic×duelmasterspromos" alone finds pmda. A slash typed in
    // the value stays: s:"url/conventionpromos" finds nothing (Nov 3, 2026). The
    // fixture's purl and ulst have no printing here, so in: shows which it knows.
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

  it("reads a backslash in the whole collector number as making the next character plain (LOC-37)", async () => {
    // Scryfall: s:pbro cn:"105\S" and s:pbro cn:\105s find 105s, as s:pbro cn:"105S"
    // does, and s:dmu cn:"1\0" finds 10, where s:dmu cn:"1\\0" finds nothing (Nov 27,
    // 2026).
    expect(await printings(String.raw`cn:"75\★"`)).toEqual(["Cloud Sprite 10e 75★"]);
    expect(await printings(String.raw`cn:"1\66P"`)).toEqual(["Bloom Tender pecl 166p"]);
    expect(await printings(String.raw`cn:"1\66"`)).toEqual(["Bloom Tender ecl 166"]);
    expect(await printings(String.raw`cn:\166p`)).toEqual(["Bloom Tender pecl 166p"]);
    for (const text of [String.raw`cn:"1\\66"`, String.raw`cn:"166\"`]) {
      const result = await find(text);
      expect(result.cards, text).toEqual([]);
      expect(result.warnings, text).toEqual([]);
    }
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

  it("takes collector: and collectornumber: as cn:", async () => {
    // Scryfall: s:atq collector:84a gives the 1 card cn:84a does, and s:lea collector>280
    // and collectornumber>280 the 10 cn>280 does (Nov 23, 2026).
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
    // A token set's printings are extras, which st: doesn't show (#98): Scryfall's
    // st:token gives 5 printings, its Dungeons, and 3,008 with extras (Oct 30, 2026).
    expect(await names("st:token")).toEqual([]);
    expect(await names("st:token t:token")).toEqual(["Elemental", "Elk"]);
    expect(await printings('"pestilence demon" -st:promo')).toEqual(["Pestilence Demon roe 124"]);
  });

  it("takes a set type with or without its underscores", async () => {
    // Scryfall: st:dueldeck and st:duel_deck each find 1,315 cards (Oct 30, 2026).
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
    expect(await printings("st:duel_deck")).toEqual(["Cloud Sprite tdd s1"]);
    expect(await printings("st:dueldeck")).toEqual(["Cloud Sprite tdd s1"]);
    // Scryfall: st:duel-deck and st:du_el_deck give st:dueldeck's 1,248 cards, and t:pest
    // st:expan_sion, s_t:expansion and set-type:expansion t:pest st:expansion's 7 (Nov
    // 23, 2026).
    expect(await printings("st:duel-deck")).toEqual(["Cloud Sprite tdd s1"]);
    expect(await printings("st:Du_El_Deck")).toEqual(["Cloud Sprite tdd s1"]);
    expect(await printings("set_type:duel_deck")).toEqual(["Cloud Sprite tdd s1"]);
    expect(await printings("settype:duel-deck")).toEqual(["Cloud Sprite tdd s1"]);
    expect(await printings("-st:-duel-deck s:tdd")).toEqual([]);
    // Scryfall: t:dragon st:"duel deck", st:duel.deck, st:duel—deck and st:‘duel deck’
    // give st:dueldeck's 17 cards, and st:duel,deck is ignored ("Unknown set type"; Nov
    // 24, 2026, #608).
    for (const text of ['st:"duel deck"', "st:duel.deck", "st:duel—deck", "st:‘Duel Deck’"]) {
      expect(await printings(text), text).toEqual(["Cloud Sprite tdd s1"]);
    }
    await expectIgnored("st:duel,deck", 'unknown value "duel,deck" for st:');
    expect(await names("st:draftinnovation")).toEqual([]);
  });

  it("ignores a set type Scryfall doesn't have, with a warning", async () => {
    // Scryfall: `st:zzz` warns "Unknown set type “zzz”" (Oct 30, 2026).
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
    expect(await names(`oracleid:${PESTILENCE_DEMON}`)).toEqual(["Pestilence Demon"]);
    expect(await names(`oracleid=${PESTILENCE_DEMON.toUpperCase()}`)).toEqual(["Pestilence Demon"]);
    expect(await names("oracleid:00000000-0000-4000-8000-000000000000")).toEqual([]);
  });

  it("keeps a printing with no oracle ID when negated", async () => {
    // A reversible card whose sides are different cards has none (decision 47).
    await loadPrintings(database, [twoCardReversibleLine()]);
    expect(await everyPrinting(`-oracleid:${PESTILENCE_DEMON}`)).toContain(
      "Mechtitan // Mechtitan sld s189",
    );
  });

  it("ignores a value that isn't an oracle ID, with a warning", async () => {
    // Scryfall: `oracleid:abc` warns "You must provide a valid v4 UUID." (Oct 30, 2026).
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
