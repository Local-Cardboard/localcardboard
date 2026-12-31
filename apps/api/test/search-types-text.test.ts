import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cardNames, database, expectFinds, find, names, searchData } from "./search-data";
import {
  digitalKeywordLines,
  loadPrintings,
  rulesTypeLines,
  searchLines,
  textLines,
  typeWordLines,
} from "./search-fixtures";

// The type line and text words (#39, built in parts: #63 onward), as Scryfall matches
// them (research note §1.3, §2 and §6). Each expected list is worked out by hand from
// the fixture printings' Scryfall data.

const fixtures = searchData({
  printings: [...searchLines, ...textLines],
  control: "Sprouting Thrinax",
});

// Ignored with the warning, while t:lizard after it finds Sprouting Thrinax.
async function expectIgnoredBefore(text: string, kind: string, reason: string) {
  const result = await find(`${text} t:lizard`);
  expect(cardNames(result), text).toEqual(["Sprouting Thrinax"]);
  const span = { start: 0, end: text.length };
  expect(result.warnings, text).toEqual([{ text, kind, reason, span }]);
}

const WESTVALE = "Westvale Abbey // Ormendahl, Profane Prince";

describe("t: patterns", () => {
  it("runs over the whole type line across faces", async () => {
    expect(await names('!"Westvale Abbey" t:/land.*creature/')).toEqual([WESTVALE]);
    expect(await names("t:/land \\/\\/ legendary/")).toEqual([WESTVALE]);
  });

  it("ignores capitals", async () => {
    expect(await names("t:/LEGENDARY/")).toEqual(await names("t:legendary"));
  });

  it("anchors at the start and end of the type line", async () => {
    // In Scryfall's name order, which ignores spaces.
    expect(await names("type:/^instant$/")).toEqual([
      "Abrupt Decay",
      "A Good Day to Die",
      "Lightning Bolt",
      "Shock",
    ]);
  });

  // Type lines hold no symbols, so these only show PostgreSQL takes each expansion.
  it("takes Scryfall's shorthands", async () => {
    for (const shorthand of ["sm", "sc", "ss", "smr", "smh", "smp", "spt", "spp", "smm"]) {
      const result = await find(`t:/\\${shorthand}/ or t:lizard`);
      expect(result.warnings, shorthand).toEqual([]);
      expect(cardNames(result)).toEqual(["Sprouting Thrinax"]);
    }
  });
});

describe("t: (type line)", () => {
  it("matches a word in the type line, whatever its capitals", async () => {
    expect(await names("t:legendary")).toEqual([
      "Agent Venom",
      "Alirios, Enraptured",
      "Black Waltz No. 3",
      "Edgar Markov",
      "Krydle of Baldur's Gate",
      "Lim-Dûl the Necromancer",
      "Phage the Untouchable",
      WESTVALE,
    ]);
    expect(await names("type:LEGENDARY")).toEqual(await names("t:legendary"));
  });

  it("takes part of a word", async () => {
    expect(await names("t:legend")).toEqual(await names("t:legendary"));
    expect(await names("t:goyf")).toEqual([]);
    expect(await names("t:ephil")).toEqual(["Glint-Eye Nephilim"]);
  });

  it("takes a quoted phrase, with the type line's own spaces and dash", async () => {
    expect(await names('t:"legendary creature — human"')).toEqual([
      "Alirios, Enraptured",
      "Krydle of Baldur's Gate",
      "Lim-Dûl the Necromancer",
    ]);
    expect(await names('t:"creature human"')).toEqual([]);
    expect(await names('t:"artifact creature"')).toEqual(["Arcbound Ravager"]);
  });

  it("takes a run of spaces in a phrase as one, as Scryfall does", async () => {
    expect(await names('t:"legendary   creature — human"')).toEqual([
      "Alirios, Enraptured",
      "Krydle of Baldur's Gate",
      "Lim-Dûl the Necromancer",
    ]);
  });

  it("matches the whole type line across both faces", async () => {
    expect(await names('!"Westvale Abbey" t:legendary')).toEqual([WESTVALE]);
    expect(await names('!"Westvale Abbey" t:land')).toEqual([WESTVALE]);
    expect(await names('t:"land // legendary"')).toEqual([WESTVALE]);
    expect(await names('t:"siege // creature"')).toEqual([
      "Invasion of Zendikar // Awakened Skyclave",
    ]);
  });

  it("takes = as :, as Scryfall does", async () => {
    expect(await names("t=legendary")).toEqual(await names("t:legendary"));
  });

  it("takes % and _ as written", async () => {
    expect(await names("t:%")).toEqual([]);
    expect(await names("t:_and")).toEqual([]);
  });

  it.each([
    ["t:/(/", "invalid", "invalid pattern: parentheses () not balanced"],
    ["o:/(/", "invalid", "invalid pattern: parentheses () not balanced"],
    ["fulloracle:/[a/", "invalid", "invalid pattern: brackets [] not balanced"],
    ["flavor:/(/", "invalid", "invalid pattern: parentheses () not balanced"],
    ["type:/[a/", "invalid", "invalid pattern: brackets [] not balanced"],
  ])(
    "ignores %s, which it can't search, with a warning, and searches the rest",
    expectIgnoredBefore,
  );
});

