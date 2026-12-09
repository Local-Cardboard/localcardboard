import { setTimeout as delay } from "node:timers/promises";
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
  foldName,
  nameAsMatched,
  nameAsSpaced,
  nameLettersAsRead,
  nameWordAsMatched,
} from "@/db/fold";
import { rows } from "@/db/query";
import { search, searchWithTimeLimit, type SearchRequest } from "@/db/search/engine";
import { checkExactNames } from "@/db/search/exact-name-check";
import { displayOptionsOf } from "@/lib/search/display-options";
import { readAnyLength } from "@/lib/search/reader";
import { hasRealPostgres } from "./db";
import {
  cardNames,
  database,
  expectFinds,
  expectIgnored,
  expectNames,
  find,
  names,
  placeAfter,
  searchData,
} from "./search-data";
import {
  cardShapeLines,
  criteriaLines,
  editedLine,
  extrasLines,
  layoutLines,
  loadPrintings,
  markMissing,
  printingId,
  printingNicknameLines,
  searchLine,
  searchLines,
  tulsaArea,
} from "./search-fixtures";
import { researchNoteIsWords, researchNoteWords } from "./search-words";
import { syntheticId } from "./scryfall-fixtures";

searchData({ printings: searchLines, control: "Shock", controlSearch: "shock" });

interface NamedPrinting {
  id: string;
  name: string;
  flavor_name?: string;
  card_faces?: { name: string; flavor_name?: string }[];
  content_warning?: boolean;
}

// A printing's names as Scryfall gives them: its own, each face's, and its flavour name,
// which for a printing with faces is theirs, joined as its name joins them.
function namesOf({ name, flavor_name, card_faces: faces = [] }: NamedPrinting): Set<string> {
  const faceFlavorNames = faces.flatMap((face) => (face.flavor_name ? [face.flavor_name] : []));
  const flavorName = flavor_name ?? (faceFlavorNames.join(" // ") || undefined);
  return new Set([name, ...faces.map((face) => face.name), ...(flavorName ? [flavorName] : [])]);
}

const BOLTS = [
  ...["Boltwing Marauder", "Emeritus of Conflict // Lightning Bolt", "Firebolt"],
  ...["Lightning Bolt"],
];
const LIGHTNING_BOLTS = ["Emeritus of Conflict // Lightning Bolt", "Lightning Bolt"];
const LIM_DUL = ["Lim-Dûl's Hex", "Lim-Dûl the Necromancer"];
const CRISIS = "Human—Time Lord Meta-Crisis";

const named = (from: string, n: number, name: string, oracle_id?: string) =>
  editedLine(searchLine(from), n, { name, ...(oracle_id && { oracle_id }) });
const crisis = () => named("Shock", 9, CRISIS, "9d3a4e5f-6c7b-4a8d-9f0e-1a2b3c4d5e6f");
const mace = () => named("Shock", 30, "+2 Mace", "00000000-0000-4000-8000-0000000000b1");

