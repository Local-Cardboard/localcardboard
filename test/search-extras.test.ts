import { describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { database, find, names, searchData } from "./search-data";
import {
  criteriaLines,
  extrasLines,
  extrasSetLines,
  layoutLines,
  markMissing,
  setKindLines,
  setKindSetLines,
} from "./search-fixtures";

// The extras search leaves out unless it names them (#98, decision 59), as Scryfall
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

  it("stay hidden when the type is negated, a pattern, or part of a type", async () => {
    // Scryfall: t:goblin -t:token, t:goblin or t:tok, t:goblin or t:/^token$/ and t:goblin
    // or t:"token creature" all leave out the extra Goblins (Oct 30, 2026).
    for (const text of ["-t:token", "t:tok", "t:/^token$/", `t:"token creature"`]) {
      expect(await names(`!Soldier or !Lhurgoyf or (${text} !Dragon)`), text).toEqual([]);
    }
  });

  it("show for the is: words that find them, negated too, but is:funny only as is", async () => {
    // Scryfall: t:goblin or is:token, artseries, planar, dfc, oversized or playtest finds
    // every extra Goblin, and so does t:goblin -is:token (and the others); t:goblin
    // -is:funny doesn't (Oct 30, 2026).
    const lhurgoyf = ["Lhurgoyf"];
    for (const word of ["token", "artseries", "planar", "dfc", "oversized", "playtest", "funny"]) {
      expect(await names(`!Lhurgoyf or is:${word}`), word).toEqual(
        expect.arrayContaining(lhurgoyf),
      );
    }
    for (const word of ["token", "artseries", "planar", "dfc", "oversized", "playtest"]) {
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
    expect(await names("include:extras !Lhurgoyf or !Dragon")).toEqual(["Dragon", "Lhurgoyf"]);
  });

  it("takes extra for extras, and any capitals", async () => {
    // Scryfall: t:pest include:extra and t:pest INCLUDE:EXTRAS give the 11 (Oct 30, 2026).
    for (const text of ["include:extra", "INCLUDE:EXTRAS", "include:Extras"]) {
      expect(await names(`!Lhurgoyf ${text}`), text).toEqual(["Lhurgoyf"]);
    }
  });

  it("can't be negated: with a minus sign it still shows extras, as on Scryfall", async () => {
    // Scryfall: t:pest -include:extras gives the 11 of t:pest include:extras, with no
    // warning (Oct 30, 2026).
    const result = await find("!Lhurgoyf -include:extras");
    expect(result.cards.map((card) => card.name)).toEqual(["Lhurgoyf"]);
    expect(result.warnings).toEqual([]);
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

  it("inside brackets refuses the whole search, as on Scryfall (Ronny, Oct 31)", async () => {
    // Scryfall answers each of these, include:unstocked and include:foo too, with no
    // cards and "Display options may not be specified inside parentheses." (Oct 31,
    // 2026).
    const texts = [
      "!Lhurgoyf (include:extras)",
      "!Lhurgoyf or (include:extras)",
      "!Lhurgoyf -(include:extras)",
      "!Lhurgoyf ((include:extras))",
      "!Lhurgoyf (t:creature include:extras)",
      "!Lhurgoyf (include:unstocked)",
      "!Lhurgoyf -(include:unstocked)",
      "!Lhurgoyf (include:foo)",
    ];
    for (const text of texts) {
      expect(await search(database.db, { text }), text).toMatchObject({
        ok: false,
        refusal: "option-in-brackets",
        message: "include: may not be used inside brackets.",
      });
    }
    // Brackets elsewhere in the search are fine.
    expect(await names("(!Lhurgoyf or !Dragon) include:extras")).toEqual(["Dragon", "Lhurgoyf"]);
  });

  it("never shows a missing printing (decision 77)", async () => {
    await markMissing(database, [LHURGOYF]);
    expect(await names("!Lhurgoyf include:extras")).toEqual([]);
  });
});