describe("t: with a type Scryfall knows (#101)", () => {
  fixtures.also(async () => {
    await loadPrintings(database, typeWordLines);
  });

  it("matches a type only between spaces, but finds Urza's lands with t:urza", async () => {
    expect(await names("t:bolas include:extras")).toEqual([]);
    expect(await names(`t:"bolas's" include:extras`)).toEqual(["Pools of Becoming"]);
    expect(await names("t:human include:extras")).not.toContain("The Good Time Sleuth");
    expect(await names(`t:"human?" include:extras`)).toEqual(["The Good Time Sleuth"]);
    expect(await names("t:urza")).toEqual(["Urza's Mine", "Urza's Power Plant"]);
    expect(await names(`t:"urza's"`)).toEqual(["Urza's Mine", "Urza's Power Plant"]);
    expect(await names("t:plant")).toEqual([]);
    expect(await names("t:power")).toEqual(["Urza's Power Plant"]);
    expect(await names('t:"power-plant"')).toEqual(["Urza's Power Plant"]);
  });

  it("leaves a pattern as it is", async () => {
    expect(await names("t:/land/ include:extras")).toContain("Lander");
  });

  // #106: the types are the ones the last Scryfall import loaded from its catalogs.
  it("knows the types the last import loaded, and only those", async () => {
    await database.rows(sql`DELETE FROM card_type WHERE type = 'Mount'`);
    expect(await names("t:mount")).toEqual(["Alacrian Jaguar", "Mountain"]);
    await database.rows(sql`INSERT INTO card_type (catalog, type) VALUES ('land-types', 'Moun')`);
    expect(await names("t:moun")).toEqual([]);
  });
});

describe("t: with a type the card's rules text gives it (#102)", () => {
  const PARAGON = "Tajuru Paragon";
  const BURAKOS = "Burakos, Party Leader";

  fixtures.also(async () => {
    await loadPrintings(database, rulesTypeLines);
  });

  it('finds a card whose text says "~ is also a" that type', async () => {
    // Scryfall: t:rogue -t:/rogue/ gives these two and Stonework Packbeast and Veteran
    // Adventurer; so do t:cleric, t:warrior and t:wizard.
    for (const type of ["rogue", "cleric", "warrior", "wizard"]) {
      expect(await names(`t:${type} -t:/${type}/ include:extras`)).toEqual([BURAKOS, PARAGON]);
    }
  });

  it("reads a type on the fifth face and drops it when the text changes", async () => {
    async function writeLastFace(text: string) {
      const faces = ["Flying", "Vigilance", "Haste", "Trample", text].map((oracle_text, i) => ({
        name: `Face ${i + 1}`,
        oracle_text,
      }));
      await database.rows(sql`UPDATE card_printing
        SET data = jsonb_set(data, '{card_faces}', ${JSON.stringify(faces)}::text::jsonb)
        WHERE name = ${PARAGON}`);
    }
    const query = '!"Tajuru Paragon" t:wizard include:extras';
    await writeLastFace("This creature is also a Wizard.");
    expect(await names(query)).toEqual([PARAGON]);
    await writeLastFace("If you control a Rogue, this creature is also a Wizard.");
    expect(await names(query)).toEqual([]);
    expect(await names('!"Tajuru Paragon" -t:wizard include:extras')).toEqual([PARAGON]);
  });

  it("gives a type only as a whole type, not to part of a word, a phrase or a pattern", async () => {
    expect(await names("t:rog include:extras")).not.toContain(PARAGON);
    expect(await names(`t:"elf rogue" include:extras`)).not.toContain(PARAGON);
    expect(await names("t:/wizard/ include:extras")).not.toContain(PARAGON);
  });

  it("leaves a type the text gives only on a condition, and every creature type", async () => {
    expect(await names("t:rebel include:extras")).toEqual([]);
    expect(await names("t:phyrexian include:extras")).toEqual([]);
    expect(await names("t:goblin -t:/goblin/ include:extras")).toEqual([]);
  });
});