describe("searching names", () => {
  it("matches plain words inside names, ignoring accents, hyphens, punctuation and capitals", async () => {
    await expectNames(["limdul", "lim-dul", "LIM-DÛL", "name:limdul"], LIM_DUL);
    expect(await names("bolt")).toEqual(BOLTS);
  });

  // As on Scryfall, a word of punctuation alone matches every name, and ★, # and ʼ none
  // (#184, #572, #598, #620). A non-breaking hyphen is a hyphen (#616, #643); beside a
  // hyphen it is one too, which never pairs into an em dash: one starting a term is a
  // minus sign, and the next starts the term (LOC-27). Scryfall keeps the marks in
  // quotes, where only a space matches every name.
  it("lets a word of punctuation alone match every name", async () => {
    await expectNames(
      [...["bolt //", "bolt &", "bolt —", "bolt –", "bolt ’", "bolt “", 'bolt " "']],
      BOLTS,
    );
    await expectNames(["bolt ★", "bolt #", "bolt ʼ"], []);
    expect(await names("lightning // bolt")).toEqual(LIGHTNING_BOLTS);
    expect(await names("lim‑dul")).toEqual(await names("lim-dul"));
    expect(await names("bolt ‑‑lightning")).toEqual(await names("bolt -lightning"));
    expect(await names("bolt ‑-lightning")).toEqual(await names("bolt -lightning"));
    expect(await names("bolt ‑‑t:instant")).toEqual(await names("bolt -t:instant"));
    const ignored = await find("bolt ‑‑c:r");
    expect(cardNames(ignored)).toEqual(BOLTS);
    const span = placeAfter("bolt ", "‑‑c:r");
    const reason = 'unknown search word "‑c"';
    expect(ignored.warnings).toEqual([{ text: "‑‑c:r", kind: "unknown", reason, span }]);
    for (const mark of ["…", "«", "»", "¿", "¡", "®"]) {
      await expectNames([`bolt ${mark}`, `bo${mark}lt`, `name:${mark}${mark} bolt`], BOLTS);
    }
    await expectNames(['bolt "%"', 'bolt "…"', 'bolt "&"', 'bolt name:"%"'], []);
    expect(await names('bolt -"%"')).toEqual(BOLTS);
  });

  // Scryfall keeps # + = ^ ~ in a name word, and · • ★ † × ° © ™ ・ →, so the name must
  // hold them. It drops the other marks first, so +.2 and +… find +2 Mace (#615, #620).
  it("keeps the marks Scryfall keeps in a name word, so the name must hold them", async () => {
    await loadPrintings(database, [mace()]);
    await expectNames(
      [...["+", "+2", "+2mace", "+2 mace", "+.2", "+…", "+*", "name:+", "NAME=+2", "+2 MÂCE"]],
      ["+2 Mace"],
    );
    await expectNames(
      [...["+1", "+mace", "mace+", "2+", "+2+", "+#", "+·", "+★", "#", "~", "^", "="]],
      [],
    );
    // Not =: bo=lt is a search word, bo, as on Scryfall, where drag=on is ignored.
    for (const mark of ["#", "^", "~", "·", "•", "★", "†", "×", "°", "©", "™", "・", "→"]) {
      await expectNames([`bo${mark}lt`, `bolt${mark}`], []);
    }
    expect(await names("=bolt")).toEqual([]);
    expect(await names("shock -+")).toEqual(["Shock"]);
    expect(await names("mace -+")).toEqual([]);
  });

  it("keeps those marks when matching a flavour name", async () => {
    await loadPrintings(database, [
      editedLine(searchLine("Shock"), 31, { flavor_name: "+2 Mace" }),
    ]);
    expect(await names("+2")).toEqual(["Shock"]);
    expect(await names("+mace")).toEqual([]);
  });

  // As on Scryfall (#620).
  it("reads a lone ! as a name of nothing, matching every name, and a lone minus sign as none", async () => {
    for (const text of ["bolt !", "bolt !!", "bolt !%", 'bolt !"…"', 'bolt !" "']) {
      await expectFinds(text, BOLTS);
    }
    await expectFinds("(! or shock) bolt", BOLTS);
    await expectNames(["bolt !+", "bolt -!"], []);
    for (const text of ["bolt -", "- bolt", "(bolt -)"]) await expectFinds(text, []);
    expect(await names("(- or shock)")).toEqual(["Shock"]);
  });

  // Scryfall keeps a control character in the word it touches, and no name holds one.
  // Tab, line feed, vertical tab, form feed, carriage return and U+0085 end the word.
  it("matches no name with a word holding a control character", async () => {
    const words = ["bolt\x01", "bolt\x1f", "bolt\x7f", "bolt\x9f", "bo\x01lt", "\x01bolt"];
    await expectNames([...words, '"lightning\x01bolt"', "name:bolt\x01"], []);
    expect(await names("bolt -bolt\x01")).toEqual(BOLTS);
    await expectNames(["bolt\t", "bolt\n", "bolt\v", "bolt\f", "bolt\r", "bolt\x85"], BOLTS);
  });

  // Scryfall reads a zero-width space (U+200B) as a space. It reads U+0085 so too, which
  // isn't followed: bo U+0085 lt finds bolt's cards here (Ronny, Nov 24, 2026; #633).
  it("reads a zero-width space as a space, and keeps U+0085 in the word", async () => {
    expect(await names("boltfire")).toEqual([]);
    expect(await names("bolt\u200bfire")).toEqual(["Firebolt"]);
    expect(await names("bolt\u200bor\u200bshock")).toEqual([...BOLTS, "Shock"]);
    expect(await names("bolt\x85fire")).toEqual([]);
  });

  // Scryfall composes a typed word, folds a letter's accents, and keeps a mark left
  // standing, which no name holds. U+037E and U+1FEF compose into ; and `.
  it("keeps a mark that stands apart from a letter, so it matches no name", async () => {
    for (const mark of ["́", "̈", "≮", "≯", "<\u0338"]) {
      const texts = [mark, `name:${mark}`, `NAME=${mark}`, `!${mark}`, `!"${mark}"`];
      await expectNames(
        texts.map((text) => `bolt ${text}`),
        [],
      );
      await expectNames([`bolt -${mark}`, `bolt -name:${mark}`], BOLTS);
      expect(await names(`(${mark} or shock)`), JSON.stringify(mark)).toEqual(["Shock"]);
    }
    await expectNames(["b́olt", "́bolt"], []);
    await expectNames(["bo\u0301lt", "name:bo\u0301lt", "bolt \u037e", "bolt \u1fef"], BOLTS);
    expect(await names('!"lightning bo\u0301lt"')).toEqual(await names('!"lightning bolt"'));
  });

  // Scryfall reads `--` as an em dash, not as a minus sign.
  it("reads two hyphens before a word as part of the word, not as a minus sign", async () => {
    await expectNames(["--bolt", "---bolt", "bolt --"], BOLTS);
    expect(await names("-—bolt")).toEqual(await names("-bolt"));
  });

  // As on Scryfall, `protection: red` is the name words `protection` and `red` (#184).
  // With = and no value Scryfall finds nothing, so ours still ignores it; with < or > it
  // is a name word (#650).
  it("reads a word with a colon and no value as a name word", async () => {
    expect(await names("lightning: bolt")).toEqual(await names("lightning bolt"));
    expect(await names("bolt fire:")).toEqual(["Firebolt"]);
    expect(await names("bolt -fire:")).toEqual(BOLTS.filter((name) => name !== "Firebolt"));
    const equals = await find("bolt fire=");
    expect(cardNames(equals)).toEqual(BOLTS);
    expect(equals.warnings).toEqual([
      { text: "fire=", kind: "skipped", reason: "has no value", span: { start: 5, end: 10 } },
    ]);
  });

  it("searches names for comparisons a search word doesn't take", async () => {
    const cases = {
      "is>land": "island",
      "f>ire": "fire",
      "f>ire/bolt/": "fire bolt",
      "s>/hock/": "s hock",
      'f>"ire or bolt"': "fire or bolt",
      'f>"ire/bolt"': "fire bolt",
      'order>""': "order",
      "(dir>e or f>ire) order:name": "(dire or fire) order:name",
      'not>""': "not",
      '-not>""': "-not",
    };
    for (const [text, bare] of Object.entries(cases)) {
      const expected = await find(bare);
      const result = await find(text);
      expect(result.cards, text).toEqual(expected.cards);
      expect(result.warnings, text).toEqual([]);
    }
  });

  it("splits a comparison's bare name at spaces inside quotes and keeps adjacent text", async () => {
    await loadPrintings(database, [named("Shock", 27, "Bolt on Fire")]);
    expect(await names('f>"ire bolt"')).toEqual(["Bolt on Fire", "Firebolt"]);
    expect(await names('f>"ire"bolt')).toEqual(["Firebolt"]);
  });

  // Scryfall reads a word it doesn't know, then < or >, as a name word, and drops the <
  // or >, with no warning; drag:on and drag=on are ignored there (#650).
  it("reads a word it doesn't know, then < or >, as a name word", async () => {
    for (const text of [...["bo<lt", "bolt<", "bo>lt", "bolt>", "bo<<lt", "bo<>lt", "BO<LT"]]) {
      await expectFinds(text, BOLTS);
    }
    await expectFinds('bo<"lt"', BOLTS);
    expect(await names('bo<"lt lightning"')).toEqual(LIGHTNING_BOLTS);
    expect(await names("bolt -fire<bolt")).toEqual(BOLTS.filter((name) => name !== "Firebolt"));
    expect(await names("(fire<bolt or shock)")).toEqual(["Firebolt", "Shock"]);
    for (const text of ["bo:lt", "bo=lt"]) {
      const result = await find(`shock ${text}`);
      expect(cardNames(result), text).toEqual(["Shock"]);
      const reasons = result.warnings.map((warning) => warning.reason);
      expect(reasons, text).toEqual(['unknown search word "bo"']);
    }
  });

  it("keeps the equals sign in name searches from unknown words", async () => {
    for (const text of ["drag<=on", "def>=5", "def!=5", "dragon<="]) {
      expect(await find(`shock ${text}`), text).toMatchObject({ total: 0, warnings: [] });
      expect(await names(`(shock or ${text})`), text).toEqual(["Shock"]);
    }
  });

  // As on Scryfall (LOC-32), a name word runs on through an opening bracket, which it
  // drops as it drops ( and ) anywhere in it. dragon(t:legendary) is one name word there,
  // and the ) after it closes nothing, so Scryfall refuses the search, and so does ours
  // (LOC-122; search-brackets.test.ts). An em dash right before the bracket ends the word
  // there still (Ronny, Nov 24, 2026; #610, not followed).
  it("reads a name word on through an opening bracket", async () => {
    for (const text of ["bo(lt", "bolt(", "(bo(lt)", "bolt((("]) await expectFinds(text, BOLTS);
    expect(await names("fire(bolt")).toEqual(["Firebolt"]);
    expect(await names("(fi(re or shock)")).toEqual(await names("(fire or shock)"));
    for (const text of ["bolt(t:instant)", "t:instant -bolt(t:instant)"]) {
      expect(await search(database.db, { text }), text).toMatchObject({
        ok: false,
        refusal: "unpaired-bracket",
        warnings: [{ text: ")", kind: "skipped", reason: "has no opening bracket" }],
      });
    }
    expect(await names("!shock(t:instant)")).toEqual(["Shock"]);
    expect(await names("bolt —(fire)")).toEqual(["Firebolt"]);
  });

  // As on Scryfall (#651), with no warning. A colon with no colon beside it is dropped.
  it("matches no name with two colons together, and reads a word before them into the name word", async () => {
    const none = [
      ...["::", "name::", ":::", "name:::", "::bolt", "bolt::", "bo::lt", "name::bolt"],
      ...["t::instant", "c::r", "!::", '!"::"'],
    ];
    for (const text of none) await expectFinds(`bolt ${text}`, []);
    await expectNames(["bolt -::", "bolt -name::", "bolt -name::bolt", "bolt -c::r"], BOLTS);
    await expectNames(["(:: or shock)", "(c::r or shock)"], ["Shock"]);
    await expectNames(["bolt :", "bolt :%:", "bolt :.:", "bolt name=:", 'bolt !":"'], BOLTS);
  });

  // Old printings spell Aether with Æ, and players still type it.
  it("reads Æ as ae", async () => {
    await expectNames(["æther", '!"Æther Vial"'], ["Aether Vial"]);
  });

  // Scryfall reads the letters Unicode's decomposition leaves whole, in a name word and an
  // exact name, capitals too: ø as o, ð and đ as d, þ as th, ß and ẞ as ss, œ as oe, ı as
  // i, ħ as h, ŧ as t, ĸ as k, ŀ and ł as l, ĳ as ij, ŉ as n and ŋ as ng. ſ and ƒ stay,
  // and a quoted phrase keeps each (#652).
  it("reads ø, ł, þ, ß, œ and the other letters with no accent to fold as Scryfall reads them", async () => {
    await loadPrintings(database, [
      named("Shock", 32, "Phoenix Assault of Boseiju", "00000000-0000-4000-8000-0000000000b2"),
    ]);
    const read = [
      ["ø", "o"],
      ["Ø", "o"],
      ["bølt", "bolt"],
      ["BØLT", "bolt"],
      ["name:bølt", "name:bolt"],
      ["bołt", "bolt"],
      ["BOŁT", "bolt"],
      ["ŀightning", "lightning"],
      ["Ŀightning", "lightning"],
      ["marauđer", "marauder"],
      ["MARAUĐER", "marauder"],
      ["marauðer", "marauder"],
      ["MARAUÐER", "marauder"],
      ["þe necromancer", "the necromancer"],
      ["ÞE NECROMANCER", "the necromancer"],
      ["aßault", "assault"],
      ["AẞAULT", "assault"],
      ["phœnix", "phoenix"],
      ["PHŒNIX", "phoenix"],
      ["lıghtning", "lightning"],
      ["ligħtning", "lightning"],
      ["LIGĦTNING", "lightning"],
      ["lighŧning", "lightning"],
      ["LIGHŦNING", "lightning"],
      ["shocĸ", "shock"],
      ["boseĳu", "boseiju"],
      ["BOSEĲU", "boseiju"],
      ["lightniŋ", "lightning"],
      ["LIGHTNIŊ", "lightning"],
      ["ŉ", "n"],
    ] as const;
    for (const [typed, plain] of read) {
      const found = await names(plain);
      expect(found.length, plain).toBeGreaterThan(0);
      expect(await names(typed), typed).toEqual(found);
    }
    expect(await names('!"lightning bølt"')).toEqual(await names('!"lightning bolt"'));
    expect(await names('!"Phœnix Assault of Boseĳu"')).toEqual(["Phoenix Assault of Boseiju"]);
    await expectNames(["ſhock", "ƒirebolt", '"lightning bølt"'], []);
  });

  // A card's name and flavour name are read so too: a card named Bjørn is found by bjørn
  // and bjorn (LOC-84).
  it("reads those letters in a card's name and flavour name as in a typed word", async () => {
    const bjorn = named(
      "Shock",
      33,
      "Bjørn, Þe Straße Phœnix",
      "00000000-0000-4000-8000-0000000000b3",
    );
    const lord = editedLine(searchLine("Wasteland"), 34, { flavor_name: "Łord of Ħeŋs" });
    await loadPrintings(database, [bjorn, lord]);
    await expectNames(
      [
        ...["bjørn", "bjorn", "BJØRN", "the strasse", "phoenix", "name:bjorn"],
        ...['!"bjorn, the strasse phoenix"', '!"Bjørn, Þe Straße Phœnix"'],
      ],
      ["Bjørn, Þe Straße Phœnix"],
    );
    await expectNames(["lord of hengs", "łord of ħeŋs", '!"lord of hengs"'], ["Wasteland"]);
  });

  it("folds each letter nameLettersAsRead reads, capitals too, in a name as in a typed word", async () => {
    const letters = Array.from({ length: 0xd800 }, (_, code) => String.fromCharCode(code)).filter(
      (character) => nameLettersAsRead(character) !== character,
    );
    const text = letters.join(" ");
    const typed = sql`${text}::text`;
    const [folded] = await rows<{ matched: string; folded: string; spaced: string }>(
      database.db,
      sql`SELECT ${nameAsMatched(typed)} AS matched, ${foldName(typed)} AS folded,
        ${nameAsSpaced(typed)} AS spaced`,
    );
    const asTyped = letters.map(nameWordAsMatched);
    expect(folded).toEqual({
      matched: asTyped.join(""),
      folded: asTyped.join(""),
      spaced: asTyped.join(" "),
    });
  });

  it("matches a quoted phrase as one piece", async () => {
    expect(await names('"lightning bolt"')).toEqual(LIGHTNING_BOLTS);
    expect(await names('"bolt lightning"')).toEqual([]);
  });

  it("matches ! with the exact name, or one face's name, ignoring capitals and accents", async () => {
    await expectNames(['!"Lightning Bolt"', '!"lightning bolt"'], LIGHTNING_BOLTS);
    await expectNames(["!fire", '!"fire // ice"'], ["Fire // Ice"]);
    expect(await names('!"lim-dul the necromancer"')).toEqual(["Lim-Dûl the Necromancer"]);
    expect(await names("!bolt")).toEqual([]);
  });

  it("reads curly and single quotes as quotes", async () => {
    await expectNames(["!“Lightning Bolt”", "!'Lightning Bolt'"], LIGHTNING_BOLTS);
  });

  it("reads a quote mark with no mark of its kind after it as part of the word", async () => {
    await expectNames(["'cause or bolt", "“cause or bolt"], BOLTS);
  });

  it("matches a curly quote mark in an exact name as the straight one", async () => {
    await loadPrintings(database, [
      named("Shock", 7, 'Henzie "Toolbox" Torre', "7a1e2c3d-4b5f-4e6a-8c7d-9e0f1a2b3c4d"),
      named("Shock", 8, "Urza's Saga", "8c2f3d4e-5b6a-4f7c-9e8d-0f1a2b3c4d5e"),
    ]);
    const henzie = ["!‘Henzie “Toolbox” Torre’", "!'Henzie “Toolbox” Torre'"];
    await expectNames(henzie, ['Henzie "Toolbox" Torre']);
    expect(await names("!“Urza’s Saga”")).toEqual(["Urza's Saga"]);
  });

  // As on Scryfall (#598).
  it("matches an en dash in a name: pattern as the em dash", async () => {
    await loadPrintings(database, [crisis()]);
    expect(await names("name:/human–time/")).toEqual([CRISIS]);
    await expectNames(["name:/human-time/", "name:/lim–dûl/"], []);
  });

  // As on Scryfall (#609); human--time and "human--time" drop the marks.
  it("matches two hyphens in a name as the em dash", async () => {
    await loadPrintings(database, [crisis()]);
    await expectNames(
      [...["name:/human--time/", "name:/--/", '!"Human--Time Lord Meta-Crisis"', "human--time"]],
      [CRISIS],
    );
    expect(await names('"human--time"')).toEqual([CRISIS]);
  });

  it("runs a name: pattern over the whole name, as written", async () => {
    expect(await names("name:/^lightning bolt$/")).toEqual(["Lightning Bolt"]);
    expect(await names("name:/fire \\/\\/ ice/")).toEqual(["Fire // Ice"]);
    expect(await names("name:/LIM-DÛL/")).toEqual(LIM_DUL);
    expect(await names("name:/lim-dul/")).toEqual([]);
    // A curly apostrophe matches a straight one (#572).
    expect(await names("name:/lim-dûl’s/")).toEqual(["Lim-Dûl's Hex"]);
    expect(await names("name:/\\bbolt\\b/")).toEqual(LIGHTNING_BOLTS);
    expect(await names("bolt -name:/^fire/")).toEqual(BOLTS.filter((name) => name !== "Firebolt"));
  });

  // As on Scryfall, where no name holds namepest or name=pest (LOC-138).
  it("takes name= as name:, and reads any other comparison as part of a name word", async () => {
    expect(await names("name=limdul")).toEqual(await names("name:limdul"));
    expect(await names('name="lightning bolt"')).toEqual(await names('name:"lightning bolt"'));
    expect(await names("name=/^fire/")).toEqual(await names("name:/^fire/"));
    expect((await find("name=bolt")).warnings).toEqual([]);
    for (const text of ["name!=bolt", "name>bolt", "name<=bolt", 'name>""', "NAME<'.'"]) {
      await expectFinds(`shock ${text}`, []);
    }
  });

  it("ignores a name: pattern that isn't valid, with a warning, and searches the rest", async () => {
    const result = await find("name:/bolt(/ shock");
    expect(cardNames(result)).toEqual(["Shock"]);
    expect(result.warnings).toEqual([
      {
        text: "name:/bolt(/",
        kind: "invalid",
        reason: "invalid pattern: parentheses () not balanced",
        span: { start: 0, end: 12 },
      },
    ]);
  });

  // Scryfall leaves out of an exact name what it leaves out of a name word, spaces too,
  // and keeps what a name word keeps (#617).
  it("matches ! as a name word matches, leaving out spaces and the marks a name word drops", async () => {
    const hex = [
      ...[`!"Lim Dûl's Hex"`, `!"LimDûlsHex"`, `!"Lim_Dûl's Hex"`, `!"Lim.Dûl's Hex"`],
      ...[`!"Lim–Dûl's Hex"`, `!"Lim—Dûl's Hex"`, `!"Lim--Dûl's Hex"`, `!"Lim,Dûl's Hex"`],
      ...[`!"Lim&Dûl's Hex"`, `!"Lim…Dûl's Hex"`, `!"Lim\u00a0Dûl's Hex"`, `!"lim dul's hex"`],
      ...[`!" Lim-Dûl's Hex "`, `!"Lim-Du\u0302l's Hex"`],
    ];
    await expectNames(hex, ["Lim-Dûl's Hex"]);
    const none = [
      ...[`!"Lim#Dûl's Hex"`, `!"Lim+Dûl's Hex"`, `!"Lim~Dûl's Hex"`, `!"Lim·Dûl's Hex"`],
      ...[`!"Lim−Dûl's Hex"`, `!"Lim‐Dûl's Hex"`, `!"Lim-Dul\u0302's Hex"`],
      ...[`!"lightning b\u0301olt"`],
    ];
    await expectNames(none, []);
    const bolts = [`!"Lightning-Bolt"`, `!"LightningBolt"`, `!"Lightning_Bolt"`, `!lightningbolt`];
    await expectNames(bolts, LIGHTNING_BOLTS);
    const fireIce = [`!"fire ice"`, `!"fireice"`, `!"fire//ice"`, `!"Fire-Ice"`, `!"ice"`];
    await expectNames(fireIce, ["Fire // Ice"]);
    expect(await names(`bolt -!"Lightning-Bolt"`)).toEqual(["Boltwing Marauder", "Firebolt"]);
  });

  // As on Scryfall, with extras (#617).
  it("matches ! with a name whatever spaces and dropped marks either holds", async () => {
    const wasteLand = named("Wasteland", 1, "Waste Land", "00000000-0000-4000-8000-0000000000a1");
    await loadPrintings(database, [wasteLand, crisis(), mace()]);
    await expectNames(
      ["wasteland", "!wasteland", `!"waste land"`, `!"Waste-Land"`],
      ["Waste Land", "Wasteland"],
    );
    await expectNames(
      [
        ...[`!"Human-Time Lord Meta-Crisis"`, `!"Human---Time Lord Meta-Crisis"`],
        ...[`!"Human Time Lord MetaCrisis"`],
      ],
      [CRISIS],
    );
    expect(await names(`!"+2 Mace"`)).toEqual(["+2 Mace"]);
    expect(await names(`!"2 Mace"`)).toEqual([]);
  });

  // PR #664's check found each of the full card database's names, face names and flavour
  // names with !"<name>" (LOC-158). This keeps it for the fixtures' printings: faces of
  // many layouts, tokens, accents and apostrophes.
  it("finds each printing with ! and its name, each face's name and its flavour name", async () => {
    const lines = [...searchLines, ...layoutLines, ...cardShapeLines, ...printingNicknameLines];
    await loadPrintings(database, lines.slice(searchLines.length));
    // Search leaves out every printing with a content warning (decision 49).
    const printings = lines
      .map((line) => JSON.parse(line) as NamedPrinting)
      .filter((printing) => !printing.content_warning);
    const missed: string[] = [];
    for (const printing of printings) {
      for (const name of namesOf(printing)) {
        const quoted = name.replace(/[\\"]/g, "\\$&");
        const found = await find(`!"${quoted}" include:extras unique:prints`);
        const ids = found.cards.map((card) => card.printing.scryfallId);
        if (!ids.includes(printing.id)) missed.push(`${name} (${printing.id})`);
      }
    }
    expect(missed).toEqual([]);
    expect(await checkExactNames(database.db)).toMatchObject({
      checked: printings.reduce((count, printing) => count + namesOf(printing).size, 0),
      missed: [],
    });
  }, 30_000);

  it.each([
    ["with both quote characters, when it can be typed without outer quotes", `Bob"Bob's"Bot`],
    ["whose outer quotes can delimit the exact term", "“Bob’s Non\u2011Breaking Bot”"],
    ["with a trailing reader separator", `"Bob's"/`],
    ["with a trailing reader separator", `Bob"Bob's"Bot `],
  ])("checks a name %s (%s)", async (_, name) => {
    await loadPrintings(database, [editedLine(searchLine("Shock"), 30, { name })]);
    expect(await names(`!${name}`)).toContain(name);
    expect(await checkExactNames(database.db)).toMatchObject({ missed: [] });
  });

  it("checks a name whose non-breaking hyphen the reader turns into a hyphen", async () => {
    const name = "Foo\u2011Bar";
    await loadPrintings(database, [editedLine(searchLine("Shock"), 30, { name })]);
    expect(await names(`!"${name}"`)).toContain(name);
    expect(await checkExactNames(database.db)).toMatchObject({ missed: [] });
  });

  it("checks a name whose opening double quote runs to the end of the exact term", async () => {
    const name = `"Foo's Bar`;
    await loadPrintings(database, [editedLine(searchLine("Shock"), 30, { name })]);
    const result = await search(database.db, { text: `include:unstocked !${name}` });
    expect(result).toMatchObject({ ok: true, cards: [{ name }] });
    expect(await checkExactNames(database.db)).toMatchObject({ missed: [] });
  });

  it("reports the expected printing when its exact name only finds another card", async () => {
    const name = "Lightning\u00a0Bolt";
    await loadPrintings(database, [
      named("Shock", 30, name, "ad184ae3-d678-4b84-b917-d99e43e21101"),
    ]);
    expect(await names(`!"${name}"`)).toContain("Lightning Bolt");
    expect(await checkExactNames(database.db)).toMatchObject({
      missed: [{ id: syntheticId(30), name }],
    });
  });

  it("finds an art-series printing by a face name that contains a face separator", async () => {
    const face = "Mirror Room // Fractured Realm";
    const printing = editedLine(searchLine("Shock"), 30, {
      layout: "art_series",
      name: `${face} // ${face}`,
      flavor_text: null,
      card_faces: [
        { name: face, oracle_text: "" },
        { name: face, oracle_text: "" },
      ],
    });
    await loadPrintings(database, [printing]);
    const found = await find(`!"${face}" include:extras unique:prints`);
    expect(found.cards.map((card) => card.printing.scryfallId)).toContain(syntheticId(30));
    expect(await checkExactNames(database.db)).toMatchObject({ missed: [] });
  });

  // Scryfall matches a quoted phrase inside the name with its marks and accents as
  // written, capitals aside. A run of spaces is one space, U+200B and U+0085 among them,
  // and `\` makes the next character plain (#617).
  it("matches a quoted phrase inside the name as written, capitals aside", async () => {
    await expectNames([`"lim-dûl"`, `"LIM-DÛL"`, `name:"lim-dûl"`, `"lim-du\u0302l"`], LIM_DUL);
    const none = [
      ...[`"lim-dul"`, `"lim dûl"`, `"limdûl"`, `"lim_dûl"`, `"lim–dûl"`, `"lim-dul\u0302"`],
      ...[`name:"lim-dul"`, `"lim-dûls"`],
    ];
    await expectNames(none, []);
    expect(await names(`"'"`)).toEqual(["Lim-Dûl's Hex"]);
    expect(await names(`limdul -"lim-dûl's"`)).toEqual(["Lim-Dûl the Necromancer"]);
    expect(await names(`limdul -"lim dûl"`)).toEqual(LIM_DUL);
    const spaced = [
      ...[`"lightning  bolt"`, `"lightning\u00a0bolt"`, `"lightning\u200bbolt"`],
      ...[`"lightning\u0085bolt"`, `"lightn\\ing bolt"`, `"lightning\\ bolt"`],
    ];
    await expectNames(spaced, LIGHTNING_BOLTS);
    expect(await names(`" lightning bolt"`)).toEqual(["Emeritus of Conflict // Lightning Bolt"]);
    const unmatched = [
      ...[`"lightning bolt "`, `"lightning bolt\\"`, `"lightning bolt\\\\"`, `"lightningbolt"`],
      ...[`"lightning-bolt"`],
    ];
    await expectNames(unmatched, []);
    expect(await names(`"e // i"`)).toEqual(["Fire // Ice"]);
    expect(await names(`"fire ice"`)).toEqual([]);
    await expectNames([`"æther vial"`, `"ÆTHER VIAL"`], ["Aether Vial"]);
  });

  it("matches every name with a quoted phrase of only spaces (LOC-151)", async () => {
    for (const text of ['bolt "\u200b"', 'bolt "  "']) await expectFinds(text, BOLTS);
  });

  it("combines words with and, or, brackets and minus signs, and binds and tighter than or", async () => {
    expect(await names("bolt or shock")).toEqual([...BOLTS, "Shock"]);
    expect(await names("(bolt or shock) -fire")).toEqual([
      ...["Boltwing Marauder", "Emeritus of Conflict // Lightning Bolt", "Lightning Bolt"],
      ...["Shock"],
    ]);
    expect(await names("bolt -lightning")).toEqual(["Boltwing Marauder", "Firebolt"]);
    expect(await names("fire or lightning bolt")).toEqual([
      ...["Emeritus of Conflict // Lightning Bolt", "Firebolt", "Fire // Ice", "Lightning Bolt"],
    ]);
    expect(await names("(fire or lightning) bolt")).toEqual([
      ...["Emeritus of Conflict // Lightning Bolt", "Firebolt", "Lightning Bolt"],
    ]);
  });
});

// A name word also matches a printing's flavour name (#614). Made-up printings stand in
// for those measured on Scryfall: Shock for Barrowgoyf's "Feral Felix", Wasteland for
// Ensnaring Bridge's "Bridge of Khazad-dûm", and Invasion of Zendikar for Birds of
// Paradise's sld 1675, whose faces are "African Swallow" and "European Swallow".
describe("searching flavour names", () => {
  const felix = editedLine(searchLine("Shock"), 20, { flavor_name: "Feral Felix" });
  const felixId = (JSON.parse(felix) as { id: string }).id;
  const bridge = editedLine(searchLine("Wasteland"), 21, { flavor_name: "Bridge of Khazad-dûm" });
  const INVASION = "Invasion of Zendikar // Awakened Skyclave";
  const prints = async (text: string) =>
    (await find(`${text} unique:prints`)).cards.map((card) => card.printing.scryfallId);

  function withFaceFlavorNames(
    line: string,
    n: number,
    flavorNames: (string | undefined)[],
  ): string {
    const { card_faces: faces } = JSON.parse(line) as { card_faces: object[] };
    return editedLine(line, n, {
      card_faces: faces.map((face, index) => ({ ...face, flavor_name: flavorNames[index] })),
    });
  }

  it("reports a whole flavour name hidden by an empty top-level flavour name", async () => {
    const withNamedFaces = withFaceFlavorNames(searchLine("Fire // Ice"), 24, [
      "First Flavour",
      "Second Flavour",
    ]);
    await loadPrintings(database, [editedLine(withNamedFaces, 24, { flavor_name: "" })]);
    const name = "First Flavour // Second Flavour";
    expect(await names(`!"${name}"`)).toEqual([]);
    expect(await checkExactNames(database.db)).toMatchObject({
      missed: [{ id: syntheticId(24), name }],
    });
  });

  it("matches a plain word, a quoted phrase and name: inside it, ignoring accents and capitals", async () => {
    await loadPrintings(database, [felix, bridge]);
    await expectNames(
      [...["felix", "FELIX", "feral felix", '"feral felix"', "feralfelix", "name:felix"]],
      ["Shock"],
    );
    expect(await names('name:"feral felix"')).toEqual(["Shock"]);
    expect(await names("khazaddum")).toEqual(["Wasteland"]);
  });

  // As on Scryfall (#617).
  it("matches ! with the whole flavour name, ignoring capitals and accents", async () => {
    await loadPrintings(database, [felix, bridge]);
    await expectNames(['!"Feral Felix"', '!"feral felix"'], ["Shock"]);
    await expectNames(
      [
        ...['!"bridge of khazad-dum"', '!"bridge of khazad dum"', '!"Bridge of Khazad_dûm"'],
        ...["!bridgeofkhazaddum"],
      ],
      ["Wasteland"],
    );
  });

  // The folded flavour name index answers an exact name under three letters too (LOC-156).
  it("matches ! with a whole flavour name of one or two letters", async () => {
    const ox = editedLine(searchLine("Wasteland"), 22, { flavor_name: "Øx" });
    await loadPrintings(database, [felix, ox]);
    await expectNames(["!ox", "!OX", '!"Ø.x"', '!"øx"'], ["Wasteland"]);
    await expectNames(["!o", "!x", "!oxe"], []);
  });

  // As on Scryfall (#617).
  it("matches a quoted phrase inside the front face's flavour name as written, capitals aside", async () => {
    await loadPrintings(database, [felix, bridge]);
    await expectNames(['"khazad-dûm"', '"KHAZAD-DÛM"'], ["Wasteland"]);
    await expectNames(['"khazad-dum"', '"khazad dûm"', '"khazaddûm"', '"feralfelix"'], []);
  });

  // As on Scryfall for Pack Leader by sld 7056 (#617).
  it("drops 、 from a name word and an exact name, and keeps it in a quoted phrase", async () => {
    const garuk = editedLine(searchLine("Shock"), 24, { flavor_name: "仲間を導くもの、ガルク" });
    await loadPrintings(database, [garuk]);
    await expectNames(
      [
        ...["仲間を導くものガルク", "もの、ガルク", '!"仲間を導くものガルク"'],
        ...['!"仲間を導くもの ガルク"', '!"仲間を導くもの、ガルク"', '"仲間を導くもの、ガルク"'],
      ],
      ["Shock"],
    );
    await expectNames(['"仲間を導くものガルク"', '!"仲間を導くもの・ガルク"'], []);
  });

  it("matches each printing by its own flavour name", async () => {
    await loadPrintings(database, [felix]);
    expect((await find("felix")).cards.map((card) => card.printing.scryfallId)).toEqual([felixId]);
    expect(await prints("felix")).toEqual([felixId]);
    expect(await prints("shock")).toHaveLength(2);
    expect(await prints("shock -felix")).toEqual([printingId("Shock")]);
    expect(await names("shock -felix")).toEqual(["Shock"]);
  });

  it("matches a word of one or two letters inside it", async () => {
    await loadPrintings(database, [felix]);
    expect(await names("x")).toEqual(["Lim-Dûl's Hex", "Shock", "Sprouting Thrinax"]);
    await expectNames(["ix", '"ix"'], ["Shock"]);
    expect(await prints("shock -ix")).toEqual([printingId("Shock")]);
  });

  it("lets each word match the name or the flavour name, but not the two run together", async () => {
    await loadPrintings(database, [felix]);
    expect(await names("shock feral")).toEqual(["Shock"]);
    expect(await names("shockferal")).toEqual([]);
    expect(await names("felix or fire")).toEqual(["Firebolt", "Fire // Ice", "Shock"]);
  });

  it("reads every face's for a plain word, the front face's for a quoted phrase, and the whole for !", async () => {
    const swallows = withFaceFlavorNames(searchLine(INVASION), 22, [
      "African Swallow",
      "European Swallow",
    ]);
    await loadPrintings(database, [swallows]);
    await expectNames(
      [
        ...["europeanswallow", "european swallow", "swalloweuropean", '"african swallow"'],
        ...['!"african swallow // european swallow"'],
      ],
      [INVASION],
    );
    await expectNames(
      [
        ...['"european swallow"', '"african swallow // european swallow"'],
        ...['!"african swallow"', '!"european swallow"'],
      ],
      [],
    );
  });

  it("keeps a printing whose back face alone has a flavour name holding a negated quoted phrase", async () => {
    const backside = withFaceFlavorNames(searchLine(INVASION), 23, [undefined, "Secret Backside"]);
    await loadPrintings(database, [backside]);
    const backsideId = (JSON.parse(backside) as { id: string }).id;
    expect(await prints("secretbackside")).toEqual([backsideId]);
    expect(await prints('"secret backside"')).toEqual([]);
    expect(await prints('invasion -"secret backside"')).toContain(backsideId);
  });

  it("is never read by a name: pattern", async () => {
    await loadPrintings(database, [felix]);
    await expectNames(["name:/felix/", "name:/^feral felix$/"], []);
  });
});

// "Did you mean" (#49): a name search that finds no card at all suggests
// the closest card name, or one face's name.
describe("did you mean", () => {
  const allInGoodTime = extrasLines.find(
    (line) => (JSON.parse(line) as { name: string }).name === "All in Good Time",
  )!;
  const suggestion = async (text: string) => {
    const result = await search(database.db, { text });
    return result.ok ? result.didYouMean?.name : `refused (${result.refusal})`;
  };

  it("suggests the closest card name when a name search finds nothing, and searches as before", async () => {
    const result = await search(database.db, { text: "lightening bolt" });
    expect(result).toMatchObject({ ok: true, total: 0, leftOut: 0, cards: [] });
    expect(result.ok && result.didYouMean?.name).toBe("Lightning Bolt");
    expect(await suggestion("bolt lightening")).toBe("Lightning Bolt");
  });

  it("leaves the caller's timeout and similarity threshold in place after a suggestion", async () => {
    await database.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '9s'`);
      await tx.execute(sql`SET LOCAL pg_trgm.word_similarity_threshold = '0.8'`);
      const result = await search(tx, { text: "lightening bolt" });
      expect(result).toMatchObject({ ok: true, didYouMean: { name: "Lightning Bolt" } });

      const [settings] = await rows<{ timeout: string; threshold: string }>(
        tx,
        sql`SELECT current_setting('statement_timeout') AS timeout,
          current_setting('pg_trgm.word_similarity_threshold') AS threshold`,
      );
      expect(settings).toEqual({ timeout: "9s", threshold: "0.8" });
    });
  });

  it.runIf(hasRealPostgres)(
    "keeps empty results and warnings when the suggestion exhausts the remaining search time",
    async () => {
      await database.db.transaction(async (tx) => {
        await tx.execute(sql`CREATE SCHEMA suggestion_expiry`);
        await tx.execute(sql`SET LOCAL search_path TO suggestion_expiry, public`);
        await tx.execute(sql`CREATE VIEW card_keyword AS
          SELECT 'haste' AS folded FROM pg_sleep(0.95)`);

        // Delay the first score only. The sequence records that scoring began even
        // when PostgreSQL cancels the statement and rolls back its savepoint.
        await tx.execute(sql`CREATE SEQUENCE suggestion_scores`);
        await tx.execute(sql`CREATE FUNCTION similarity(text, text) RETURNS real
          LANGUAGE sql VOLATILE AS $$
            SELECT public.similarity($1, $2) FROM pg_sleep(
              CASE WHEN nextval('suggestion_scores') = 1 THEN 0.75 ELSE 0 END)
          $$`);

        // The keyword check leaves about 0.5 s, less than the first score's 0.75 s,
        // which alone fits the suggestion's own second.
        const limitMs = 1_500;
        const text = "lightening bolt shop:nowhere";
        const result = await searchWithTimeLimit(tx, { text: `kw:haste ${text}` }, limitMs);
        expect(result).toMatchObject({
          ok: true,
          total: 0,
          leftOut: 0,
          cards: [],
          warnings: [{ text: "shop:nowhere", kind: "no-such-shop" }],
        });
        expect(result).not.toHaveProperty("didYouMean");
        const [scores] = await rows<{ is_called: boolean }>(
          tx,
          sql`SELECT is_called FROM suggestion_scores`,
        );
        expect(scores?.is_called).toBe(true);

        await tx.execute(sql`ALTER SEQUENCE suggestion_scores RESTART WITH 1`);
        const next = await searchWithTimeLimit(tx, { text }, limitMs);
        expect(next).toMatchObject({ ok: true, didYouMean: { name: "Lightning Bolt" } });
        await tx.execute(sql`DROP SCHEMA suggestion_expiry CASCADE`);
      });
    },
  );

  it("suggests nothing when the search finds cards, or nothing is close", async () => {
    expect(await suggestion("lightning bolt include:unstocked")).toBeUndefined();
    expect(await suggestion("xqzvw")).toBeUndefined();
  });

  // As on Scryfall.
  it("suggests a name beside other words but not in brackets, unless the name words alone find a card", async () => {
    expect(await suggestion("lightening bolt t:instant")).toBe("Lightning Bolt");
    expect(await suggestion("(lightening bolt) -t:creature")).toBeUndefined();
    expect(await suggestion("shock t:creature include:unstocked")).toBeUndefined();
  });

  it("suggests nothing for a card no counted shop has, as it isn't a typo", async () => {
    // These tests load no stock: Shock is left out, not missing.
    const shock = await search(database.db, { text: "shock" });
    expect(shock).toMatchObject({ ok: true, total: 0, leftOut: 1 });
    expect(shock.ok && shock.didYouMean).toBeUndefined();
    expect(await suggestion("shockk")).toBe("Shock");
  });

  it("can suggest one face's name", async () => {
    expect(await suggestion("emeritus of conflct")).toBe("Emeritus of Conflict");
    expect(await suggestion("ormendahl profane prnce")).toBe("Ormendahl, Profane Prince");
  });

  // As on Scryfall.
  it("reads only the plain words and phrases the whole search needs", async () => {
    for (const text of [
      ...["-lightening", "lightening or zzzzqx", "name:lightening", '!"lightening bolt"'],
      ...["name:/lightening bolt/", "-(lightening bolt)"],
    ]) {
      expect(await suggestion(text), text).toBeUndefined();
    }
    expect(await suggestion('"lightening bolt"')).toBe("Lightning Bolt");
  });

  // Search reads o>rmendahl as the name word of its whole text (asNameWord; LOC-169).
  it("reads a term search reads as a name word as one", async () => {
    const result = await search(database.db, { text: "o>rmendahl profane prnce t:creature" });
    expect(result).toMatchObject({
      ok: true,
      didYouMean: {
        name: "Ormendahl, Profane Prince",
        search: "ormendahl, profane prince t:creature",
      },
    });
    expect(await suggestion("-o>rmendahl profane prnce")).toBeUndefined();
    expect(await suggestion("o>rmendahl profane prince")).toBeUndefined();
  });

  it("suggests beside an ignored word, but not for a refused search", async () => {
    expect(await suggestion("lightening bolt cube:vintage")).toBe("Lightning Bolt");
    expect(await suggestion("cube:vintage")).toBe("refused (all-ignored)");
  });

  it("never suggests a printing search leaves out", async () => {
    // Invoke Prejudice's one printing has a content warning (decision 49).
    expect(await suggestion("invoke prejudce")).toBeUndefined();
    await markMissing(database, [printingId("Shock")]);
    expect(await suggestion("shockk")).toBeUndefined();
    // An extra, unless the search shows extras.
    await loadPrintings(database, [allInGoodTime]);
    expect(await suggestion("all in god time")).toBeUndefined();
    expect(await suggestion("all in god time include:extras")).toBe("All in Good Time");
  });

  // The corrected search M5's link runs, as Scryfall's link writes it (#180; research
  // note §"Did you mean"): the typed name words replaced by the name in small letters,
  // the rest of the search kept as typed.
  describe("the corrected search", () => {
    const corrected = async (text: string, options: Omit<SearchRequest, "text"> = {}) => {
      const result = await search(database.db, { text, ...options });
      if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
      return result.didYouMean;
    };
    const correctedSearch = async (text: string) => (await corrected(text))?.search;

    it("replaces the name words and keeps the rest", async () => {
      expect(await corrected("lightening bolt t:instant")).toEqual({
        name: "Lightning Bolt",
        search: "lightning bolt t:instant",
      });
    });

    it.each([
      ["lightening t:instant bolt", "lightning bolt t:instant"],
      ["t:instant lightening bolt", "lightning bolt t:instant"],
      ["t:instant -t:creature lightening c:r bolt", "lightning bolt t:instant -t:creature c:r"],
      // Greptile on #173 (Apex): `lightening and bolt` gave `lightning bolt and`.
      ["lightening and bolt", "lightning bolt"],
      ["t:instant and lightening and bolt", "lightning bolt t:instant"],
      // A term search ignores, as Scryfall's link leaves it out.
      ["lightening bolt kw:fly", "lightning bolt"],
      ["lightening bolt display:grid order:nonsense", "lightning bolt"],
      // An ignored term in brackets with a term the search uses stays.
      [
        "lightening bolt (kw:fly or t:instant) include:unstocked order:usd",
        "lightning bolt (kw:fly or t:instant) include:unstocked order:usd",
      ],
      ["lightening bolt (kw:fly or kw:swim)", "lightning bolt"],
      ['"lightening bolt"', "lightning bolt"],
    ])(
      "gathers the name words at the front, the rest in order: %s gives %s",
      async (text, link) => {
        expect(await correctedSearch(text)).toBe(link);
      },
    );

    // #549.
    it("keeps the display options as typed, in their place, those a later one replaces too", async () => {
      const shownAs = (text: string) => {
        const { order, direction, prefer, unique, unstockedShown, extrasShown } = displayOptionsOf(
          readAnyLength(text),
        );
        return { order, direction, prefer, unique, unstockedShown, extrasShown };
      };
      const offered = {
        "lightening bolt include:unstocked order:usd": "lightning bolt include:unstocked order:usd",
        "lightening include:unstocked bolt order:usd": "lightning bolt include:unstocked order:usd",
        "lightening bolt direction:desc unique:prints prefer:oldest":
          "lightning bolt direction:desc unique:prints prefer:oldest",
        "-include:unstocked lightening bolt ++ include:extras":
          "lightning bolt -include:unstocked ++ include:extras",
        "lightening bolt unique:art unique:prints": "lightning bolt unique:art unique:prints",
        "lightening bolt order:usd order:cmc": "lightning bolt order:usd order:cmc",
      };
      for (const [text, link] of Object.entries(offered)) {
        const correction = await corrected(text);
        expect(correction?.search, text).toBe(link);
        expect(shownAs(correction!.search), text).toEqual(shownAs(text));
      }
    });

    it("offers a search that finds a card no shop has", async () => {
      const correction = await corrected("lightening bolt include:unstocked order:usd");
      const result = await search(database.db, { text: correction!.search });
      expect(result.ok && cardNames(result)).toContain("Lightning Bolt");
    });

    // A replaced unique:art still shows extras (display-options.ts), so the link keeps it.
    it("offers a search that shows the extras the typed one shows", async () => {
      await loadPrintings(database, [allInGoodTime]);
      const correction = await corrected(
        "all in god time include:unstocked unique:art unique:prints",
      );
      const result = await search(database.db, { text: correction!.search });
      expect(result.ok && cardNames(result)).toEqual(["All in Good Time"]);
    });

    // The correction can be longer than the typo, and the reader refuses a search over
    // 1,000 characters (decision 71).
    it("offers no search over the length limit, and one at it", async () => {
      const typed = (zs: number) => `lightnig bolt -o:"${"z".repeat(zs)}"`;
      expect(typed(981)).toHaveLength(1000);
      expect(await corrected(typed(981))).toBeUndefined();

      const atLimit = await corrected(typed(980));
      expect(atLimit?.search).toBe(`lightning bolt -o:"${"z".repeat(980)}"`);
      expect(atLimit?.search).toHaveLength(1000);
      expect(await correctedSearch("lightnig bolt")).toBe("lightning bolt");
      // No shop has a copy here, so each finds its two cards as left out.
      for (const link of [atLimit!.search, "lightning bolt"]) {
        const result = await search(database.db, { text: link });
        expect(result, link).toMatchObject({ ok: true, total: 0, leftOut: 2 });
      }
    });

    it("offers none for name words in brackets, as Scryfall offers none", async () => {
      expect(await corrected("(lightening bolt) -t:creature")).toBeUndefined();
      expect(await corrected("t:instant (lightening bolt)")).toBeUndefined();
    });

    it("writes the name in small letters, whatever the capitals typed", async () => {
      expect(await corrected("Lightening Bolt t:instant")).toEqual({
        name: "Lightning Bolt",
        search: "lightning bolt t:instant",
      });
    });

    it("writes one face's name for a two-faced card", async () => {
      const delver = criteriaLines.find((line) =>
        (JSON.parse(line) as { name: string }).name.startsWith("Delver of Secrets"),
      );
      await loadPrintings(database, [delver!]);
      expect(await corrected("insectile aberation")).toEqual({
        name: "Insectile Aberration",
        search: "insectile aberration",
      });
    });

    it.each([
      // Scryfall's link drops the colon, which would make `protection:` a search word.
      // Typed without quotes, our search ignores `protecton:` and finds the card.
      [
        "leaves out a colon in a name",
        ["Circle of Protection: Red", "5c7f4b2e-0d3a-4d8e-9a51-1f2b3c4d5e6f"],
        ['"circle of protecton: red"', "circle of protection red"],
      ],
      // As Scryfall's link.
      [
        "leaves out the quotes inside a name",
        ['Henzie "Toolbox" Torre', "7a1e2c3d-4b5f-4e6a-8c7d-9e0f1a2b3c4d"],
        ["henzie toolbx torre", "henzie toolbox torre"],
      ],
      // Keep the split-card spelling in the link. Bare slashes separate the name words.
      [
        "writes a name holding a word of punctuation alone as plain words",
        ["Fire // Ice", "8b2f3d4e-5c6a-4f7b-9d8e-0a1b2c3d4e5f"],
        ['"fire // icee"', "fire // ice"],
      ],
    ])("%s", async (_, [name, oracleId], [text, link]) => {
      await loadPrintings(database, [named("Shock", 7, name!, oracleId)]);
      expect(await correctedSearch(text!)).toBe(link);
    });

    // A word that starts with a quote mark opens a quote when a later mark of its kind
    // closes it (#558), so `light 'em up -o:don't` reads `'em up -o:don'` as one phrase.
    it("writes a name so the rest of the search can't close a quote it opens", async () => {
      const cards = [
        ["Light 'Em Up", "lihgt em up"],
        ["Urza's Saga", "urzas sagaa"],
        ['Henzie "Toolbox" Torre', "henzie toolbx torre"],
      ];
      await loadPrintings(
        database,
        cards.map(([name], i) =>
          named("Shock", 7 + i, name!, `9d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6${i}`),
        ),
      );
      for (const [name, typed] of cards) {
        for (const other of ["-o:don't", "-o:don’t", "-o:‘em", "-o:'em", '-o:"em"']) {
          for (const text of [`${typed} ${other}`, `${other} ${typed}`]) {
            const link = (await corrected(text))?.search;
            expect(await names(link!), `${text} gives ${link}`).toEqual([name]);
          }
        }
      }
    });

    it("never carries the search area (decision 73)", async () => {
      expect((await corrected("lightening bolt", { area: tulsaArea }))?.search).toBe(
        "lightning bolt",
      );
    });
  });
});

describe("search results", () => {
  it("give one result per card, in name order ignoring spaces, punctuation, accents and capitals", async () => {
    expect(await names('agent or "good day"')).toEqual([
      ...["Agents of HYDRA", "Agent Venom", "A Good Day to Die"],
    ]);
    // Lightning Bolt has two printings here.
    expect(await names("lightning")).toEqual(LIGHTNING_BOLTS);
  });

  const boltPrinting = async () =>
    (await find('!"lightning bolt"')).cards.find((card) => card.name === "Lightning Bolt");
  const m11 = { setCode: "m11", collectorNumber: "149", releasedAt: "2010-07-16" };
  const boltOracleId = JSON.parse(searchLine("Lightning Bolt", "lea")).oracle_id;

  it("show each card by its newest released printing", async () => {
    const preview = editedLine(searchLine("Lightning Bolt", "m11"), 2, {
      released_at: "2099-01-01",
    });
    await loadPrintings(database, [preview]);
    const bolt = await boltPrinting();
    expect(bolt?.printing).toMatchObject(m11);
    expect(bolt?.oracleId).toBe(boltOracleId);
  });

  it("never show a printing with a content warning, and is:contentwarning matches nothing", async () => {
    expect(await names("invoke prejudice")).toEqual([]);

    // A newer printing with a content warning still loses to an older one without.
    const withoutWarning = editedLine(searchLine("Invoke Prejudice"), 3, {
      released_at: "1994-01-01",
      content_warning: undefined,
    });
    await loadPrintings(database, [withoutWarning]);
    const { cards } = await find("invoke prejudice");
    expect(cards.map((card) => [card.name, card.printing.collectorNumber])).toEqual([
      ["Invoke Prejudice", "s3"],
    ]);

    expect(await names("is:contentwarning")).toEqual([]);
    await expectNames(["is:contentwarning or shock", "shock not:contentwarning"], ["Shock"]);
  });

  // Scryfall: not:x is -is:x, and -not:x is is:x (research note §4 and §2).
  it("read has: as is:, and not: as -is:", async () => {
    expect(await names("has:contentwarning")).toEqual(await names("is:contentwarning"));
    expect(await names("has:contentwarning or shock")).toEqual(["Shock"]);
    const withoutContentWarning = await names("-is:contentwarning");
    expect(withoutContentWarning).toContain("Shock");
    expect(withoutContentWarning).not.toContain("Invoke Prejudice");
    await expectNames(["not:contentwarning", "NOT:ContentWarning"], withoutContentWarning);
    expect(await names("-not:contentwarning")).toEqual(await names("is:contentwarning"));
  });

  it("never show a missing printing, even to a search naming it exactly (decision 33)", async () => {
    await markMissing(database, [printingId("Shock")]);
    expect(await names('!"shock"')).toEqual([]);
    await expectNames(["shock or firebolt", "-shock firebolt"], ["Firebolt"]);
  });

  it("show a card with a missing printing by one Scryfall still lists", async () => {
    // m11's is the newer of Lightning Bolt's two printings.
    await markMissing(database, [printingId("Lightning Bolt", "m11")]);
    expect((await boltPrinting())?.printing.setCode).toBe("lea");
  });

  // As on Scryfall, "Unknown regular expression keyword “is”".
  it.each(["is:/contentwarning/", "not:/contentwarning/", "has:/watermark/"])(
    "ignore %s, a pattern after is:, not: or has:, with a warning",
    (text) => expectIgnored(text, "is: takes no pattern"),
  );

  it("come a page at a time, with the total", async () => {
    const page = async (n: number) => {
      const result = await find("bolt or shock", { page: n, pageSize: 2 });
      return { names: cardNames(result), total: result.total };
    };
    expect(await page(1)).toEqual({ names: BOLTS.slice(0, 2), total: 5 });
    expect(await page(2)).toEqual({ names: BOLTS.slice(2, 4), total: 5 });
    expect(await page(3)).toEqual({ names: ["Shock"], total: 5 });
    expect(await page(4)).toEqual({ names: [], total: 5 });
  });

  it("show each result on a later page with its printing, as on one page", async () => {
    const pages = await Promise.all(
      [1, 2, 3].map((page) => find("bolt or shock", { page, pageSize: 2 })),
    );
    expect(pages.flatMap((result) => result.cards)).toEqual((await find("bolt or shock")).cards);
    const bolt = pages[1]?.cards.find((card) => card.name === "Lightning Bolt");
    expect(bolt?.printing).toMatchObject(m11);
    expect(bolt?.oracleId).toBe(boltOracleId);
  });
});

describe("words search ignores", () => {
  it("come back as warnings naming each word and its reason, and the rest of the search runs", async () => {
    // Empty brackets, which Scryfall ignores too; a ) that closes nothing refuses the
    // search (search-brackets.test.ts).
    const result = await find("bolt cube:vintage foo:bar is:fwb ()");
    expect(cardNames(result)).toEqual(BOLTS);
    expect(result.warnings).toEqual([
      {
        text: "cube:vintage",
        kind: "no-data",
        reason: expect.stringMatching(/cube/),
        span: { start: 5, end: 17 },
      },
      {
        text: "foo:bar",
        kind: "unknown",
        reason: expect.stringMatching(/foo/),
        span: { start: 18, end: 25 },
      },
      {
        text: "is:fwb",
        kind: "no-data",
        reason: expect.stringMatching(/every language/),
        span: { start: 26, end: 32 },
      },
      { text: "()", kind: "skipped", reason: expect.any(String), span: { start: 33, end: 35 } },
    ]);
  });

  // A word the reader marks as searched needs a condition in the engine too.
  it("never make a search fail: every word in the research note runs or is ignored", async () => {
    const texts = [
      ...researchNoteWords.map(([typed, , value]) => `${typed}:${value}`),
      ...researchNoteIsWords.flatMap((value) => [`is:${value}`, `not:${value}`]),
    ];
    for (const text of texts) {
      const result = await search(database.db, { text });
      // An include:, prefer:, unique:, order: or direction: word alone, such as
      // include:extras, is an empty search.
      expect(result.ok || result.refusal, text).toSatisfy(
        (outcome) =>
          outcome === true ||
          outcome === "all-ignored" ||
          (outcome === "empty" && /^(include|prefer|unique|order|sort|direction):/.test(text)),
      );
    }
    // One search per word, twice for an is: word: past 5 s on PGlite.
  }, 30_000);

  it("refuse the search when every word is ignored", async () => {
    const result = await search(database.db, { text: "cube:vintage -is:fwb" });
    expect(result).toMatchObject({ ok: false, refusal: "all-ignored" });
    expect(result.warnings.map((warning) => warning.text)).toEqual(["cube:vintage", "-is:fwb"]);
  });
});

describe("refusals", () => {
  it("refuse an empty search", async () => {
    expect(await search(database.db, { text: "   " })).toMatchObject({
      ok: false,
      refusal: "empty",
    });
  });

  it("refuse text over 1,000 characters (decision 71)", async () => {
    expect(await search(database.db, { text: "bolt ".repeat(201) })).toMatchObject({
      ok: false,
      refusal: "too-long",
      message: expect.stringMatching(/1,000/),
    });
  });

  it.each(["goblin\0", "t:gob\0lin", "o:/a\0/", "lightening\0 bolt", "s:\0", "lang:ja\0"])(
    "refuse %j, which holds a NUL character, as Scryfall does (#551)",
    async (text) => {
      expect(await search(database.db, { text })).toMatchObject({
        ok: false,
        refusal: "nul-character",
        warnings: [],
      });
    },
  );

  it.runIf(hasRealPostgres)(
    "stop during a term check when the checks together take the search's time",
    async () => {
      await database.db.transaction(async (tx) => {
        // Each check alone fits the limit; two don't. Sequences count past a cancel.
        await tx.execute(sql`CREATE TEMP SEQUENCE check_starts`);
        await tx.execute(sql`CREATE TEMP SEQUENCE check_finishes`);
        await tx.execute(sql`CREATE FUNCTION pg_temp.slow_keywords() RETURNS SETOF text
          LANGUAGE plpgsql VOLATILE AS $$
          BEGIN
            PERFORM nextval('check_starts');
            PERFORM pg_sleep(1.5);
            PERFORM nextval('check_finishes');
            RETURN QUERY SELECT unnest(ARRAY['flying', 'haste']);
          END $$`);
        await tx.execute(sql`CREATE TEMP VIEW card_keyword AS
          SELECT folded FROM pg_temp.slow_keywords() AS folded`);

        const limitMs = 2_500;
        const start = performance.now();
        const result = await searchWithTimeLimit(tx, { text: "kw:flying kw:haste" }, limitMs);
        const elapsed = performance.now() - start;
        expect(result).toMatchObject({
          ok: false,
          refusal: "timed-out",
          message: expect.stringMatching(/narrow your search/i),
        });
        const [checks] = await rows<{ starts: string; finishes: string }>(
          tx,
          sql`SELECT (SELECT last_value FROM check_starts) AS starts,
            (SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM check_finishes)
              AS finishes`,
        );
        expect(checks).toEqual({ starts: "2", finishes: "1" });
        expect(elapsed).toBeGreaterThanOrEqual(2_000);

        await tx.execute(sql`DROP VIEW pg_temp.card_keyword`);
        const next = await search(tx, { text: "!shock include:unstocked" });
        expect(next).toMatchObject({ ok: true, total: 1 });
      });
    },
  );

  it.runIf(hasRealPostgres)(
    "respect a caller's shorter statement timeout on a term check",
    async () => {
      await database.db.transaction(async (tx) => {
        await tx.execute(sql`CREATE TEMP VIEW card_keyword AS
          SELECT 'haste' AS folded FROM pg_sleep(0.6)`);
        await tx.execute(sql`SET LOCAL statement_timeout = '200ms'`);
        const result = await search(tx, { text: "kw:haste" });
        expect(result).toMatchObject({ ok: false, refusal: "timed-out" });
        await tx.execute(sql`DROP VIEW pg_temp.card_keyword`);
      });
    },
  );

  it.runIf(hasRealPostgres)("refuse while the pool's only connection is in use", async () => {
    await database.db.transaction(async () => {
      const start = performance.now();
      const waiting = searchWithTimeLimit(database.db, { text: "kw:haste" }, 500);
      const result = await Promise.race([waiting, delay(3_000, "still waiting", { ref: false })]);
      expect(result).toMatchObject({ ok: false, refusal: "timed-out" });
      expect(performance.now() - start).toBeGreaterThanOrEqual(400);
    });
    expect((await find("!shock")).total).toBe(1);
  });
});

describe("search", () => {
  it("never calls Scryfall (decision 58)", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("search went online"));
    try {
      await names("bolt or shock");
      await names('!"Lightning Bolt"');
      await search(database.db, { text: "cube:vintage t:instant" });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
});
