import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { setShape } from "@/lib/scryfall/shapes";
import { database, find, names, searchData } from "./search-data";
import {
  criteriaLines,
  extrasLines,
  extrasSetLines,
  layoutLines,
  loadSets,
  markMissing,
  setIdOf,
  setKindLines,
  setKindSetLines,
} from "./search-fixtures";

// The extras search leaves out unless it names them (#98, decision 55), as Scryfall
// does (research note §2, "Extras"). Each expected list is worked out by hand from the
// fixture printings' Scryfall data.

const idOf = (line: string) => (JSON.parse(line) as { id: string }).id;
const lines = [...criteriaLines, ...layoutLines, ...setKindLines, ...extrasLines];
// The Superlatorium is in both criteriaLines and setKindLines.
const printings = lines.filter((line, i) => lines.findIndex((l) => idOf(l) === idOf(line)) === i);

searchData({
  sets: [...setKindSetLines, ...extrasSetLines],
  printings,
  control: "Gaea's Cradle",
});

// Every card in the fixtures, extras or not: no extra matches -is:alchemy, which
// finds every printing, so it shows only what the search would show by default.
const EVERYTHING = "-is:alchemy";

// One of each kind of extra, by the card's name.
const EXTRAS = [
  "Ajani Resolute Emblem", // An emblem
  "All in Good Time", // A scheme
  "Barrin", // A vanguard
  "Boulder Jockey", // A playtest card (mb2, masters)
  "Chaotic Aether", // A phenomenon
  "Dragon", // A token in a funny set (h17)
  "Emrakul, the Exigent Doom // Emrakul, the Exigent Doom", // An art-series card
  "Gifts Given", // A holiday card (hho)
  "Lhurgoyf", // A memorabilia printing (wc97)
  "Mechtitan // Mechtitan", // A token by its type line, reversible, in Secret Lair
  "Monster // Virtuous", // A flip Role token
  "Sol, Advocate Eternal", // A Heroes of the Realm card (ph18)
  "Soldier", // A token
  "Spirit Sorcerer Token", // A token by its type line, normal
  "Sticker sheet", // A sticker sheet outside the Un-sets (sld 335)
  "Storm Counter", // A helper card typed Card
  "Storm Crow", // A silver-bordered token (tust)
  "Tazeem", // A plane
  "The Convincing General", // A playtest card (unk)
  "The Ring // The Ring Tempts You", // A double-faced token
  "Treasure", // A gold-bordered token (hho)
];

// The cards shown by default: Un-set cards among them.
const SHOWN = [
  "A Good Day to Pie", // unf
  "Akki Lavarunner // Tok-Tok, Volcano Born",
  "Ancestral Hot Dog Minotaur", // sunf, a sticker sheet
  "Applejack", // sld, silver-bordered: a joke card outside a funny set
  "Blacker Lotus", // ugl; its olep printing is memorabilia
  "Bloomvine Regent // Claim Territory",
  "Bonecrusher Giant // Stomp",
  "Brisela, Voice of Nightmares",
  "Bruna, the Fading Light",
  "Bumper Cars", // unf, an Attraction
  "Cataclysmic Gearhulk",
  "Counterspell", // sld SCTLR: a playtest card legal in Vintage isn't a joke card
  "Crystalline Giant",
  "Cut // Ribbons",
  "Delver of Secrets // Insectile Aberration",
  "Disenchant",
  "Dungeon of the Mad Mage", // A Dungeon, in a memorabilia set
  "Éomer, Marshal of Rohan",
  "Fire // Ice",
  "Gaea's Cradle",
  "Gnome-Made Engine", // ust
  "Half-Kitten, Half-", // ust
  "Reality Ripple",
  "Rules Lawyer", // ust; its j17 printing is a joke promo
  "Settle the Score",
  "Student of Warfare",
  "Tangled Florahedron // Tangled Vale",
  "The Superlatorium", // unf
  "Variable Chaser // Arc of Fortune",
  "Wizard Class",
];

const byName = (a: string, b: string) => a.localeCompare(b);

// The card and the printing that represents it.
const printingsOf = async (text: string) =>
  (await find(text)).cards.map(
    (card) => `${card.name} ${card.printing.setCode} ${card.printing.collectorNumber}`,
  );