const RAVAGER = "Arcbound Ravager";
const BLOODCASTER = "Voldaren Bloodcaster // Bloodbat Summoner";
const FIRE_ICE = "Fire // Ice";

describe("o: (rules text)", () => {
  it("matches a word in the rules text, whatever its capitals, inside longer words too", async () => {
    // Voldaren Bloodcaster says "Sacrifice this token" only in reminder text.
    expect(await names("o:sacrifice")).toEqual([RAVAGER, "Wasteland", WESTVALE]);
    expect(await names("oracle:SACRIFICE")).toEqual(await names("o:sacrifice"));
    expect(await names("o:sacrific")).toEqual(await names("o:sacrifice"));
    expect(await names("o=sacrifice")).toEqual(await names("o:sacrifice"));
  });

  it("takes a quoted phrase, punctuation and symbols as written", async () => {
    expect(await names('o:"draw a card."')).toEqual(["A Good Day to Die", FIRE_ICE]);
    expect(await names('o:"{T}: add {c}."')).toEqual(["Adarkar Wastes", "Wasteland", WESTVALE]);
    expect(await names('o:"flying lifelink"')).toEqual([]);
    expect(await names('o:"flying, lifelink"')).toEqual([WESTVALE]);
    // Accents are kept: Scryfall finds Khârn the Betrayer with o:khârn, not o:kharn.
    expect(await names("o:lim-dul")).toEqual([]);
  });

  it("takes a run of spaces in a phrase as one, as Scryfall does", async () => {
    expect(await names('o:"draw  a   card."')).toEqual(await names('o:"draw a card."'));
  });

  it("leaves reminder text out", async () => {
    // Arcbound Ravager: "Modular 1 (This creature enters with a +1/+1 counter on it. …)"
    expect(await names('o:"modular 1"')).toEqual([RAVAGER]);
    expect(await names('o:"enters with a"')).toEqual([]);
    expect(await names('o:"modular 1 ("')).toEqual([]);
    // Firebolt: "Flashback {4}{R} (You may cast this card from your graveyard …)"
    expect(await names("o:graveyard")).toEqual([]);
    expect(await names('o:"Modular 1."')).toEqual([]);
  });

  it("searches each face on its own", async () => {
    // Fire's text ends "two targets." and Ice's starts "Tap target permanent."
    expect(await names('o:"two targets."')).toEqual([FIRE_ICE]);
    expect(await names('o:"tap target"')).toEqual([FIRE_ICE]);
    expect(await names('o:"targets. tap"')).toEqual([]);
    expect(await names('o:"targets.\ntap"')).toEqual([]);
    expect(await names('o:"targets. // tap"')).toEqual([]);
    // A word on the back face alone matches the card.
    expect(await names('o:"bat creature"')).toEqual([BLOODCASTER]);
  });

  it("finds text on the last face without joining adjacent faces", async () => {
    const five = [
      "Haste",
      "Flying",
      "Sacrifice",
      "this artifact",
      "When this creature enters, draw 100%.",
    ];
    const faces = five.map((oracle_text, i) => ({ name: `Face ${i + 1}`, oracle_text }));
    await database.rows(sql`UPDATE card_printing
      SET data = jsonb_set(data, '{card_faces}', ${JSON.stringify(faces)}::text::jsonb)
      WHERE name = ${RAVAGER}`);
    expect(await names('o:"When ~ enters, draw 100%"')).toEqual([RAVAGER]);
    expect(await names('o:"creature  Enters, draw 100%"')).toEqual([RAVAGER]);
    expect(await names('o:"flying sacrifice"')).not.toContain(RAVAGER);
    expect(await names('o:"sacrifice this artifact"')).not.toContain(RAVAGER);
  });
});

const ALIRIOS = "Alirios, Enraptured";

