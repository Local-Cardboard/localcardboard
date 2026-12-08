import { describe, expect, it } from "vitest";
import {
  database,
  expectIgnored,
  expectNameSearch,
  find,
  names,
  others,
  searchData,
} from "./search-data";
import { editedLine, loadPrintings, lookLines, searchLine } from "./search-fixtures";

// Who drew a printing and how it looks (#41, built in parts from #78), as Scryfall
// matches them (research note §1.9 and §2). Each expected list is worked out by hand
// from the fixture printings' Scryfall data (lookLines).

searchData({ printings: lookLines, control: "Island" });

const OJER = "Ojer Kaslem, Deepest Growth // Temple of Cultivation";
const DELVER = "Delver of Secrets // Insectile Aberration";
const ILLUSION = "Illusion // Reality";
const CRIME = "Crime // Punishment";
const NIGHTMARE_MOON = "Nightmare Moon // Princess Luna";
const SWORD = "Sword of Dungeons & Dragons";
const DRYAD = "Dryad of the Ilysian Grove";
const EVERY_CARD = [
  "Aatchik, Emerald Radian",
  "Abaddon the Despoiler",
  "Abattoir Ghoul",
  "Abbey Gargoyles",
  "Absolver Thrull",
  "Angelic Harold",
  "Anger",
  "Basri Ket",
  "Birds of Paradise",
  "Call of the Herd",
  "Craterhoof Behemoth",
  CRIME,
  "Damnation",
  DELVER,
  DRYAD,
  "Dungeon of the Mad Mage",
  ILLUSION,
  "Island",
  "Lhurgoyf",
  "Mountain",
  NIGHTMARE_MOON,
  OJER,
  SWORD,
  "Tarmogoyf",
];

describe("a (artist)", () => {
  it("matches inside the artist, ignoring capitals, accents, spaces and punctuation", async () => {
    for (const text of ["a:avon", 'a:"john avon"', "a:johnavon", "a:AVON", 'artist="John Avon"']) {
      expect(await names(text), text).toEqual([ILLUSION, "Island"]);
    }
    expect(await names('a:"avon john"')).toEqual([]);
    expect(await names("a:baga")).toEqual(["Abattoir Ghoul"]);
    expect(await names('a:"volkan baǵa"')).toEqual(["Abattoir Ghoul"]);
    for (const text of ["a:grantwest", 'a:"grant-west"', 'a:"age 52"']) {
      expect(await names(text), text).toEqual(["Craterhoof Behemoth"]);
    }
  });

  it("matches no artist with a value holding a control character", async () => {
    expect(await names("a:av\x01on")).toEqual([]);
    expect(await names('a:"john\x01avon"')).toEqual([]);
  });

  it("matches original and ASCII artist spellings without dropping letters", async () => {
    await loadPrintings(database, [
      editedLine(searchLine("Lightning Bolt", "lea"), 1, { artist: "Bartłomiej Gaweł" }),
      editedLine(searchLine("Wasteland"), 2, { artist: "Ørjan Ruttenborg Svendsen" }),
    ]);

    for (const artist of ["bartłomiej gaweł", "bartlomiej gawel"]) {
      expect(await names(`a:"${artist}"`), artist).toEqual(["Lightning Bolt"]);
    }
    expect(await names('a:"bartomiej gawe"')).toEqual([]);
    for (const artist of ["ørjan ruttenborg svendsen", "orjan ruttenborg svendsen"]) {
      expect(await names(`a:"${artist}"`), artist).toEqual(["Wasteland"]);
    }
    expect(await names('a:"rjan ruttenborg svendsen"')).toEqual(["Wasteland"]);
  });

  it("matches any of a printing's artists, on either face", async () => {
    expect(await names("a:mendoza")).toEqual([OJER]);
    expect(await names('a:"clint lockwood"')).toEqual([OJER]);
    expect(await names("a:okumura")).toEqual(["Anger"]);
    expect(await names("a:shimizu")).toEqual(["Anger"]);
    expect(await names('a:"david martin"')).toEqual([ILLUSION]);
    expect(await names('a:"avon & david"')).toEqual([ILLUSION]);
    expect(await names('a:"hari deepti"')).toEqual(["Mountain"]);
    expect(await names("a:hamm")).toEqual([DELVER]);
  });

  it("rejects a printing with the artist on any face when negated", async () => {
    expect(await names('-a:"john avon"')).toEqual(others(EVERY_CARD, ILLUSION, "Island"));
    expect(await names("-a:mendoza")).toEqual(others(EVERY_CARD, OJER));
    expect(await names("-a:okumura")).toEqual(others(EVERY_CARD, "Anger"));
    expect(await names('a:"john avon" -a:"david martin"')).toEqual(["Island"]);
  });

  it("matches every printing with a value of no letter or digit", async () => {
    expect(await names('a:"&"')).toEqual(EVERY_CARD);
  });

  it("ignores a pattern, and any comparison but : and =", async () => {
    await expectIgnored("a:/avon/", "a: takes no pattern");
    await expectIgnored("artist:/avon/", "a: takes no pattern");
    await expectNameSearch("a>avon", "aavon");
    await expectNameSearch("a!=avon", "a=avon");
  });
});

