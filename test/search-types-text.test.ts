import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import {
  layeredLoad,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
  watchDatabaseWrites,
  type WatchedDatabase,
} from "./db";
import {
  digitalKeywordLines,
  editedLine,
  layoutLines,
  loadPrintings,
  manaLines,
  rulesTypeLines,
  searchLine,
  searchLines,
  setsLines,
  statManaRuleLines,
  textLines,
  typeCatalogLines,
  typeWordLines,
} from "./search-fixtures";

// The type line and text words (#39, built in parts: #63 onward), as Scryfall matches
// them (research note §1.3, §2 and §6). Each expected list is worked out by hand from
// the fixture printings' Scryfall data.

let database: TestDatabase;
let writes: WatchedDatabase;

const fixtures = layeredLoad(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await loadPrintings(database, [...searchLines, ...textLines]);
});

beforeAll(async () => {
  database = await openTestDatabase();
  writes = await watchDatabaseWrites(database);
});

beforeEach(() => writes.loadUnlessHeld(fixtures.current()));

afterAll(async () => {
  await writes.stop();
  await database.close();
});

// These tests load no stock, so they search every card (decision 60).
async function find(text: string) {
  const result = await search(database.db, { text: `${text} include:unstocked` });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result;
}

const names = async (text: string) => (await find(text)).cards.map((card) => card.name);

const WESTVALE = "Westvale Abbey // Ormendahl, Profane Prince";