// ~ stands for the card itself (research note §2, q16 and q39; spec #35, Matching rules).
describe("~ in o: and fo: (the card's name)", () => {
  it("matches the card's full name", async () => {
    expect(await names('o:"~ deals 2 damage"')).toEqual(["Firebolt", FIRE_ICE, "Shock"]);
    expect(await names('oracle:"~ deals 3"')).toEqual([
      "Emeritus of Conflict // Lightning Bolt",
      "Lightning Bolt",
    ]);
  });

  it('matches "this <type>"', async () => {
    expect(await names('o:"sacrifice ~"')).toEqual(["Wasteland"]);
    expect(await names('o:"~ can\'t be countered"')).toEqual(["Abrupt Decay"]);
    expect(await names('o:"counter on ~."')).toEqual(["Aether Vial", RAVAGER]);
    // Invasion of Zendikar: "When this Siege enters"; Alirios: "When Alirios enters";
    // Phage: "When Phage enters".
    expect(await names('o:"when ~ enters"')).toEqual([
      ALIRIOS,
      "Invasion of Zendikar // Awakened Skyclave",
      "Phage the Untouchable",
    ]);
  });

  it('leaves "this turn" and other words that aren\'t a kind of card', async () => {
    expect(await names('o:"by creatures ~"')).toEqual([]);
  });

  it("matches the part of a name before a comma", async () => {
    expect(await names('o:"~ enters tapped"')).toEqual([ALIRIOS]);
    expect(await names('o:"~ doesn\'t untap"')).toEqual([ALIRIOS]);
  });

  it('matches the part of a name before "of" or "the"', async () => {
    expect(await names('o:"whenever ~ deals combat damage"')).toEqual([
      "Glint-Eye Nephilim",
      "Krydle of Baldur's Gate",
      "Phage the Untouchable",
    ]);
  });

  it('doesn\'t match a name holding "." or "!"', async () => {
    expect(await names('!"Black Waltz No. 3" o:"~ deals"')).toEqual([]);
    expect(await names('!"Kaboom!" o:"~ deals"')).toEqual([]);
    expect(await names('!"Kaboom!" o:"kaboom! deals"')).toEqual(["Kaboom!"]);
  });

  it('doesn\'t match a short name without a comma, "of" or "the"', async () => {
    // Edgar Markov says "Whenever Edgar attacks" (q39).
    expect(await names('!"Edgar Markov" o:"whenever ~ attacks"')).toEqual([]);
    expect(await names('o:"if ~ is in the command zone"')).toEqual([]);
  });

  it("matches each face's own name on a card with two faces", async () => {
    // Emeritus of Conflict // Lightning Bolt: the back says "Lightning Bolt deals 3 damage".
    expect(await names('!"Emeritus of Conflict" o:"~ deals 3"')).toEqual([
      "Emeritus of Conflict // Lightning Bolt",
    ]);
    expect(await names('o:"transform ~"')).toEqual([
      "Ulvenwald Captive // Ulvenwald Abomination",
      BLOODCASTER,
      WESTVALE,
    ]);
  });

  it("reads reminder text with fo: only", async () => {
    // Voldaren Bloodcaster's Blood token: "Sacrifice this token: Draw a card."
    expect(await names('fo:"sacrifice ~: draw"')).toEqual([BLOODCASTER]);
    expect(await names('o:"sacrifice ~: draw"')).toEqual([]);
    expect(await names('fo:"~ enters tapped"')).toEqual([ALIRIOS]);
  });

  it("still matches the text as written", async () => {
    expect(await names('o:"alirios enters tapped"')).toEqual([ALIRIOS]);
    expect(await names('o:"sacrifice this land"')).toEqual(["Wasteland"]);
  });
});