describe("extras", () => {
  it("are left out by default, and Un-set cards aren't", async () => {
    expect((await names(EVERYTHING)).sort(byName)).toEqual(SHOWN.sort(byName));
  });

  it("leave a card's other printings in", async () => {
    // Scryfall: !"Rules Lawyer" gives 1 printing of 3 (ust; not j17 or ulst) and
    // !"Blacker Lotus" 1 of 3 (ugl; not olep or sld 869) (Oct 30, 2026).
    expect(await printingsOf(`!"Rules Lawyer"`)).toEqual(["Rules Lawyer ust 20"]);
    expect(await printingsOf(`!"Blacker Lotus"`)).toEqual(["Blacker Lotus ugl 70"]);
  });

  it("show when the search names their type, for the whole search", async () => {
    // Scryfall: t:pest (t:token or t:creature) finds the playtest Pest with the tokens,
    // and t:goblin or t:emblem every extra Goblin (Oct 30, 2026).
    const types = ["token", "TOKEN", "emblem", "plane", "phenomenon", "scheme", "vanguard", "card"];
    for (const type of types) {
      expect(await names(`${EVERYTHING} t:${type}`), type).not.toEqual([]);
      expect((await names(`${EVERYTHING} or t:${type}`)).sort(byName), type).toEqual(
        [...SHOWN, ...EXTRAS].sort(byName),
      );
    }
  });

  it("include a sticker sheet outside the Un-sets, but not Unfinity's", async () => {
    // Scryfall: !"Sticker sheet" finds nothing, and its card with include:extras;
    // t:stickers gives the 48 Unfinity sticker sheets (sunf) and t:stickers
    // include:extras 50, Secret Lair's Sticker sheet among them (Nov 2, 2026, #158).
    expect(await names(`!"Sticker sheet"`)).toEqual([]);
    expect(await names(`!"Sticker sheet" include:extras`)).toEqual(["Sticker sheet"]);
    expect(await names("t:stickers")).toEqual(["Ancestral Hot Dog Minotaur"]);
    expect(await names("t:stickers include:extras")).toEqual([
      "Ancestral Hot Dog Minotaur",
      "Sticker sheet",
    ]);
    expect(await names("is:extra t:stickers")).toEqual(["Sticker sheet"]);
  });

  it("stay hidden when the type is negated, a pattern, part of a type, or a name word", async () => {
    // Scryfall: t:goblin -t:token, t:goblin or t:tok, t:goblin or t:/^token$/ and t:goblin
    // or t:"token creature" all leave out the extra Goblins (Oct 30, 2026). t>token is the
    // name word ttoken: !Soldier or !Lhurgoyf or (t>token !Dragon) finds Lhurgoyf alone,
    // and with t:token 25 cards (Nov 27, 2026; LOC-138).
    for (const text of [
      "-t:token",
      "t:tok",
      "t:/^token$/",
      `t:"token creature"`,
      "t>token",
      't<"token"',
    ]) {
      expect(await names(`!Soldier or !Lhurgoyf or (${text} !Dragon)`), text).toEqual([]);
    }
  });

  it("show for the is: words that find them, negated too, but is:funny only as is", async () => {
    // Scryfall: t:goblin or is:token, artseries, planar, dfc, oversized or playtest finds
    // every extra Goblin, and so does t:goblin -is:token (and the others); t:goblin
    // -is:funny doesn't (Oct 30, 2026). t:pest or is:thick gives 100 cards, is:thick's
    // 89 and t:pest's 11 with extras, and t:pest -is:thick 11 (Nov 23, 2026). With
    // date<2026-11-01, t:dragon is:surgefoil gives 11 and t:dragon -is:surgefoil
    // t:dragon's 467 with extras (428 without), as do is:surge, is:surge_foil,
    // has:surgefoil and not:surgefoil; t:pest or is:glossy gives 18, is:glossy's 7 and
    // t:pest's 11 with extras, and t:pest -is:glossy 11; t:pest or is:draculaseries 29,
    // and t:pest -is:draculaseries 11 (Nov 24, 2026).
    const lhurgoyf = ["Lhurgoyf"];
    const showing = [
      "token",
      "artseries",
      "planar",
      "dfc",
      "oversized",
      "playtest",
      "thick",
      "surgefoil",
      "surge",
      "surge_foil",
      "glossy",
      "draculaseries",
    ];
    for (const word of [...showing, "funny"]) {
      expect(await names(`!Lhurgoyf or is:${word}`), word).toEqual(
        expect.arrayContaining(lhurgoyf),
      );
    }
    for (const word of showing) {
      expect(await names(`!Lhurgoyf -is:${word}`), word).toEqual(lhurgoyf);
      expect(await names(`!Lhurgoyf not:${word}`), word).toEqual(lhurgoyf);
    }
    expect(await names(`!Lhurgoyf -is:funny`)).toEqual([]);
    expect(await names(`!Lhurgoyf is:memorabilia`)).toEqual([]);
    expect(await names(`!Lhurgoyf st:token`)).toEqual([]);
  });

  it("show for watermark and artist words, whatever their value, negated too", async () => {
    // Scryfall: wm:herospath gives 22 cards, 1 with -is:extra; -wm:orzhov t:dragon 467
    // and wm:nothing or t:pest 11, t:dragon's 428 and t:pest's 8 with extras (#159).
    // t:goblin -a:zzzzq and t:goblin or a:zzzzq give 576, t:goblin's 547 with extras
    // (#162). t:pest or wm=zzzzq and or a=zzzzq give 23 printings, t:pest's 14 with
    // extras; t:pest or wm!=orzhov and or a>avon, which both sides ignore, 14 (Nov 3).
    // Lhurgoyf's one fixture printing is a memorabilia one.
    for (const word of ["wm", "watermark", "a", "artist"]) {
      expect(await names(`!Lhurgoyf -${word}:zzzzq`), word).toEqual(["Lhurgoyf"]);
      expect(await names(`!Lhurgoyf or ${word}=zzzzq`), word).toEqual(["Lhurgoyf"]);
      expect(await names(`!Lhurgoyf or ${word}!=zzzzq`), word).toEqual([]);
    }
  });

  it("show for a collector number word with its own minus sign and : or =, whatever its value (LOC-34)", async () => {
    // Scryfall: t:pest -cn:1a, -cn:1, -cn:84a, -cn=1, -number:1a, -CN:1a, -Number:1,
    // -cn:"1a", -cn:'1a', -cn:zzz, -cn:+5, ‑cn:1 (a non-breaking hyphen) and (-cn:1)
    // give 11 cards, t:pest's 8 with extras, and so do t:pest (-cn:1 or t:creature),
    // ((-cn:5)) and -(-cn:5 t:goblin); t:pest -cn:5 or t:goblin gives 587, t:goblin or
    // t:pest's 555 with extras. t:pest -(cn:1a), -(cn:5 t:goblin), -cn>1, -cn<1,
    // -cn>=1, -cn<=1, -cn!=1, -cn: and -cn:/1/ (ignored), and -mv>=9, -pow>99 and
    // -year<1900 give 8 (Nov 27, 2026). Each value here leaves Lhurgoyf (sg309) in.
    const showing = [
      "-cn:zzzzq",
      "-cn:1",
      "-cn:1a",
      "-cn=1",
      "-number:zzzzq",
      "-CN:zzzzq",
      "-Number:1",
      '-cn:"zzzzq"',
      "-cn:'1a'",
      "-cn:+5",
      "\u2011cn:1",
      "(-cn:zzzzq)",
      "((-cn:zzzzq))",
      "(-cn:zzzzq or t:goblin)",
      "-(-cn:zzzzq t:goblin)",
    ];
    for (const text of showing) {
      expect(await names(`!Lhurgoyf ${text}`), text).toEqual(["Lhurgoyf"]);
    }
    expect(await names("!Soldier or -cn:zzzzq !Lhurgoyf")).toEqual(["Lhurgoyf", "Soldier"]);
    const hidden = [
      "-(cn:1a)",
      // Scryfall: t:pest -(cn:zzz) gives 8 cards, 11 with --extras, as -(cn:z zz)
      // (Nov 27, 2026; LOC-142).
      "-(cn:zzzzq)",
      "-(cn:5 t:goblin)",
      "-cn>99999",
      "-cn<1",
      "-cn>=99999",
      "-cn<=1",
      "-cn!=309",
      "-cn:",
      "-cn:/1/",
      "cn:309",
      "-mv>=99",
      "-pow>99",
      "-year<1900",
    ];
    for (const text of hidden) {
      expect(await names(`!Lhurgoyf ${text}`), text).toEqual([]);
      expect(await names(`!Lhurgoyf ${text} include:extras`), text).toEqual(["Lhurgoyf"]);
    }
  });

  it("show for a collector number word negated by a minus sign before brackets holding it alone (LOC-34)", async () => {
    // Scryfall's syntax guide makes -(cn:5) the same search as -cn:5 and -(-cn:5) as
    // cn:5 ("Negating Conditions"), and so does our reader, but Scryfall's results
    // don't: t:pest -(cn:1), -((cn:5)) and -(cn:1a) give 8 cards, and t:pest -(-cn:5)
    // finds the Pest token tstx 5, an extra, which t:pest cn:5 doesn't (Nov 27, 2026).
    // We follow the form a player types, -cn:5 (research note §2, "`cn:1a` and
    // `-cn:1a`").
    expect(await names("!Lhurgoyf -(cn:qqqqq)")).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf -((cn:qqqqq))")).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf -(-cn:309)")).toEqual([]);
    expect(await names("!Lhurgoyf -(-cn:309) include:extras")).toEqual(["Lhurgoyf"]);
  });

  it("show for a collector number word with : or = whose value is matched as a whole collector number (LOC-134)", async () => {
    // Scryfall: t:pest or cn:"zzz", cn="zzz", cn='zzz', cn:“zzz”, CN:"zzz", Number:"zzz",
    // cn:qqq, cn=t1, number:t1, cn:abc, cn:+5, cn:"+5", cn:★, cn:t-1 and (cn:"zzz") give
    // t:pest's 11 cards with extras, or more, without --extras too, and so do t:pest
    // -(cn:"zzz") and -(cn:"zzz" t:goblin); t:pest cn:"5" finds the Pest token tstx 5, an
    // extra, and t:pest cn:5 nothing. A value compared as a number shows none: t:pest or
    // cn:x, cn:*, cn:tou, cn:-1, cn:1.5, cn:1a (cn:1 a), cn:104★ (cn:104 ★) and
    // cn:xln-178 (cn:x ln-178) give fewer cards than with --extras, and so do cn>"zzz",
    // cn<"zzz" and cn!="zzz", read as name words (Nov 27, 2026). So do cn:z and cn:y,
    // 12 cards (91 with --extras) as cn:x, cn:zzz (cn:z zz) 8 (11) and cn:za (cn:z a)
    // 10 (78), as Scryfall reads a lone Y or Z as an X (LOC-142). No fixture printing has
    // any of these numbers but Lhurgoyf's wc97 sg309 and Storm Crow's tust 5, a token.
    const showing = [
      'cn:"zzzzq"',
      'cn="zzzzq"',
      "cn:'zzzzq'",
      "cn:“zzzzq”",
      'CN:"zzzzq"',
      'Number:"zzzzq"',
      "cn:qqqqq",
      "cn=qqqqq",
      "number:qqqqq",
      "cn:+5",
      'cn:"+5"',
      "cn:★",
      "cn:t-1",
      '(cn:"zzzzq")',
      '-(cn:"zzzzq" t:goblin)',
    ];
    for (const text of showing) {
      expect(await names(`!Lhurgoyf (${text} or -t:goblin)`), text).toEqual(["Lhurgoyf"]);
    }
    expect(await names("!Lhurgoyf cn:sg309")).toEqual(["Lhurgoyf"]);
    expect(await names('!Lhurgoyf cn:"SG309"')).toEqual(["Lhurgoyf"]);
    expect(await names('!"Storm Crow" cn:"5"')).toEqual(["Storm Crow"]);
    expect(await names('!"Storm Crow" cn:5')).toEqual([]);
    const hidden = [
      "cn:309",
      "cn:x",
      "cn:*",
      "cn:tou",
      "cn:-1",
      "cn:1.5",
      "cn:1a",
      "cn:104★",
      "cn:xln-178",
      "cn:z",
      "cn:Y",
      "cn:zzzzq",
      "cn=Zzzzq",
      "cn:za",
      'cn>"zzzzq"',
      'cn<"zzzzq"',
      'cn!="zzzzq"',
    ];
    for (const text of hidden) {
      expect(await names(`!Lhurgoyf (${text} or -t:goblin)`), text).toEqual([]);
      expect(await names(`!Lhurgoyf (${text} or -t:goblin) include:extras`), text).toEqual([
        "Lhurgoyf",
      ]);
    }
  });

  it("show for collector: with a value matched whole, which Scryfall ignores (LOC-134)", async () => {
    // Scryfall takes collector: as cn: for a number (s:atq collector:84a finds 84a), but
    // ignores it, with "Unknown keyword “collector”", for any other value: t:pest or
    // collector:"zzz", collector:'zzz' and collector:t1 give 8 cards, and s:atq
    // collector:"84a" all 85 (Nov 27, 2026). We read it as cn: for every value, so it
    // shows extras as cn:"zzz" does (research note §2, "`cn:1a` and `-cn:1a`").
    expect(await names('!Lhurgoyf (collector:"zzzzq" or -t:goblin)')).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf collectornumber:sg309")).toEqual(["Lhurgoyf"]);
  });

  it("show for layout:, whatever its value, negated too", async () => {
    // Scryfall: t:pest layout:normal finds the playtest Bin Chicken, an extra, and
    // t:pest -layout:token 9 cards, t:pest's 8 and Bin Chicken; layout:emblem 89 cards,
    // layout:adventure 159, is:adventure's 153 with extras (Nov 23, 2026).
    expect(await names("!Lhurgoyf layout:normal")).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf -layout:token")).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf or layout:battle")).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf or layout!=battle")).toEqual([]);
  });

  it("show for a name: pattern, negated too, but not a plain name or another pattern", async () => {
    // Scryfall: t:goblin name:/./, t:goblin -name:/^zzzzq$/ and t:goblin or
    // name:/^zzzzq$/ give 576, t:goblin's 547 with extras; name:bird 26 and !bird none,
    // as without the name word, and t:goblin o:/./ 538, ft:/./ 418 and t:/./ 547 (#160).
    expect(await names("!Lhurgoyf name:/./")).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf -name:/^zzzzq$/")).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf or name:/^zzzzq$/")).toEqual(["Lhurgoyf"]);
    for (const text of ["name:lhur", "-name:zzzzq", "o:/./ or -o:/./", "t:/./"]) {
      expect(await names(`!Lhurgoyf ${text}`), text).toEqual([]);
    }
    expect(await names("!Lhurgoyf or /zzzzq/")).toEqual([]);
  });

  it("show for five has: words, but not the other field words", async () => {
    // Scryfall: has:flavorname 524, has:related 6,673, has:back 1,423, has:tcgplayer
    // 35,226 and has:cardmarket 34,761, against 521, 5,695, 173, 33,323 and 33,328
    // with -is:extra; t:goblin -has:flavorname 576. has:flavor, artist, lights,
    // multiverseid, arenaid, mtgoid, illustration, printedtext, localizedname,
    // indicator, stamp and artists>=1 give the same with -is:extra (#159, #162, #163).
    for (const word of ["flavorname", "related", "back", "tcgplayer", "cardmarket", "watermark"]) {
      expect(await names(`!Lhurgoyf (has:${word} or not:${word})`), word).toEqual(["Lhurgoyf"]);
      expect(await names(`!Lhurgoyf (is:${word} or -is:${word})`), word).toEqual(["Lhurgoyf"]);
    }
    const others = [
      "flavor",
      "artist",
      "lights",
      "multiverseid",
      "arenaid",
      "mtgoid",
      "illustration",
      "printedtext",
      "localizedname",
      "indicator",
      "stamp",
    ];
    for (const word of others) {
      expect(await names(`!Lhurgoyf (has:${word} or not:${word})`), word).toEqual([]);
    }
    expect(await names("!Lhurgoyf artists>=1")).toEqual([]);
  });

  it("show with border:silver, but not when negated", async () => {
    // Scryfall: t:goblin or border:silver finds every extra Goblin; t:goblin
    // -border:silver and border:black don't (Oct 30, 2026).
    expect(await names(`!Lhurgoyf or border:silver`)).toEqual(expect.arrayContaining(["Lhurgoyf"]));
    expect(await names(`!Lhurgoyf -border:silver`)).toEqual([]);
    expect(await names(`!Lhurgoyf or border:black`)).not.toContain("Lhurgoyf");
  });

  it("show when the search names, by its code, a set with an extra", async () => {
    // Scryfall: s:hho finds Happy Holidays; t:goblin or s:tdmu, -s:tdmu, b:dmu or g:dmu
    // finds every extra Goblin, and t:goblin or s:dmu or s:ugl, whose sets have no
    // extra, none; nor does s:"Dominaria United Tokens", by name (Oct 30, 2026).
    expect(await names("s:hho")).toEqual(["Gifts Given", "Treasure"]);
    expect(await names("!Lhurgoyf or s:tust")).toEqual(["Lhurgoyf", "Storm Crow"]);
    expect(await names("!Lhurgoyf -s:tust")).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf or b:h17")).toEqual(["Dragon", "Lhurgoyf"]);
    expect(await names("!Lhurgoyf or s:ugl")).toEqual(["Blacker Lotus"]);
    expect(await names(`s:"Happy Holidays"`)).toEqual([]);
  });

  it("show for b: and g: naming a set with an extra by any name, but for s: by code alone (#167)", async () => {
    // Scryfall: s:sld gives 1,827 cards and s:secretlair 1,793 (1,827 with extras);
    // b:secretlair, b:"secret lair drop" and b:sld give 1,827, g:secretlair,
    // g:"secret lair drop" and g:sld 1,941 (Nov 3, 2026).
    const shownBySld = await names("s:sld");
    expect(shownBySld).toContain("Storm Counter");
    expect(await names("s:secretlair")).toEqual(await names("s:sld -is:extra"));
    expect(await names("s:secretlair")).not.toContain("Storm Counter");
    for (const text of [
      "b:secretlair",
      'b:"Secret Lair Drop"',
      "g:secretlair",
      "g:secret-lair-drop",
    ]) {
      expect(await names(text), text).toEqual(shownBySld);
    }
    expect(await names('!Lhurgoyf or b:"HasCon 2017"')).toEqual(["Dragon", "Lhurgoyf"]);
  });

  it("show for s: by its code as typed, in any capitals or quotes, but not with a `_` or `-` in it (#581)", async () => {
    // Scryfall: s:sld, s:SLD, S:sld, s:"sld", e:sld and set:sld give 1,859 cards; s:s_ld,
    // e:s_ld, set:s-ld, s:"s-ld", s:sld_ and s:SL_D 1,822, 1,859 with extras; s:hho,
    // s:HHO and s:"hho" 21; e:h_ho and set:h-ho nothing, 21 with extras (Nov 24, 2026).
    const shownBySld = await names("s:sld");
    for (const text of ["s:SLD", "S:sld", 's:"sld"', "e:Sld", "set:sld"]) {
      expect(await names(text), text).toEqual(shownBySld);
    }
    const hiddenBySld = await names("s:secretlair");
    for (const text of ["s:s_ld", "e:s_ld", "set:s-ld", 's:"s-ld"', "s:sld_", "s:SL_D"]) {
      expect(await names(text), text).toEqual(hiddenBySld);
    }
    expect(await names('s:"HHO"')).toEqual(["Gifts Given", "Treasure"]);
    expect(await names("e:h_ho")).toEqual([]);
    expect(await names("set:h-ho include:extras")).toEqual(["Gifts Given", "Treasure"]);
  });

  it("show for each set s: names by its code between commas (#635)", async () => {
    // Scryfall: s:sld,m19 gives 2,125 cards and s:secretlair,m19 2,088, the 37 fewer
    // that s:secretlair gives than s:sld; s:sld, gives s:sld's 1,859 (Nov 24, 2026).
    for (const text of ["s:hho,ugl", "s:ugl,hho", "s:HHO,"]) {
      expect(
        (await names(text)).filter((name) => name !== "Blacker Lotus"),
        text,
      ).toEqual(["Gifts Given", "Treasure"]);
    }
    expect(await names("s:ugl,hho")).toContain("Blacker Lotus");
    expect(await names('s:"Happy Holidays,ugl"')).toEqual(["Blacker Lotus"]);
    expect(await names("s:h_ho,ugl")).toEqual(["Blacker Lotus"]);
  });

  it("checks whether each list entry is a code before resolving its nickname", async () => {
    const text = '!"Storm Counter" s:secretlair,ugl';
    expect(await names(text)).toEqual([]);
    expect(await names(`${text} include:extras`)).toEqual(["Storm Counter"]);

    const set = setShape.parse(JSON.parse(extrasSetLines[0]!));
    await loadSets(database, [
      JSON.stringify({ ...set, id: setIdOf("secretlair"), code: "secretlair", name: "Empty Set" }),
    ]);
    expect(await names(text)).toEqual(["Storm Counter"]);
  });

  it("can show extras through a missing printing of the previous holder of a reused code", async () => {
    const oldId = setIdOf("wc97");
    await database.rows(sql`UPDATE card_set SET missing_since = DATE '2026-11-05'
      WHERE scryfall_id = ${oldId}`);
    const set = setShape.parse(JSON.parse(extrasSetLines[0]!));
    await loadSets(database, [
      JSON.stringify({
        ...set,
        id: setIdOf("newwc97"),
        code: "wc97",
        name: "Current Set",
        set_type: "expansion",
      }),
    ]);
    const oldPrinting = setKindLines.find((line) => JSON.parse(line).set === "wc97")!;
    await markMissing(database, [idOf(oldPrinting)]);

    expect(await names('!"Storm Counter" -s:"Current Set,ugl"')).toEqual([]);
    expect(await names('!"Storm Counter" -s:wc97,ugl')).toEqual(["Storm Counter"]);
  });

  it("show for a set s: names by its code with spaces around it (#635)", async () => {
    // Scryfall: t:pest s:"stx, tstx", s:'stx, tstx', e:"stx, tstx", edition:"stx ,tstx"
    // and s:"stx,.,tstx" give 2 cards, as s:stx,tstx does, and s:" tstx", s:"tstx ",
    // s:" tstx " and set:" tstx" 1; t:pest -s:" tdtk" and -s:"m19, tdtk" give 11, as
    // -s:tdtk,m19 does (Nov 24, 2026).
    for (const text of [
      's:"ugl, hho"',
      "s:'ugl, hho'",
      'e:"hho ,ugl"',
      's:"ugl,.,hho"',
      's:" hho"',
      's:"hho "',
      'set:" hho "',
      's:"ugl,\thho"',
    ]) {
      expect(
        (await names(text)).filter((name) => name !== "Blacker Lotus"),
        text,
      ).toEqual(["Gifts Given", "Treasure"]);
    }
    expect(await names('!Lhurgoyf -s:" tust"')).toEqual(["Lhurgoyf"]);
    expect(await names('!Lhurgoyf -s:"ugl, tust"')).toEqual(["Lhurgoyf"]);
  });
});