const bonecrusher = manaLines.find((line) =>
  line.includes('"name": "Bonecrusher Giant // Stomp"'),
)!;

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

  it("reads \\b as a word boundary", async () => {
    expect(await names("t:/\\bspy\\b/")).toEqual(["Agents of HYDRA"]);
    expect(await names("t:/\\bsp\\b/")).toEqual([]);
    expect(await names("t:/\\yspy\\y/")).toEqual(["Agents of HYDRA"]);
  });

  // Type lines hold no symbols, so these only show PostgreSQL takes each expansion.
  it("takes Scryfall's shorthands", async () => {
    for (const shorthand of ["sm", "sc", "ss", "smr", "smh", "smp", "spt", "spp", "smm"]) {
      const result = await find(`t:/\\${shorthand}/ or t:lizard`);
      expect(result.warnings, shorthand).toEqual([]);
      expect(result.cards.map((card) => card.name)).toEqual(["Sprouting Thrinax"]);
    }
  });

  it("rejects a card when negated if any face matches", async () => {
    expect(await names('!"Westvale Abbey" -t:/creature/')).toEqual([]);
    expect(await names('!"Westvale Abbey" -t:/instant/')).toEqual([WESTVALE]);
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

  it.each(["t:færie", "t:/færie/"])("reads æ as ae in a type with %s", async (word) => {
    await loadPrintings(database, setsLines);
    expect(await names(`!"Cloud Sprite" ${word}`)).toEqual(["Cloud Sprite"]);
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
    // Scryfall: t:"legendary  creature" finds 3,617 cards, as t:"legendary creature" does.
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

  it("rejects a card when negated if any face matches", async () => {
    expect(await names('!"Westvale Abbey" -t:creature')).toEqual([]);
    expect(await names('!"Westvale Abbey" -t:land')).toEqual([]);
    expect(await names('!"Westvale Abbey" -t:instant')).toEqual([WESTVALE]);
    expect(await names("bolt -t:instant")).toEqual(["Boltwing Marauder", "Firebolt"]);
  });

  it("takes = as :, as Scryfall does", async () => {
    expect(await names("t=legendary")).toEqual(await names("t:legendary"));
  });

  it("takes % and _ as written", async () => {
    expect(await names("t:%")).toEqual([]);
    expect(await names("t:_and")).toEqual([]);
  });

  it("ignores what it can't search, with a warning, and searches the rest", async () => {
    for (const [text, kind, reason] of [
      // PostgreSQL's own words for what's wrong, as on Scryfall (Oct 30, 2026).
      ["t:/(/", "invalid", "invalid pattern: parentheses () not balanced"],
      ["type:/[a/", "invalid", "invalid pattern: brackets [] not balanced"],
    ] as const) {
      const result = await find(`${text} t:lizard`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Sprouting Thrinax"]);
      const span = { start: 0, end: text.length };
      expect(result.warnings, text).toEqual([{ text, kind, reason, span }]);
    }
  });
});

// Scryfall reads a type line or text word with a comparison it doesn't take and no
// value as the name word of the two, and a pattern after them as a name word of its own:
// after t:creature date<2026-11-01, t> gives the 12,053 cards of t and -t> the 6,281 of
// -t; t>/goblin/ the 97 of t /goblin/, -t>/goblin/ the 113 of -t /goblin/ and o>/ath/
// the 301 of o /ath/; and t>=/goblin/ and kw>/fly/ nothing, as no name holds t= or kw
// and fly (Nov 27, 2026; LOC-167).
describe("a type line or text word with a comparison it doesn't take, then no value or a pattern", () => {
  it("is the name word of the word and comparison, and the pattern a name word of its own", async () => {
    for (const [text, split, expected] of [
      ["t> t:lizard", "t t:lizard", ["Sprouting Thrinax"]],
      ["-t> t:lizard", "-t t:lizard", []],
      ["t>/thrinax/ t:lizard", "t /thrinax/ t:lizard", ["Sprouting Thrinax"]],
      ["-t>/thrinax/ t:lizard", "-t /thrinax/ t:lizard", []],
      ["o>/thrinax/ t:lizard", "o /thrinax/ t:lizard", ["Sprouting Thrinax"]],
      ["(t>/thrinax/ or !shock)", "(t /thrinax/ or !shock)", ["Shock", "Sprouting Thrinax"]],
      ["t>=/thrinax/ t:lizard", "t>= /thrinax/ t:lizard", []],
      ["kw</thrinax/ t:lizard", "kw /thrinax/ t:lizard", []],
    ] as const) {
      const result = await find(text);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(expected);
      expect(result.warnings, text).toEqual([]);
      expect(await names(split), split).toEqual(expected);
    }
  });
});

// Scryfall, Oct 31, 2026 (research note §2, "t: and the types Scryfall knows"): a word
// that names a type Scryfall knows matches that whole type; any other word, or a
// phrase, matches inside the type line.
describe("t: with a type Scryfall knows (#101)", () => {
  fixtures.also(async () => {
    await loadPrintings(database, typeWordLines);
  });

  it("matches the whole type, not a type that starts with it", async () => {
    // Scryfall: !Lander t:land include:extras finds nothing, t:lan finds the token.
    expect(await names("t:land include:extras")).not.toContain("Lander");
    expect(await names("t:lan include:extras")).toContain("Lander");
    // Scryfall: !"Alacrian Jaguar" t:mount and t:moun find it; t:mount gives 32 cards,
    // t:mountain 43; !"Invasion of Zendikar" t:bat finds nothing.
    expect(await names("t:mount")).toEqual(["Alacrian Jaguar"]);
    expect(await names("t:moun")).toEqual(["Alacrian Jaguar", "Mountain"]);
    expect(await names("t:mountain")).toEqual(["Mountain"]);
    expect(await names("t:bat")).toEqual(["Bartizan Bats"]);
    expect(await names("t:batt")).toEqual(["Invasion of Zendikar // Awakened Skyclave"]);
  });

  it("doesn't match a known type at the end of a longer word", async () => {
    // Scryfall: !"Medusa, Inhuman Queen" t:human finds nothing, t:huma finds her.
    expect(await names("t:human")).not.toContain("Medusa, Inhuman Queen");
    expect(await names("t:huma")).toContain("Medusa, Inhuman Queen");
    expect(await names("t:inhuman")).toEqual(["Medusa, Inhuman Queen"]);
  });

  it("matches a type only between spaces, but finds Urza's lands with t:urza", async () => {
    // Scryfall: !"Urza's Mine" t:urza and t:"urza's" find it, though t:bolas doesn't
    // find Bolas's; !"Urza's Power Plant" t:plant finds nothing, t:power and
    // t:"power-plant" find it.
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

  it("takes a known type whatever its capitals, negated or quoted", async () => {
    expect(await names("t:MOUNT")).toEqual(["Alacrian Jaguar"]);
    expect(await names('t:"mount"')).toEqual(["Alacrian Jaguar"]);
    expect(await names("t:moun -t:mount")).toEqual(["Mountain"]);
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

// #432: each of Scryfall's type catalogs is loaded, so a type from any of them matches
// only whole. Each test fails when its catalog is missing from what the import stores.
describe("t: with a type from each of Scryfall's type catalogs (#432)", () => {
  const SIEGE = "Invasion of Zendikar // Awakened Skyclave";
  const BESIEGER = "Snowman Besieger";

  fixtures.also(async () => {
    await loadPrintings(database, [...typeWordLines, ...typeCatalogLines]);
  });

  it("matches an artifact type whole", async () => {
    // Scryfall: !"The Mightstone and Weakstone" t:stone finds nothing, t:ston finds it;
    // t:stone gives 2 cards, t:ston -t:stone 1 (Nov 14, 2026).
    expect(await names("t:stone")).toEqual(["The Mind Stone"]);
    expect(await names("t:ston")).toEqual(["The Mightstone and Weakstone", "The Mind Stone"]);
  });

  it("matches an enchantment type whole", async () => {
    // Scryfall: t:plan gives 9 cards, the same 9 as t:/\bplan\b/ (Nov 14, 2026).
    expect(await names("t:plan")).toEqual(["Death to Our Enemies"]);
    expect(await names("t:pla")).toContain("Urza's Power Plant");
  });

  it("matches a land type whole", async () => {
    // Scryfall: !"Cheap Ass" t:town finds nothing, t:tow finds it (Nov 14, 2026).
    expect(await names("t:town")).toEqual(["Adventurer's Inn"]);
    expect(await names("t:tow")).toEqual(["Adventurer's Inn", "Cheap Ass"]);
  });

  it("matches a spell type whole", async () => {
    // Scryfall: !"Dictation Quillograph" t:trap finds nothing, t:tra finds it, each
    // with extras (Nov 14, 2026).
    expect(await names("t:trap include:extras")).toEqual(["Archive Trap"]);
    expect(await names("t:tra include:extras")).toContain("Dictation Quillograph");
  });

  // No real card can show these two: no type line holds a supertype or Siege, the one
  // battle type, inside a longer word (Scryfall: t:/siege/ -t:siege finds nothing, nor
  // does the same search for the seven supertypes; with extras, Nov 14, 2026). So the
  // card is made up, as Lander was to Land before it was printed: Bartizan Bats with a
  // type line that holds Snow and Siege inside longer words.
  it("matches a supertype and a battle type whole", async () => {
    const bats = typeWordLines.find((line) => line.includes('"name": "Bartizan Bats"'))!;
    const madeUp = {
      ...(JSON.parse(bats) as Record<string, unknown>),
      id: "00000000-0000-4000-8000-000000000432",
      oracle_id: "00000000-0000-4000-8000-000000004320",
      name: BESIEGER,
      type_line: "Creature — Snowman Besieger",
    };
    // The fixtures' one Snow card (mh1 224). Scryfall: t:snow gives 107 cards.
    const golem = statManaRuleLines.find((line) => line.includes('"name": "Icehide Golem"'))!;
    await loadPrintings(database, [golem, JSON.stringify(madeUp)]);
    expect(await names("t:sno")).toEqual(["Icehide Golem", BESIEGER]);
    expect(await names("t:snow")).toEqual(["Icehide Golem"]);
    expect(await names("t:sieg")).toEqual([SIEGE, BESIEGER]);
    expect(await names("t:siege")).toEqual([SIEGE]);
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
    expect(await names("t:ROGUE -t:/rogue/ include:extras")).toEqual([BURAKOS, PARAGON]);
    expect(await names(`t:"rogue" -t:/rogue/ include:extras`)).toEqual([BURAKOS, PARAGON]);
    // Scryfall: !"Tajuru Paragon" t:cleric t:elf finds it, -t:rogue nothing.
    expect(await names("t:cleric t:elf include:extras")).toEqual([PARAGON]);
    expect(await names("-t:rogue include:extras")).not.toContain(PARAGON);
  });

  it("finds the type at the end of the line, with no full stop after it", async () => {
    // Made up: Tajuru Paragon's text with its line cut short after Rogue.
    const paragon = rulesTypeLines.find((line) => line.includes(`"name": "${PARAGON}"`))!;
    const cut = JSON.parse(paragon) as { oracle_text: string };
    cut.oracle_text = cut.oracle_text.replace(", Warrior, and Wizard.", "");
    await resetScryfall(database);
    await loadPrintings(database, [JSON.stringify(cut)]);
    expect(await names("t:rogue include:extras")).toEqual([PARAGON]);
    expect(await names("t:wizard include:extras")).toEqual([]);
  });

  it("gives a type only as a whole type, not to part of a word, a phrase or a pattern", async () => {
    // Scryfall: !"Tajuru Paragon" with t:rog, t:"elf rogue" and t:/wizard/ finds nothing.
    expect(await names("t:rog include:extras")).not.toContain(PARAGON);
    expect(await names(`t:"elf rogue" include:extras`)).not.toContain(PARAGON);
    expect(await names("t:/wizard/ include:extras")).not.toContain(PARAGON);
  });

  it("leaves a type the text gives only on a condition, and every creature type", async () => {
    // Scryfall: !"Phila, Unsealed" t:rebel finds nothing; t:goblin -t:/goblin/ nothing.
    expect(await names("t:rebel include:extras")).toEqual([]);
    expect(await names("t:phyrexian include:extras")).toEqual([]);
    expect(await names("t:goblin -t:/goblin/ include:extras")).toEqual([]);
  });

  it("puts such a card in a party and among outlaws", async () => {
    // Scryfall: is:party and is:outlaw, each without the types in the type line and
    // without changelings, give these two and Stonework Packbeast and Veteran Adventurer
    // (Oct 31, 2026).
    const party = "is:party -t:/cleric|rogue|warrior|wizard/ -kw:changeling include:extras";
    const outlaw =
      "is:outlaw -t:/assassin|mercenary|pirate|rogue|warlock/ -kw:changeling include:extras";
    expect(await names(party)).toEqual([BURAKOS, PARAGON]);
    expect(await names(outlaw)).toEqual([BURAKOS, PARAGON]);
  });
});

const RAVAGER = "Arcbound Ravager";
const BLOODCASTER = "Voldaren Bloodcaster // Bloodbat Summoner";
const FIRE_ICE = "Fire // Ice";

describe("o: (rules text)", () => {
  it.each(["o:æther", 'fo="ÆTHER"', "o:/æther/", "fo:/æther/"])(
    "reads æ as ae in rules text with %s",
    async (word) => {
      await loadPrintings(database, layoutLines);
      expect(await names(`!"Chaotic Aether" include:extras ${word}`)).toEqual(["Chaotic Aether"]);
    },
  );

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
    // Scryfall: o:"flying haste" finds nothing, o:"flying, haste" 104 cards (Oct 30, 2026).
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
    // The space before the reminder goes with it (Scryfall: Lightning Runner matches
    // o:"{e}{e}, then you may pay", Oct 30, 2026).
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

  it("rejects a card when negated if any face matches", async () => {
    expect(await names('!"Fire // Ice" -o:draw')).toEqual([]);
    expect(await names('!"Fire // Ice" -o:fire')).toEqual([]);
    expect(await names('!"Fire // Ice" -o:flying')).toEqual([FIRE_ICE]);
  });

  it("takes % and _ as written", async () => {
    expect(await names("o:%")).toEqual([]);
    expect(await names("o:_raw")).toEqual([]);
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
    // Scryfall: o:"this turn" -o:"~" finds 1,102 cards, o:"this creature" -o:"~" none
    // (Oct 30, 2026). Ethereal Haze: "dealt by creatures this turn".
    expect(await names('o:"by creatures ~"')).toEqual([]);
  });

  it("matches the part of a name before a comma", async () => {
    expect(await names('o:"~ enters tapped"')).toEqual([ALIRIOS]);
    expect(await names('o:"~ doesn\'t untap"')).toEqual([ALIRIOS]);
  });

  it('matches the part of a name before "of" or "the"', async () => {
    // Scryfall finds both (Oct 30, 2026): Krydle of Baldur's Gate says "Whenever Krydle
    // deals combat damage", Phage the Untouchable "Whenever Phage deals combat damage".
    expect(await names('o:"whenever ~ deals combat damage"')).toEqual([
      "Glint-Eye Nephilim",
      "Krydle of Baldur's Gate",
      "Phage the Untouchable",
    ]);
  });

  it('doesn\'t match a name holding "." or "!"', async () => {
    // Scryfall finds neither (Oct 30, 2026): Black Waltz No. 3 says "Black Waltz No. 3
    // deals 2 damage", Kaboom! "Kaboom! deals damage". Mr. Foxglove, J. Jonah Jameson,
    // Dr. McCoy and M.O.D.O.K. aren't found by their names either.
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

  it("rejects a card when negated", async () => {
    expect(await names('!"Wasteland" -o:"sacrifice ~"')).toEqual([]);
    expect(await names('!"Wasteland" -o:"exile ~"')).toEqual(["Wasteland"]);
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
    // Within one face a pattern runs across lines (Scryfall finds it, Oct 30, 2026).
    expect(await names('!"Westvale Abbey" o:/token(.|\\n)*untap it/')).toEqual([WESTVALE]);
    expect(await names("o:/targets\\.(.|\\n)*tap target/")).toEqual([]);
  });

  it("reads \\b as a word boundary, the same as \\y", async () => {
    // Firebolt says "Flashback" (Scryfall: !"Firebolt" o:/\bflash\b/ finds nothing).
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
    // Scryfall finds each (Oct 30, 2026): !"Shock" o:/^~ deals/, !"Krydle of Baldur's
    // Gate" o:/whenever ~ deals/, !"Alirios, Enraptured" o:/^~ enters tapped\.$/.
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
    // In text read for ~, "this creature" is ~ too, so a pattern holding both ~ and
    // "this creature" can't find it, as on Scryfall: Glint-Eye Nephilim says "Whenever
    // this creature deals …" and later ": This creature gets +1/+1" (Oct 30, 2026).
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

  it("rejects a card when negated if any face matches", async () => {
    expect(await names('!"Westvale Abbey" -o:/^flying/')).toEqual([]);
    expect(await names('!"Fire // Ice" -o:/^draw/')).toEqual([]);
    expect(await names('!"Fire // Ice" -o:/^flying/')).toEqual([FIRE_ICE]);
    expect(await names('!"Voldaren Bloodcaster" -fo:/sacrifice ~/')).toEqual([]);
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

  it("searches each face on its own, and rejects a card when negated if any face matches", async () => {
    expect(await names('fo:"targets. tap"')).toEqual([]);
    expect(await names('!"Voldaren Bloodcaster" -fo:"sacrifice this token"')).toEqual([]);
    expect(await names('!"Voldaren Bloodcaster" -o:"sacrifice this token"')).toEqual([BLOODCASTER]);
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

  it("reads other letters as part of a known keyword", async () => {
    const result = await find("kw:flyıng t:creature");
    expect(result.warnings).toEqual([]);
    expect(result.cards.map((card) => card.name)).toEqual([
      "Black Waltz No. 3",
      "Boltwing Marauder",
      BLOODCASTER,
      WESTVALE,
    ]);
  });

  it("finds nothing for a keyword some printing lists but no card here has", async () => {
    // Specialize is listed only by Arena cards, which the import reads and skips.
    await loadPrintings(database, [], { digital: digitalKeywordLines });
    const result = await find("kw:specialize");
    expect(result.cards).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("ignores a keyword no printing lists, with a warning, and searches the rest, as Scryfall does", async () => {
    // Scryfall: !"Llanowar Elves" kw:fly finds the card, warning "Unknown keyword
    // “fly”" (Oct 30, 2026). A part of a keyword is no keyword.
    for (const text of ["kw:fly", "kw:first", 'kw:"modular 1"', 'keyword:"!"']) {
      const result = await find(`${text} t:lizard`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Sprouting Thrinax"]);
      const value = text.slice(text.indexOf(":") + 1).replaceAll('"', "");
      expect(result.warnings, text).toEqual([
        {
          text,
          kind: "unknown",
          reason: `unknown keyword "${value}"`,
          span: { start: 0, end: text.length },
        },
      ]);
    }
  });

  it("ignores a keyword holding a control character, with a warning", async () => {
    // Scryfall: kw:fly U+0001 ing finds every card, warning "Unknown keyword “fly U+0001
    // ing”" (Nov 24, 2026).
    const text = "kw:fly\x01ing";
    const result = await find(`${text} t:lizard`);
    expect(result.cards.map((card) => card.name)).toEqual(["Sprouting Thrinax"]);
    expect(result.warnings).toEqual([
      {
        text,
        kind: "unknown",
        reason: 'unknown keyword "fly\x01ing"',
        span: { start: 0, end: text.length },
      },
    ]);
  });

  it("ignores spaces, hyphens and other marks in a keyword, as Scryfall does", async () => {
    // Scryfall gives kw:firststrike, kw:first_strike and kw:"first-strike" the same 398
    // cards as kw:"first strike" (Oct 30, 2026).
    const firstStrike = ["Edgar Markov", "Emeritus of Conflict // Lightning Bolt"];
    for (const spelling of [
      'kw:"first strike"',
      "kw:firststrike",
      "kw:first_strike",
      'kw:"First-Strike"',
    ]) {
      const result = await find(spelling);
      expect(result.warnings, spelling).toEqual([]);
      expect(
        result.cards.map((card) => card.name),
        spelling,
      ).toEqual(firstStrike);
    }
  });

  it("matches a keyword from either face, and rejects the card when negated", async () => {
    expect(await names('!"Westvale Abbey" kw:lifelink')).toEqual([WESTVALE]);
    expect(await names('!"Westvale Abbey" -kw:lifelink')).toEqual([]);
    expect(await names("bolt -kw:flying")).toEqual([
      "Emeritus of Conflict // Lightning Bolt",
      "Firebolt",
      "Lightning Bolt",
    ]);
  });
});

describe("ft: (flavour text)", () => {
  it("validates the pattern after expanding typed æ", async () => {
    const card = '!"A Good Day to Die"';
    const valid = await find(`${card} ft:/[æ-z]/`);
    expect(valid.warnings).toEqual([]);
    expect(valid.cards.map((printing) => printing.name)).toEqual(["A Good Day to Die"]);

    const invalid = await find(`${card} ft:/[z-æ]/`);
    expect(invalid.warnings).toMatchObject([
      {
        text: "ft:/[z-æ]/",
        kind: "invalid",
        reason: "invalid pattern: invalid character range",
      },
    ]);
    expect(invalid.cards.map((printing) => printing.name)).toEqual(["A Good Day to Die"]);
  });

  it.each(["ft:æther", "ft:/æther/"])(
    "reads typed æ as ae in flavour text with %s",
    async (word) => {
      const ascii = editedLine(searchLine("Lightning Bolt", "lea"), 1, {
        flavor_text: "The Aether.",
      });
      const ligature = editedLine(searchLine("Shock", "m21"), 2, {
        flavor_text: "The Æther.",
      });
      await loadPrintings(database, [ascii, ligature]);
      expect(await names(word)).toEqual(["Lightning Bolt"]);
    },
  );

  it("matches a word in the flavour text, whatever its capitals, inside longer words too", async () => {
    expect(await names("ft:dove")).toEqual(["Ethereal Haze", BLOODCASTER]);
    expect(await names("flavor:DOVE")).toEqual(await names("ft:dove"));
    expect(await names("ft=dove")).toEqual(await names("ft:dove"));
    expect(await names("ft:proverb")).toEqual(["A Good Day to Die"]);
  });

  it("takes flavour:, flavortext: and flavourtext: as ft:", async () => {
    // Scryfall: t:pest flavour:x, flavortext:x and flavourtext:x give the 2 cards ft:x
    // does, and flavour:/x/ the 2 ft:/x/ does (Nov 23, 2026).
    expect(await names("flavour:dove")).toEqual(await names("ft:dove"));
    expect(await names("flavortext:DOVE")).toEqual(await names("ft:dove"));
    expect(await names("flavourtext=dove")).toEqual(await names("ft:dove"));
    expect(await names("flavour:/dove/")).toEqual(await names("ft:/dove/"));
    expect((await find("flavour:dove")).warnings).toEqual([]);
  });

  it("takes a word's name with underscores or hyphens anywhere in it", async () => {
    // Scryfall: t:pest flavor_text:x, flavor-text:x, fla_vor:x, _flavor:x and
    // flavor-:x give ft:x's 2 cards, and t:pest ty-pe:legendary and t-:legendary
    // t:legendary's 3 (Nov 23, 2026).
    for (const text of ["flavor_text:dove", "Flavor-Text:dove", "fla_vor:dove", "_flavor:dove"]) {
      expect(await names(text), text).toEqual(await names("ft:dove"));
      expect((await find(text)).warnings, text).toEqual([]);
    }
    expect(await names("-flavor_text:dove")).toEqual(await names("-ft:dove"));
    expect(await names("ty-pe:creature")).toEqual(await names("t:creature"));
    expect(await names("o_racle:flying")).toEqual(await names("o:flying"));
  });

  it("reads a word's name with two hyphens together in it as a name", async () => {
    // Scryfall reads `--` as an em dash, which no word's name holds: t:pest
    // flavor--text:x, t--:legendary and __flavor--text__:x find nothing, with no warning,
    // and t:pest -flavor--text:x gives the 8 Pests (Nov 24, 2026).
    for (const text of ["flavor--text:dove", "t--:creature", "__flavor--text__:dove"]) {
      expect(await names(text), text).toEqual([]);
      expect((await find(text)).warnings, text).toEqual([]);
    }
    expect(await names("-flavor--text:dove")).toEqual(await names("-zzzzq"));
  });

  it("takes a quoted phrase, punctuation and accents as written", async () => {
    // Scryfall (Oct 30, 2026): Voldaren Bloodcaster matches ft:"weddings? how quaint"
    // and ft:"weddings?  how quaint", not ft:"weddings how quaint"; Lim-Dûl's Hex
    // matches ft:"lim-dûl", not ft:"lim-dul"; A Good Day to Die, whose attribution is
    // on a line of its own, doesn't match ft:"warriors. —klingon".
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

  it("rejects a card when negated if any face matches, and keeps cards without flavour text", async () => {
    expect(await names('!"Voldaren Bloodcaster" -ft:rice')).toEqual([]);
    expect(await names('!"Voldaren Bloodcaster" -ft:dragon')).toEqual([BLOODCASTER]);
    // Boltwing Marauder's flavour text says "lightning"; the rest have none.
    expect(await names("bolt -ft:lightning")).toEqual([
      "Emeritus of Conflict // Lightning Bolt",
      "Firebolt",
      "Lightning Bolt",
    ]);
  });
});

describe("ft: patterns", () => {
  it("anchors at each line of a face's flavour text, whatever its capitals", async () => {
    expect(await names("ft:/^—nissa revane$/")).toEqual([
      "Ulvenwald Captive // Ulvenwald Abomination",
    ]);
    expect(await names("flavor:/^—NISSA/")).toEqual(await names("ft:/^—nissa revane$/"));
  });

  it("reads \\b as a word boundary", async () => {
    expect(await names("ft:/\\bdove\\b/")).toEqual(["Ethereal Haze"]);
    expect(await names("ft:/dove/")).toEqual(["Ethereal Haze"]);
  });

  it("reads only the front face's flavour text, as Scryfall's do", async () => {
    // Scryfall (Oct 30, 2026): !"Voldaren Bloodcaster" ft:/doves/, !"Westvale Abbey"
    // ft:/griselbrand/ and !"Reckless Waif" ft:/purse/ find nothing, though ft:doves,
    // ft:griselbrand and ft:purse find them by their backs, and !"Reckless Waif"
    // ft:/alone/ finds it by its front.
    expect(await names('!"Voldaren Bloodcaster" ft:/doves/')).toEqual([]);
    expect(await names('!"Westvale Abbey" ft:/griselbrand/')).toEqual([]);
    // Ulvenwald Captive's front ends "—Nissa Revane", its back says "twisting".
    expect(await names("ft:/twisting/")).toEqual([]);
    expect(await names("ft:/revane$/")).toEqual(["Ulvenwald Captive // Ulvenwald Abomination"]);
  });

  it("tells a printing's front face by its faces, not by a name with //", async () => {
    const captive = JSON.parse(
      searchLines.find((line) => line.includes('"Ulvenwald Captive // '))!,
    );
    captive.id = "0dbaef61-fa39-4ea7-bc21-445401c373e8";
    captive.name = "Ulvenwald Captive";
    delete captive.card_faces[0].flavor_text;
    await resetScryfall(database);
    await loadPrintings(database, [JSON.stringify(captive)]);

    expect(await names("ft:twisting")).toEqual(["Ulvenwald Captive"]);
    expect(await names("ft:/twisting/")).toEqual([]);
  });

  it("reads an adventure card's flavour text, which is on its first face", async () => {
    // Scryfall (Oct 30, 2026): !"Obyra's Attendants" ft:/shrieked/ finds it.
    await loadPrintings(database, [bonecrusher]);
    expect(await names("ft:/every tale/")).toEqual(["Bonecrusher Giant // Stomp"]);
  });

  it("rejects a card when negated if the front face matches, and keeps cards without flavour text", async () => {
    expect(await names('!"Voldaren Bloodcaster" -ft:/rice/')).toEqual([BLOODCASTER]);
    expect(await names('!"Ulvenwald Captive" -ft:/revane/')).toEqual([]);
    expect(await names("bolt -ft:/lightning/")).toEqual([
      "Emeritus of Conflict // Lightning Bolt",
      "Firebolt",
      "Lightning Bolt",
    ]);
  });
});

describe("rules text, keyword and flavour text words", () => {
  it("ignores what they can't search, with a warning, and search the rest", async () => {
    for (const [text, kind, reason] of [
      // PostgreSQL's own words for what's wrong, as on Scryfall (Oct 30, 2026).
      ["o:/(/", "invalid", "invalid pattern: parentheses () not balanced"],
      ["fulloracle:/[a/", "invalid", "invalid pattern: brackets [] not balanced"],
      ["flavor:/(/", "invalid", "invalid pattern: parentheses () not balanced"],
      // Scryfall: "Unknown regular expression keyword “kw”" (Oct 30, 2026).
      ["kw:/fly/", "unknown", "kw: takes no pattern"],
    ] as const) {
      const result = await find(`${text} t:lizard`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Sprouting Thrinax"]);
      const span = { start: 0, end: text.length };
      expect(result.warnings, text).toEqual([{ text, kind, reason, span }]);
    }
  });
});

// Scryfall (Nov 23, 2026, research note §2, "Quote marks"): a curly quote mark in a
// value matches the straight one, plain, quoted or in a pattern. With date<2026-11-01,
// o:don’t t:instant finds the 88 cards o:don't t:instant does, o:"can’t be blocked" the
// 550 of o:"can't be blocked", o:'has “{t}: add' the 26 of o:'has "{t}: add', and
// o:donʼt t:instant none; t:urza’s finds the 8 of t:urza's.
describe("a curly quote mark in t:, o:, fo: and ft: (#572)", () => {
  const KRYDLE = "Krydle of Baldur's Gate";

  it("matches the straight one in rules text, a word, a phrase or a pattern", async () => {
    expect(await names("o:doesn’t")).toEqual(["Alirios, Enraptured"]);
    expect(await names("o:doesn‘t")).toEqual(await names("o:doesn't"));
    expect(await names('o:"can’t be blocked"')).toEqual([KRYDLE]);
    expect(await names("o:“can’t be blocked”")).toEqual([KRYDLE]);
    expect(await names("o:/can’t be blocked/")).toEqual([KRYDLE]);
    // Agents of HYDRA says it only in reminder text.
    expect(await names('fo:"can’t be blocked"')).toEqual(["Agents of HYDRA", KRYDLE]);
    expect(await names("fo:/can’t be blocked/")).toEqual(["Agents of HYDRA", KRYDLE]);
  });

  it("matches the straight one in flavour text, a double mark too", async () => {
    // Firebolt: "There's more where that came from!"
    expect(await names("ft:there’s")).toEqual(["Firebolt"]);
    expect(await names("ft:'“there'")).toEqual(["Firebolt"]);
    expect(await names("ft:/^“there’s/")).toEqual(["Firebolt"]);
  });

  it("matches the straight one in the type line, a known type's too", async () => {
    await loadPrintings(database, typeWordLines);
    const urzas = ["Urza's Mine", "Urza's Power Plant"];
    expect(await names("t:urza’s")).toEqual(urzas);
    expect(await names("t:“urza’s”")).toEqual(urzas);
    expect(await names("t:/urza’s/")).toEqual(urzas);
    expect(await names("t:land -t:urza’s")).toEqual(await names("t:land -t:urza's"));
  });

  it("matches whatever its capitals, with =, or negated", async () => {
    expect(await names('O:"CAN’T BE BLOCKED"')).toEqual([KRYDLE]);
    expect(await names('o="can’t be blocked"')).toEqual([KRYDLE]);
    expect(await names(`!"${KRYDLE}" -o:"can’t be blocked"`)).toEqual([]);
    expect(await names(`!"${KRYDLE}" -o:"can't be blocked"`)).toEqual([]);
  });

  it("leaves a mark that isn't a quote mark as written", async () => {
    expect(await names('o:"canʼt be blocked"')).toEqual([]);
    expect(await names('o:"can`t be blocked"')).toEqual([]);
  });
});

// Scryfall (Nov 24, 2026, research note §2, "Other typed marks"): a typed en dash
// matches the em dash, plain, quoted or in a pattern; and o:, but not fo:, reads a
// minus sign as a hyphen, anywhere in the text. With date<2026-11-01,
// o:"landfall – whenever" finds the 185 cards o:"landfall — whenever" does, o:"-3:" 103
// and o:"−3:" none, fo:"−3:" 103 and fo:"-3:" none; and o:"[-12]: take" finds
// Ichormoon Gauntlet.
describe("dashes in t:, o:, fo: and ft: (#598)", () => {
  const EDGAR = "Edgar Markov";
  const KRYDLE = "Krydle of Baldur's Gate";
  const TAMIYO = "Tamiyo, Compleated Sage";
  const GAUNTLET = "Ichormoon Gauntlet";

  fixtures.also(async () => {
    const tamiyo = statManaRuleLines.find((line) => line.includes(`"name": "${TAMIYO}"`))!;
    await loadPrintings(database, [tamiyo]);
  });

  it("matches an en dash with the em dash, and not with a hyphen", async () => {
    // Edgar Markov: "Eminence — Whenever you cast another Vampire spell, …"
    expect(await names('o:"eminence – whenever"')).toEqual([EDGAR]);
    expect(await names("o:/eminence – whenever/")).toEqual([EDGAR]);
    expect(await names('fo:"eminence – whenever"')).toEqual([EDGAR]);
    expect(await names('o:"eminence - whenever"')).toEqual([]);
    // A Good Day to Die: "…\n—Klingon proverb"
    expect(await names('ft:"–klingon"')).toEqual(["A Good Day to Die"]);
    expect(await names("ft:/–klingon/")).toEqual(["A Good Day to Die"]);
    expect(await names('t:"creature – human elf"')).toEqual([KRYDLE]);
    expect(await names("t:/creature – human elf/")).toEqual([KRYDLE]);
  });

  it("reads a minus sign in o: as a hyphen, anywhere in the text", async () => {
    // Tamiyo, Compleated Sage: "−X: Exile target nonland permanent card …"
    expect(await names('o:"-x: exile"')).toEqual([TAMIYO]);
    expect(await names("o:/-x: exile/")).toEqual([TAMIYO]);
    expect(await names('o:"−x: exile"')).toEqual([]);
    expect(await names("o:/−/")).toEqual([]);
    // Ichormoon Gauntlet: 'Planeswalkers you control have "[0]: Proliferate" and
    // "[−12]: Take an extra turn after this one."'
    expect(await names('o:"[-12]: take"')).toEqual([GAUNTLET]);
  });

  it("reads it so for a pattern that holds no hyphen or minus sign of its own", async () => {
    // Scryfall, with date<2026-11-01 (Nov 24, 2026): o:/\u002d3:/ finds the 103 cards
    // o:/-3:/ does, and o:/\u22123:/ none.
    expect(await names("o:/\\u002dx: exile/")).toEqual([TAMIYO]);
    expect(await names("o:/\\u2212x: exile/")).toEqual([]);
    expect(await names("fo:/\\u2212x: exile/")).toEqual([TAMIYO]);
  });

  it("matches a minus sign whatever its capitals, with =, or negated", async () => {
    expect(await names('O:"-X: EXILE"')).toEqual([TAMIYO]);
    expect(await names('o="-x: exile"')).toEqual([TAMIYO]);
    expect(await names(`!"${TAMIYO}" -o:"-x: exile"`)).toEqual([]);
    expect(await names(`!"${TAMIYO}" -o:"−x: exile"`)).toEqual([TAMIYO]);
  });

  it("leaves a minus sign in fo: as written", async () => {
    expect(await names('fo:"−x: exile"')).toEqual([TAMIYO]);
    expect(await names('fo:"-x: exile"')).toEqual([]);
    expect(await names('fo:"[−12]: take"')).toEqual([GAUNTLET]);
  });

  it("leaves the other dashes as written", async () => {
    // A horizontal bar (U+2015) and a figure dash (U+2012), then U+2010, an em dash
    // and an en dash.
    expect(await names('o:"eminence ― whenever"')).toEqual([]);
    expect(await names('o:"eminence ‒ whenever"')).toEqual([]);
    expect(await names('o:"‐x: exile"')).toEqual([]);
    expect(await names('o:"—x: exile"')).toEqual([]);
    expect(await names('o:"–x: exile"')).toEqual([]);
  });
});

// Scryfall (Nov 24, 2026, research note §2, "Other typed marks"): two hyphens together
// are an em dash, paired from the left, plain, quoted or in a pattern. With
// date<2026-11-01, o:"landfall -- whenever" and o:/landfall -- whenever/ find the 185
// cards o:"landfall — whenever" does; t:dragon o:/---?/ finds the 43 of t:dragon o:"—",
// and t:dragon o:/[a--]/ 425 cards, as a pattern [a—]; and o:"--3" finds nothing.
describe("two hyphens in t:, o:, fo: and ft: (#609)", () => {
  const EDGAR = "Edgar Markov";
  const KRYDLE = "Krydle of Baldur's Gate";
  const TAMIYO = "Tamiyo, Compleated Sage";

  fixtures.also(async () => {
    const tamiyo = statManaRuleLines.find((line) => line.includes(`"name": "${TAMIYO}"`))!;
    await loadPrintings(database, [tamiyo]);
  });

  it("matches two hyphens with the em dash", async () => {
    // Edgar Markov: "Eminence — Whenever you cast another Vampire spell, …"
    expect(await names('o:"eminence -- whenever"')).toEqual([EDGAR]);
    expect(await names("o:/eminence -- whenever/")).toEqual([EDGAR]);
    expect(await names('fo:"eminence -- whenever"')).toEqual([EDGAR]);
    expect(await names("o:--")).toEqual(await names("o:—"));
    expect(await names("o:—")).toContain(EDGAR);
    // A Good Day to Die: "…\n—Klingon proverb"
    expect(await names('ft:"--klingon"')).toEqual(["A Good Day to Die"]);
    expect(await names("ft:/--klingon/")).toEqual(["A Good Day to Die"]);
    expect(await names('t:"creature -- human elf"')).toEqual([KRYDLE]);
    expect(await names("t:/creature -- human elf/")).toEqual([KRYDLE]);
  });

  it("reads a non-breaking hyphen beside a hyphen as a hyphen, never paired (LOC-27)", async () => {
    // Scryfall: o:/‑‑?x: exile/, o:/‑-?x: exile/ and o:/-‑?x: exile/ find the 2 cards of
    // o:/-x: exile/, Tamiyo, Compleated Sage first; t:dragon o:/‑‑?/ finds the 25 with a
    // hyphen, where o:/---?/ finds the 43 of o:"—"; and o:"eminence ‑‑ whenever" and
    // o:"‑-x: exile" find nothing (Nov 27, 2026).
    for (const text of [
      "o:/\u2011\u2011?x: exile/",
      "o:/\u2011-?x: exile/",
      "o:/-\u2011?x: exile/",
    ]) {
      expect(await names(text), text).toEqual([TAMIYO]);
    }
    expect(await names('o:"eminence \u2011\u2011 whenever"')).toEqual([]);
    expect(await names('o:"\u2011-x: exile"')).toEqual([]);
  });

  it("matches them whatever the capitals, with =, or negated", async () => {
    expect(await names('O:"EMINENCE -- WHENEVER"')).toEqual([EDGAR]);
    expect(await names('o="eminence -- whenever"')).toEqual([EDGAR]);
    expect(await names(`!"${EDGAR}" -o:"eminence -- whenever"`)).toEqual([]);
  });

  it("pairs hyphens from the left", async () => {
    expect(await names("o:/eminence ---? whenever/")).toEqual([EDGAR]);
    expect(await names("o:/eminence ----? whenever/")).toEqual([EDGAR]);
    expect(await names('o:"eminence --- whenever"')).toEqual([]);
  });

  it("checks a pattern as it reads it", async () => {
    const result = await find("o:/eminence [a--] whenever/");
    expect(result.cards.map((card) => card.name)).toEqual([EDGAR]);
    expect(result.warnings).toEqual([]);
  });

  it("leaves a lone hyphen as it was", async () => {
    // Tamiyo, Compleated Sage: "−X: Exile target nonland permanent card …"
    expect(await names('o:"-x: exile"')).toEqual([TAMIYO]);
    expect(await names('o:"--x: exile"')).toEqual([]);
    expect(await names('o:"eminence - whenever"')).toEqual([]);
  });
});

// Scryfall (Nov 27, 2026, research note §2, "A backslash in a value"): in t:, o:, fo: and
// ft:, quoted or not, a `\` makes the character after it plain, and one with nothing after
// it matches nothing. With date<2026-11-01, o:"dr\aw a card", o:'dr\aw a card', o:"draw\ a
// card" and o:"\draw a card" find the 2,489 cards of o:"draw a card", o:dr\aw the 3,688 of
// o:draw, and t:"dra\gon" and t:dra\gon the 428 of t:dragon, where o:"dr\\aw a card" and
// t:"dra\\gon" find nothing. Magical Hacker, whose flavour text holds `(4|\|` and `/\r3`,
// is found by ft:"/\\r3", ft:IVI0/\\ and ft:"\\", and not by ft:"/\r3", ft:"/\" or
// ft:IVI0/\.
describe("a backslash in t:, o:, fo: and ft: (LOC-37)", () => {
  const HACKER = "Magical Hacker";
  const EDGAR = "Edgar Markov";
  const DRAW_A_CARD = ["A Good Day to Die", FIRE_ICE];

  it("makes the character after it plain, quoted or not", async () => {
    for (const text of [
      String.raw`o:"dr\aw a card."`,
      String.raw`o:'dr\aw a card.'`,
      String.raw`o:"draw\ a card."`,
      String.raw`o:"\draw a card."`,
      String.raw`o:"draw a card\."`,
    ]) {
      expect(await names(text), text).toEqual(DRAW_A_CARD);
    }
    expect(await names(String.raw`o:dr\aw`)).toEqual(await names("o:draw"));
    expect(await names(String.raw`fo:"dr\aw a card."`)).toEqual(await names('fo:"draw a card."'));
    expect(await names(String.raw`ft:"do\ve"`)).toEqual(["Ethereal Haze", BLOODCASTER]);
    expect(await names(String.raw`flavor:do\ve`)).toEqual(["Ethereal Haze", BLOODCASTER]);
    expect(await names(String.raw`t:"legendary cre\ature"`)).toEqual(
      await names('t:"legendary creature"'),
    );
    expect(await names(String.raw`t:cre\ature`)).toEqual(await names("t:creature"));
    expect(await names(String.raw`t:"\instant"`)).toEqual(await names("t:instant"));
  });

  it("reads two as one, which only text holding a backslash matches", async () => {
    for (const text of [
      String.raw`ft:"/\\r3"`,
      String.raw`ft:'/\\r3'`,
      String.raw`ft:IVI0/\\`,
      String.raw`ft:"\\"`,
      String.raw`ft:"(4|\\|"`,
    ]) {
      expect(await names(text), text).toEqual([HACKER]);
    }
    for (const text of [
      String.raw`ft:"/\r3"`,
      String.raw`ft:IVI0/\/$+3|2`,
      String.raw`ft:"\\\\"`,
      String.raw`o:"dr\\aw a card."`,
      String.raw`o:"dr\\\aw a card."`,
      String.raw`t:"legen\\dary"`,
    ]) {
      expect(await names(text), text).toEqual([]);
    }
  });

  it("finds nothing for one with nothing after it, and the term is still searched", async () => {
    for (const text of [String.raw`ft:"/\"`, "ft:IVI0/\\", String.raw`o:"\"`]) {
      const result = await find(text);
      expect(result.cards, text).toEqual([]);
      expect(result.warnings, text).toEqual([]);
    }
    expect(await names(String.raw`ft:"/\" or ft:dove`)).toEqual(await names("ft:dove"));
    expect(await names(String.raw`-ft:"/\"`)).toEqual(await names("-zzzzq"));
  });

  it("leaves the marks typed before it to be read as Scryfall reads them", async () => {
    // Scryfall, with date<2026-11-01: o:"\--" and o:"\–" find the 3,350 cards of o:"—",
    // and o:"-\-" nothing. Edgar Markov: "Eminence — Whenever you cast …"
    expect(await names(String.raw`o:"eminence \-- whenever"`)).toEqual([EDGAR]);
    expect(await names(String.raw`o:"eminence \– whenever"`)).toEqual([EDGAR]);
    expect(await names(String.raw`o:"eminence -\- whenever"`)).toEqual([]);
  });

  it("still reads ~ after it as the card", async () => {
    // Scryfall: o:"\~ deals 3 damage" date<2026-11-01 finds the 287 cards of
    // o:"~ deals 3 damage".
    expect(await names(String.raw`o:"\~ deals 2 damage"`)).toEqual(["Firebolt", FIRE_ICE, "Shock"]);
  });

  it("matches whatever the capitals, with =, or negated", async () => {
    expect(await names(String.raw`O:"DR\AW A CARD."`)).toEqual(DRAW_A_CARD);
    expect(await names(String.raw`o="dr\aw a card."`)).toEqual(DRAW_A_CARD);
    expect(await names(String.raw`!"Fire // Ice" -o:"dr\aw a card."`)).toEqual([]);
    expect(await names(String.raw`-o:"dr\aw a card."`)).toEqual(await names('-o:"draw a card."'));
  });
});

// Scryfall reads a type line or text word with any comparison but : and = as the name
// word of the whole term, the word as typed, the comparison and the value, of which a
// name word drops the < > and !, the quote marks and the spaces, and keeps an =: after
// t:creature date<2026-11-01, t>goblin, T>goblin, t>'goblin' and t>"gob lin" give the 6
// cards of tgoblin, t>"", t<"" and t>"." the 12,053 of t, o>"" 12,222, o>ath 14 (Gideon
// the Oathless among them), fo>g 12, kw>"" 85, ft>"" 881, type>"" 9 and oracle>"" 25;
// t>="", t>=goblin, t<=goblin, t!=goblin and t!="" find nothing, as no name holds t=;
// -t>goblin gives 18,282 and -o>"" 6,112, each with no warning (Nov 27, 2026; LOC-138).
describe("a type line or text word with a comparison it doesn't take", () => {
  it("is the name word of the whole term", async () => {
    for (const [text, expected] of [
      ["t>hrinax", ["Sprouting Thrinax"]],
      ["T<HRINAX", ["Sprouting Thrinax"]],
      ["t>'hrinax'", ["Sprouting Thrinax"]],
      ['t>"hri nax"', ["Sprouting Thrinax"]],
      ["t>=hrinax", []],
      ["t<=hrinax", []],
      ["t!=hrinax", []],
      ['!"Sprouting Thrinax" t>""', ["Sprouting Thrinax"]],
      ['!"Sprouting Thrinax" type>""', []],
      ['!"Sprouting Thrinax" t>=""', []],
      ['!"Sprouting Thrinax" -t>hrinax', []],
      ["!shock -t>hrinax", ["Shock"]],
      ["(t>hrinax or !shock)", ["Shock", "Sprouting Thrinax"]],
      ["t>hrinax t:goblin", []],
      ['!shock o>""', ["Shock"]],
      ["!shock o<ck", ["Shock"]],
      ['!shock oracle>""', []],
      ['!shock fo>""', []],
      ['!shock kw>""', []],
      // kw<fly is the name word kwfly, so no check of the keyword ignores it.
      ["!shock kw<fly", []],
      ['!shock ft>""', []],
      ['!shock -ft>""', ["Shock"]],
    ] as const) {
      const result = await find(text);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(expected);
      expect(result.warnings, text).toEqual([]);
    }
  });
});