// Patterns in rules text run over one face at a time, with #67's rewriting (research
// note §2, "Regular expressions", q34, q35 and q38; spec #35, Matching rules).
describe("o: and fo: patterns", () => {
  it("anchors at the start and end of each line of a face's rules text", async () => {
    // Boltwing Marauder's first line is "Flying"; so are both of Voldaren
    // Bloodcaster's faces'. Black Waltz No. 3 says "Flying, deathtouch".
    expect(await names("o:/^flying$/")).toEqual(["Boltwing Marauder", BLOODCASTER]);
    expect(await names("oracle:/^FLYING$/")).toEqual(await names("o:/^flying$/"));
  });

  it("can't run from one face into the other", async () => {
    // q38. Westvale Abbey's front makes a token; its back says indestructible.
    expect(await names('!"Westvale Abbey" o:/token(.|\\n)*indestructible/')).toEqual([]);
    expect(await names('!"Westvale Abbey" o:/token(.|\\n)*untap it/')).toEqual([WESTVALE]);
    expect(await names("o:/targets\\.(.|\\n)*tap target/")).toEqual([]);
  });

  it("reads \\b as a word boundary, the same as \\y", async () => {
    expect(await names("o:/\\bflash\\b/")).toEqual(["Agent Venom"]);
    expect(await names("o:/\\yflash\\y/")).toEqual(["Agent Venom"]);
    expect(await names("o:/flash/")).toEqual(["Agent Venom", "Firebolt"]);
  });

  it("takes \\/ and Scryfall's shorthands", async () => {
    expect(await names("o:/\\+1\\/\\+1 counter/")).toEqual([RAVAGER, "Edgar Markov"]);
    expect(await names("o:/\\spp counter/")).toEqual([RAVAGER, "Edgar Markov"]);
    // Ulvenwald Abomination: "{T}: Add {C}{C}."; Azorius Signet: "Add {W}{U}."
    expect(await names("o:/add \\sm\\sm/")).toEqual([
      "Azorius Signet",
      "Ulvenwald Captive // Ulvenwald Abomination",
    ]);
    expect(await names("o:/add \\smr/")).toEqual(["Ulvenwald Captive // Ulvenwald Abomination"]);
  });

  it("reads ~ as the card itself", async () => {
    expect(await names("o:/^~ deals/")).toEqual([
      "Emeritus of Conflict // Lightning Bolt",
      "Firebolt",
      FIRE_ICE,
      "Lightning Bolt",
      "Shock",
    ]);
    expect(await names("o:/whenever ~ deals combat/")).toEqual([
      "Glint-Eye Nephilim",
      "Krydle of Baldur's Gate",
      "Phage the Untouchable",
    ]);
    expect(await names("o:/^~ enters tapped\\.$/")).toEqual([ALIRIOS]);
    // q39: Edgar Markov says "Whenever Edgar attacks".
    expect(await names('!"Edgar Markov" o:/whenever ~ attacks/')).toEqual([]);
    const both = "whenever ~ deals(.|\\n)*";
    expect(await names(`!"Glint-Eye Nephilim" o:/${both}: this creature gets/`)).toEqual([]);
    expect(await names(`!"Glint-Eye Nephilim" o:/${both}: ~ gets/`)).toEqual([
      "Glint-Eye Nephilim",
    ]);
  });

  it("reads reminder text with fo: only", async () => {
    expect(await names("fo:/enters with a \\spp counter/")).toEqual([RAVAGER]);
    expect(await names("fulloracle:/^modular 1 \\(/")).toEqual([RAVAGER]);
    expect(await names("o:/enters with a \\spp counter/")).toEqual([]);
    expect(await names("fo:/sacrifice ~: draw/")).toEqual([BLOODCASTER]);
  });
});

describe("fo: (rules text with reminder text)", () => {
  it("matches the rules text with its reminder text", async () => {
    expect(await names('fo:"enters with a"')).toEqual([RAVAGER]);
    expect(await names('fulloracle:"modular 1 ("')).toEqual([RAVAGER]);
    expect(await names("fo:graveyard")).toEqual(["Firebolt"]);
    expect(await names('fo:"draw a card."')).toEqual(["A Good Day to Die", FIRE_ICE, BLOODCASTER]);
    expect(await names("fo=graveyard")).toEqual(["Firebolt"]);
  });

  it("matches what o: does outside reminder text", async () => {
    expect(await names("fo:sacrifice")).toEqual([RAVAGER, BLOODCASTER, "Wasteland", WESTVALE]);
    expect(await names('fo:"flying, lifelink"')).toEqual([WESTVALE]);
  });

  it("searches each face on its own", async () => {
    expect(await names('fo:"targets. tap"')).toEqual([]);
  });
});