describe("artists", () => {
  it("counts the printing's artists, with every comparison", async () => {
    const TWO = ["Anger", ILLUSION, OJER];
    expect(await names("artists>1")).toEqual(TWO);
    expect(await names("artists=2")).toEqual(TWO);
    expect(await names("artists:2")).toEqual(TWO);
    expect(await names("artists>=1.5")).toEqual(TWO);
    expect(await names("artists>2")).toEqual([]);
    expect(await names("artists=0")).toEqual(["Dungeon of the Mad Mage"]);
    expect(await names("artists<1")).toEqual(["Dungeon of the Mad Mage"]);
    expect(await names("artists=1")).toEqual(others(EVERY_CARD, ...TWO, "Dungeon of the Mad Mage"));
    expect(await names("artists!=1")).toEqual(["Anger", "Dungeon of the Mad Mage", ILLUSION, OJER]);
    expect(await names("artists<=1 artists>0")).toEqual(await names("artists=1"));
    expect(await names("-artists>1")).toEqual(await names("artists<=1"));
  });

  it("ignores a value that isn't a number, a plus sign, and a pattern", async () => {
    await expectIgnored("artists:abc", 'artists: "abc" isn\'t a number or a stat');
    await expectIgnored("artists=+1", 'artists: "+1" has a plus sign');
    await expectIgnored("artists:/1/", "artists: takes no pattern");
  });
});