describe("include:extras", () => {
  // The fixtures' one Lhurgoyf printing, wc97 sg309, a memorabilia one: an extra.
  const LHURGOYF = "014b215d-a077-4792-ab5d-6b15e756aaec";

  it("shows every extra, with the rest of the search applied", async () => {
    // Scryfall: t:pest include:extras gives 11, the 8 Pests and 3 extras; !Lhurgoyf
    // include:extras 11 printings, its memorabilia ones among them (Oct 30, 2026).
    expect((await names(`${EVERYTHING} include:extras`)).sort(byName)).toEqual(
      [...SHOWN, ...EXTRAS].sort(byName),
    );
    expect(await names("!Lhurgoyf include:extras")).toEqual(["Lhurgoyf"]);
  });

  it("on its own, is refused like an empty search", async () => {
    // Scryfall: include:extras and -include:extras alone answer "All of your terms
    // were ignored." (Oct 30, 2026).
    for (const text of ["include:extras", "-include:extras", "include:extras include:unstocked"]) {
      expect(await search(database.db, { text }), text).toMatchObject({
        ok: false,
        refusal: "empty",
      });
    }
  });

  it("never shows a missing printing (decision 33)", async () => {
    await markMissing(database, [LHURGOYF]);
    expect(await names("!Lhurgoyf include:extras")).toEqual([]);
  });
});