describe("kw: (keyword abilities)", () => {
  it("matches a keyword the card has, whatever its capitals", async () => {
    expect(await names("kw:flying")).toEqual([
      "Black Waltz No. 3",
      "Boltwing Marauder",
      BLOODCASTER,
      WESTVALE,
    ]);
    expect(await names("keyword:FLYING")).toEqual(await names("kw:flying"));
    expect(await names("kw=flying")).toEqual(await names("kw:flying"));
    // Arcbound Ravager's Modular is in its keywords, though only reminder text explains it.
    expect(await names("kw:modular")).toEqual([RAVAGER]);
  });

  it("matches the whole keyword, not part of it", async () => {
    expect(await names("kw:flash")).toEqual(["Agent Venom"]);
    expect(await names("kw:flashback")).toEqual(["Firebolt"]);
  });

  it("finds nothing for a keyword some printing lists but no card here has", async () => {
    // Specialize is listed only by Arena cards, which the import reads and skips.
    await loadPrintings(database, [], { digital: digitalKeywordLines });
    const result = await find("kw:specialize");
    expect(result.cards).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it.each([
    ["kw:fly", "fly"],
    ["kw:first", "first"],
    ['kw:"modular 1"', "modular 1"],
    ['keyword:"!"', "!"],
  ])("ignores %j, a keyword no printing lists, with a warning, as Scryfall does", (text, value) =>
    expectIgnoredBefore(text, "unknown", `unknown keyword "${value}"`),
  );

  it("ignores spaces, hyphens and other marks in a keyword, as Scryfall does", async () => {
    await expectFinds("kw:first_strike", [
      "Edgar Markov",
      "Emeritus of Conflict // Lightning Bolt",
    ]);
  });

  it("matches a keyword from either face", async () => {
    expect(await names('!"Westvale Abbey" kw:lifelink')).toEqual([WESTVALE]);
  });
});

describe("ft: (flavour text)", () => {
  it("matches a word in the flavour text, whatever its capitals, inside longer words too", async () => {
    expect(await names("ft:dove")).toEqual(["Ethereal Haze", BLOODCASTER]);
    expect(await names("flavor:DOVE")).toEqual(await names("ft:dove"));
    expect(await names("ft=dove")).toEqual(await names("ft:dove"));
    expect(await names("ft:proverb")).toEqual(["A Good Day to Die"]);
  });

  it("takes a quoted phrase, punctuation and accents as written", async () => {
    expect(await names('ft:"weddings? how quaint"')).toEqual([BLOODCASTER]);
    expect(await names('ft:"weddings?  how quaint"')).toEqual([BLOODCASTER]);
    expect(await names('ft:"weddings how quaint"')).toEqual([]);
    expect(await names('ft:"lim-dûl"')).toEqual(["Lim-Dûl's Hex"]);
    expect(await names('ft:"lim-dul"')).toEqual([]);
    expect(await names('ft:"warriors. —klingon"')).toEqual([]);
  });

  it("takes %, _ and * as written", async () => {
    // Wasteland: "—Oracle *en*-Vec"
    expect(await names('ft:"*en*"')).toEqual(["Wasteland"]);
    expect(await names("ft:%")).toEqual([]);
    expect(await names("ft:_ice")).toEqual([]);
  });

  it("matches flavour text on either face, one face at a time", async () => {
    // Voldaren Bloodcaster and Westvale Abbey have flavour text on their backs only.
    expect(await names("ft:rice")).toEqual([BLOODCASTER]);
    expect(await names("ft:griselbrand")).toEqual([WESTVALE]);
    // Ulvenwald Captive's front ends "—Nissa Revane" and its back says "twisting".
    expect(await names("ft:twisting")).toEqual(["Ulvenwald Captive // Ulvenwald Abomination"]);
    expect(await names('ft:"nissa revane"')).toEqual([
      "Ulvenwald Captive // Ulvenwald Abomination",
    ]);
    expect(await names('ft:"revane //"')).toEqual([]);
    expect(await names('ft:"revane \n"')).toEqual([]);
  });
});

describe("ft: patterns", () => {
  it("anchors at each line of a face's flavour text, whatever its capitals", async () => {
    expect(await names("ft:/^—nissa revane$/")).toEqual([
      "Ulvenwald Captive // Ulvenwald Abomination",
    ]);
    expect(await names("flavor:/^—NISSA/")).toEqual(await names("ft:/^—nissa revane$/"));
  });
});

describe("rules text, keyword and flavour text words", () => {
  it("read a backslash in flavour text", async () => {
    expect(await names(String.raw`ft:"/\\r3"`)).toEqual(["Magical Hacker"]);
    const trailing = await find(String.raw`ft:"/\"`);
    expect(trailing.cards).toEqual([]);
    expect(trailing.warnings).toEqual([]);
    expect(await names(String.raw`-ft:"/\"`)).toEqual(await names("-zzzzq"));
  });
});
