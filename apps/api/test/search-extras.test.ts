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

// The extras search leaves out unless it names them (#98), as Scryfall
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
    expect(await printingsOf(`!"Rules Lawyer"`)).toEqual(["Rules Lawyer ust 20"]);
    expect(await printingsOf(`!"Blacker Lotus"`)).toEqual(["Blacker Lotus ugl 70"]);
  });

  it("hides the joke promo when listing each printing by name", async () => {
    const query = "rules lawyer unique:prints";
    expect(await printingsOf(query)).toEqual(["Rules Lawyer ust 20"]);
    expect((await printingsOf(query + " include:extras")).sort()).toEqual([
      "Rules Lawyer j17 9",
      "Rules Lawyer ust 20",
    ]);
  });

  it("show when the search names their type, for the whole search", async () => {
    const types = ["token", "TOKEN", "emblem", "plane", "phenomenon", "scheme", "vanguard", "card"];
    for (const type of types) {
      expect(await names(`${EVERYTHING} t:${type}`), type).not.toEqual([]);
      expect((await names(`${EVERYTHING} or t:${type}`)).sort(byName), type).toEqual(
        [...SHOWN, ...EXTRAS].sort(byName),
      );
    }
  });

  it("include a sticker sheet outside the Un-sets, but not Unfinity's", async () => {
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
    for (const text of [
      ...["-t:token", "t:tok", "t:/^token$/", `t:"token creature"`, "t>token", 't<"token"'],
    ]) {
      expect(await names(`!Soldier or !Lhurgoyf or (${text} !Dragon)`), text).toEqual([]);
    }
  });

  it("show for the is: words that find them, negated too, but is:funny only as is", async () => {
    const lhurgoyf = ["Lhurgoyf"];
    const showing = [
      ...["token", "artseries", "planar", "dfc", "oversized", "playtest", "thick", "surgefoil"],
      ...["surge", "surge_foil", "glossy", "draculaseries"],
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
    for (const word of ["wm", "watermark", "a", "artist"]) {
      expect(await names(`!Lhurgoyf -${word}:zzzzq`), word).toEqual(["Lhurgoyf"]);
      expect(await names(`!Lhurgoyf or ${word}=zzzzq`), word).toEqual(["Lhurgoyf"]);
      expect(await names(`!Lhurgoyf or ${word}!=zzzzq`), word).toEqual([]);
    }
  });

  it("show for a collector number word with its own minus sign and : or =, whatever its value (LOC-34)", async () => {
    const showing = [
      ...["-cn:zzzzq", "-cn:1", "-cn:1a", "-cn=1", "-number:zzzzq", "-CN:zzzzq", "-Number:1"],
      ...['-cn:"zzzzq"', "-cn:'1a'", "-cn:+5", "\u2011cn:1", "(-cn:zzzzq)", "((-cn:zzzzq))"],
      ...["(-cn:zzzzq or t:goblin)", "-(-cn:zzzzq t:goblin)"],
    ];
    for (const text of showing) {
      expect(await names(`!Lhurgoyf ${text}`), text).toEqual(["Lhurgoyf"]);
    }
    expect(await names("!Soldier or -cn:zzzzq !Lhurgoyf")).toEqual(["Lhurgoyf", "Soldier"]);
    const hidden = [
      ...["-(cn:1a)", "-(cn:zzzzq)", "-(cn:5 t:goblin)", "-cn>99999", "-cn<1", "-cn>=99999"],
      ...["-cn<=1", "-cn!=309", "-cn:", "-cn:/1/", "cn:309", "-mv>=99", "-pow>99", "-year<1900"],
    ];
    for (const text of hidden) {
      expect(await names(`!Lhurgoyf ${text}`), text).toEqual([]);
      expect(await names(`!Lhurgoyf ${text} include:extras`), text).toEqual(["Lhurgoyf"]);
    }
  });

  it("show for a collector number word negated by a minus sign before brackets holding it alone (LOC-34)", async () => {
    expect(await names("!Lhurgoyf -(cn:qqqqq)")).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf -((cn:qqqqq))")).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf -(-cn:309)")).toEqual([]);
    expect(await names("!Lhurgoyf -(-cn:309) include:extras")).toEqual(["Lhurgoyf"]);
  });

  it("show for a collector number word with : or = whose value is matched as a whole collector number (LOC-134)", async () => {
    const showing = [
      ...['cn:"zzzzq"', 'cn="zzzzq"', "cn:'zzzzq'", "cn:“zzzzq”", 'CN:"zzzzq"', 'Number:"zzzzq"'],
      ...["cn:qqqqq", "cn=qqqqq", "number:qqqqq", "cn:+5", 'cn:"+5"', "cn:★", "cn:t-1"],
      ...['(cn:"zzzzq")', '-(cn:"zzzzq" t:goblin)'],
    ];
    for (const text of showing) {
      expect(await names(`!Lhurgoyf (${text} or -t:goblin)`), text).toEqual(["Lhurgoyf"]);
    }
    expect(await names("!Lhurgoyf cn:sg309")).toEqual(["Lhurgoyf"]);
    expect(await names('!Lhurgoyf cn:"SG309"')).toEqual(["Lhurgoyf"]);
    expect(await names('!"Storm Crow" cn:"5"')).toEqual(["Storm Crow"]);
    expect(await names('!"Storm Crow" cn:5')).toEqual([]);
    const hidden = [
      ...["cn:309", "cn:x", "cn:*", "cn:tou", "cn:-1", "cn:1.5", "cn:1a", "cn:104★", "cn:xln-178"],
      ...["cn:z", "cn:Y", "cn:zzzzq", "cn=Zzzzq", "cn:za", 'cn>"zzzzq"', 'cn<"zzzzq"'],
      ...['cn!="zzzzq"'],
    ];
    for (const text of hidden) {
      expect(await names(`!Lhurgoyf (${text} or -t:goblin)`), text).toEqual([]);
      expect(await names(`!Lhurgoyf (${text} or -t:goblin) include:extras`), text).toEqual([
        "Lhurgoyf",
      ]);
    }
  });

  it("show for collector: with a value matched whole, which Scryfall ignores (LOC-134)", async () => {
    expect(await names('!Lhurgoyf (collector:"zzzzq" or -t:goblin)')).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf collectornumber:sg309")).toEqual(["Lhurgoyf"]);
  });

  it("show for layout:, whatever its value, negated too", async () => {
    expect(await names("!Lhurgoyf layout:normal")).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf -layout:token")).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf or layout:battle")).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf or layout!=battle")).toEqual([]);
  });

  it("show for a name: pattern, negated too, but not a plain name or another pattern", async () => {
    expect(await names("!Lhurgoyf name:/./")).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf -name:/^zzzzq$/")).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf or name:/^zzzzq$/")).toEqual(["Lhurgoyf"]);
    for (const text of ["name:lhur", "-name:zzzzq", "o:/./ or -o:/./", "t:/./"]) {
      expect(await names(`!Lhurgoyf ${text}`), text).toEqual([]);
    }
    expect(await names("!Lhurgoyf or /zzzzq/")).toEqual([]);
  });

  it("show for five has: words, but not the other field words", async () => {
    for (const word of ["flavorname", "related", "back", "tcgplayer", "cardmarket", "watermark"]) {
      expect(await names(`!Lhurgoyf (has:${word} or not:${word})`), word).toEqual(["Lhurgoyf"]);
      expect(await names(`!Lhurgoyf (is:${word} or -is:${word})`), word).toEqual(["Lhurgoyf"]);
    }
    const others = [
      ...["flavor", "artist", "lights", "multiverseid", "arenaid", "mtgoid", "illustration"],
      ...["printedtext", "localizedname", "indicator", "stamp"],
    ];
    for (const word of others) {
      expect(await names(`!Lhurgoyf (has:${word} or not:${word})`), word).toEqual([]);
    }
    expect(await names("!Lhurgoyf artists>=1")).toEqual([]);
  });

  it("show with border:silver, but not when negated", async () => {
    expect(await names(`!Lhurgoyf or border:silver`)).toEqual(expect.arrayContaining(["Lhurgoyf"]));
    // İ is i here too, as where the border itself is matched.
    expect(await names(`!Lhurgoyf or border:sİlver`)).toContain("Lhurgoyf");
    expect(await names(`!Lhurgoyf -border:silver`)).toEqual([]);
    expect(await names(`!Lhurgoyf or border:black`)).not.toContain("Lhurgoyf");
  });

  it("show when the search names, by its code, a set with an extra", async () => {
    expect(await names("s:hho")).toEqual(["Gifts Given", "Treasure"]);
    expect(await names("!Lhurgoyf or s:tust")).toEqual(["Lhurgoyf", "Storm Crow"]);
    expect(await names("!Lhurgoyf -s:tust")).toEqual(["Lhurgoyf"]);
    expect(await names("!Lhurgoyf or b:h17")).toEqual(["Dragon", "Lhurgoyf"]);
    expect(await names("!Lhurgoyf or s:ugl")).toEqual(["Blacker Lotus"]);
    expect(await names(`s:"Happy Holidays"`)).toEqual([]);
  });

  it("show for b: and g: naming a set with an extra by any name, but for s: by code alone (#167)", async () => {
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
    for (const text of [
      ...['s:"ugl, hho"', "s:'ugl, hho'", 'e:"hho ,ugl"', 's:"ugl,.,hho"', 's:" hho"', 's:"hho "'],
      ...['set:" hho "', 's:"ugl,\thho"'],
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
    expect((await names(`${EVERYTHING} include:extras`)).sort(byName)).toEqual(
      [...SHOWN, ...EXTRAS].sort(byName),
    );
    expect(await names("!Lhurgoyf include:extras")).toEqual(["Lhurgoyf"]);
  });

  it("on its own, is refused like an empty search", async () => {
    for (const text of ["include:extras", "-include:extras", "include:extras include:unstocked"]) {
      expect(await search(database.db, { text }), text).toMatchObject({
        ok: false,
        refusal: "empty",
      });
    }
  });

  it("never shows a missing printing", async () => {
    await markMissing(database, [LHURGOYF]);
    expect(await names("!Lhurgoyf include:extras")).toEqual([]);
  });
});