describe("wm (watermark)", () => {
  it("reads æ as ae in a watermark", async () => {
    const printing = editedLine(searchLine("Lightning Bolt", "lea"), 1, { watermark: "maestros" });
    await loadPrintings(database, [printing]);
    expect(await names("wm:mæstros")).toEqual(["Lightning Bolt"]);
  });

  it("takes a whole watermark name, whatever its capitals", async () => {
    for (const text of ["wm:orzhov", "wm:ORZHOV", "watermark:orzhov", 'wm="orzhov"']) {
      expect(await names(text), text).toEqual(["Absolver Thrull", CRIME]);
    }
    expect(await names("wm:orz")).toEqual([]);
    expect(await names('wm:"d&d"')).toEqual([SWORD]);
    expect(await names("wm:dd")).toEqual([]);
    expect(await names("wm:set")).toEqual(["Angelic Harold"]);
  });

  it("matches a watermark on either face", async () => {
    expect(await names("wm:golgari")).toEqual([CRIME]);
    expect(await names("wm:cutiemark")).toEqual([NIGHTMARE_MOON]);
  });

  it("rejects a printing with the watermark on any face when negated", async () => {
    expect(await names("-wm:golgari")).toEqual(others(EVERY_CARD, CRIME));
    expect(await names("-wm:orzhov")).toEqual(others(EVERY_CARD, "Absolver Thrull", CRIME));
  });

  it("finds nothing for an unknown watermark, with no warning", async () => {
    const result = await find("wm:nothing");
    expect(result.cards).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("ignores a pattern, and any comparison but : and =", async () => {
    await expectIgnored("wm:/orz/", "wm: takes no pattern");
    await expectNameSearch("wm!=orzhov", "wm=orzhov");
    await expectNameSearch("wm>orzhov", "wmorzhov");
  });
});

describe("border", () => {
  const NOT_BLACK = [
    "Aatchik, Emerald Radian",
    "Abbey Gargoyles",
    "Anger",
    "Lhurgoyf",
    NIGHTMARE_MOON,
    SWORD,
  ];

  it("takes each border colour, whatever its capitals", async () => {
    for (const text of ["border:black", "border:BLACK", "border=black", 'border:"black"']) {
      expect(await names(text), text).toEqual(others(EVERY_CARD, ...NOT_BLACK));
    }
    expect(await names("border:white")).toEqual(["Abbey Gargoyles"]);
    expect(await names("border:silver")).toEqual([NIGHTMARE_MOON, SWORD]);
    expect(await names("border:borderless")).toEqual(["Anger"]);
    expect(await names("border:gold")).toEqual(["Lhurgoyf"]);
    expect(await names("border:yellow")).toEqual(["Aatchik, Emerald Radian"]);
  });

  it("leaves out the printings with that border when negated", async () => {
    expect(await names("-border:black")).toEqual(NOT_BLACK);
    expect(await names("-border:silver")).toEqual(others(EVERY_CARD, NIGHTMARE_MOON, SWORD));
  });

  it("finds nothing for an unknown border, or part of one, with no warning", async () => {
    for (const text of ["border:pink", "border:bl"]) {
      const result = await find(text);
      expect(result.cards, text).toEqual([]);
      expect(result.warnings, text).toEqual([]);
    }
  });

  it("ignores a pattern, and any comparison but : and =", async () => {
    await expectIgnored("border:/black/", "border: takes no pattern");
    await expectNameSearch("border!=black", "border=black");
    await expectNameSearch("border>black", "borderblack");
  });
});

describe("stamp", () => {
  const OVAL = ["Aatchik, Emerald Radian", "Anger", "Craterhoof Behemoth", DRYAD, OJER, SWORD];

  it("takes each security stamp, whatever its capitals", async () => {
    for (const text of ["stamp:oval", "stamp:OVAL", "stamp=oval"]) {
      expect(await names(text), text).toEqual(OVAL);
    }
    expect(await names("stamp:triangle")).toEqual(["Abaddon the Despoiler"]);
    expect(await names("stamp:acorn")).toEqual(["Angelic Harold"]);
    expect(await names("stamp:circle")).toEqual(["Basri Ket"]);
    expect(await names("stamp:heart")).toEqual([NIGHTMARE_MOON]);
  });

  it("finds nothing for the Arena stamp, which only digital printings carry", async () => {
    // Scryfall: stamp:arena gives 560 printings, and stamp:arena -is:digital none (Oct
    // 30, 2026); we keep no digital-only printings (decision 31).
    const result = await find("stamp:arena");
    expect(result.cards).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("finds the printings with another stamp or none when negated", async () => {
    expect(await names("-stamp:oval")).toEqual(others(EVERY_CARD, ...OVAL));
    expect(await names("-stamp:heart")).toEqual(others(EVERY_CARD, NIGHTMARE_MOON));
  });

  it("ignores an unknown stamp, part of one, a pattern, and any comparison but : and =", async () => {
    await expectIgnored("stamp:star", 'unknown value "star" for stamp:');
    await expectIgnored("-stamp:star", 'unknown value "star" for stamp:');
    await expectIgnored("stamp:ov", 'unknown value "ov" for stamp:');
    await expectIgnored("stamp:/oval/", "stamp: takes no pattern");
    await expectNameSearch("stamp!=oval", "stamp=oval");
    await expectNameSearch("stamp>oval", "stampoval");
  });
});

describe("frame", () => {
  const FRAME_2003 = ["Abattoir Ghoul", "Absolver Thrull", CRIME, "Damnation", DELVER, "Island"];
  const FRAME_1997 = ["Abbey Gargoyles", "Call of the Herd", ILLUSION, "Lhurgoyf"];

  it("takes each frame edition, whatever its capitals", async () => {
    for (const text of ["frame:2015", 'frame:"2015"', "frame=2015"]) {
      expect(await names(text), text).toEqual(
        others(EVERY_CARD, "Birds of Paradise", ...FRAME_1997, ...FRAME_2003, "Tarmogoyf"),
      );
    }
    expect(await names("frame:1993")).toEqual(["Birds of Paradise"]);
    expect(await names("frame:1997")).toEqual(FRAME_1997);
    expect(await names("frame:2003")).toEqual(FRAME_2003);
    expect(await names("frame:future")).toEqual(["Tarmogoyf"]);
    expect(await names("frame:FUTURE")).toEqual(["Tarmogoyf"]);
  });

  it("takes each frame effect, whatever its capitals", async () => {
    const LEGENDARY = [
      "Aatchik, Emerald Radian",
      "Abaddon the Despoiler",
      "Angelic Harold",
      NIGHTMARE_MOON,
      OJER,
    ];
    for (const text of ["frame:legendary", "frame:LEGENDARY", "frame=legendary"]) {
      expect(await names(text), text).toEqual(LEGENDARY);
    }
    expect(await names("frame:inverted")).toEqual(["Aatchik, Emerald Radian", OJER]);
    expect(await names("frame:showcase")).toEqual(["Angelic Harold", "Basri Ket", OJER]);
    expect(await names("frame:sunmoondfc")).toEqual([DELVER]);
    expect(await names("frame:waxingandwaningmoondfc")).toEqual([NIGHTMARE_MOON]);
    expect(await names("frame:extendedart")).toEqual([DRYAD]);
    expect(await names("frame:enchantment")).toEqual([DRYAD]);
    expect(await names("frame:colorshifted")).toEqual(["Damnation"]);
    expect(await names("frame:tombstone")).toEqual(["Call of the Herd"]);
    expect(await names("frame:showcase frame:2015 frame:inverted")).toEqual([OJER]);
  });

  it("takes Scryfall's other names for frames", async () => {
    const same = [
      ["frame:modern", "frame:2003"],
      ["frame:CLASSIC", "frame:1997"],
      ["frame:m15", "frame:2015"],
      ["frame:old", "frame:1993 or frame:1997"],
      ["frame:retro", "frame:1993 or frame:1997"],
      ["frame:new", "frame:2003 or frame:2015 or frame:future"],
      ["frame:legend", "frame:legendary"],
      ["frame:extended", "frame:extendedart"],
      ["frame:nyx", "frame:enchantment"],
      ["frame:nyxtouched", "frame:enchantment"],
    ];
    for (const [text, meaning] of same) {
      expect(await names(text!), text).toEqual(await names(meaning!));
    }
    expect(await names("frame:old")).toEqual([
      "Abbey Gargoyles",
      "Birds of Paradise",
      "Call of the Herd",
      ILLUSION,
      "Lhurgoyf",
    ]);
    expect(await names("-frame:new")).toEqual(await names("frame:old"));
  });

  it("takes a frame with underscores or hyphens anywhere in it", async () => {
    const same = [
      ["frame:extended_art", "frame:extendedart"],
      ["frame:Extended-Art", "frame:extendedart"],
      ["frame:show_case", "frame:showcase"],
      ["frame:20_15", "frame:2015"],
      ["frame:o_ld", "frame:old"],
      ["frame:ret-ro", "frame:old"],
      ["-frame:-2015", "-frame:2015"],
    ];
    for (const [text, meaning] of same) {
      expect(await names(text!), text).toEqual(await names(meaning!));
    }
    expect(await names("frame:extended_art")).toEqual([DRYAD]);
  });

  it("takes a frame with any other mark Scryfall drops in it, in quotes too (#608)", async () => {
    const same = [
      ["frame:extended.art", "frame:extendedart"],
      ["frame:extended—art", "frame:extendedart"],
      ["frame:extended,art", "frame:extendedart"],
      ["frame:Extended!Art", "frame:extendedart"],
      ['frame:"extended art"', "frame:extendedart"],
      ["frame:20.15", "frame:2015"],
      ["-frame:2.015", "-frame:2015"],
    ];
    for (const [text, meaning] of same) {
      expect(await names(text!), text).toEqual(await names(meaning!));
    }
    expect(await names('frame:"extended art"')).toEqual([DRYAD]);
    await expectIgnored("frame:extended+art", 'unknown value "extended+art" for frame:');
  });

  it("leaves out the printings with that frame when negated", async () => {
    expect(await names("-frame:2015")).toEqual(
      await names("frame:1993 or frame:1997 or frame:2003 or frame:future"),
    );
    expect(await names("-frame:legendary")).toEqual(
      others(
        EVERY_CARD,
        "Aatchik, Emerald Radian",
        "Abaddon the Despoiler",
        "Angelic Harold",
        NIGHTMARE_MOON,
        OJER,
      ),
    );
  });

  it("ignores an unknown frame, part of one, a pattern, and any comparison but : and =", async () => {
    await expectIgnored("frame:2020", 'unknown value "2020" for frame:');
    await expectIgnored("-frame:2020", 'unknown value "2020" for frame:');
    await expectIgnored("frame:leg", 'unknown value "leg" for frame:');
    await expectIgnored("frame:fullart", 'unknown value "fullart" for frame:');
    await expectIgnored("frame:/leg/", "frame: takes no pattern");
    await expectNameSearch("frame!=2015", "frame=2015");
    await expectNameSearch("frame>2003", "frame2003");
  });
});
