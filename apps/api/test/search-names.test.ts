import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { nameLettersAsRead } from "@/db/fold";
import { rows } from "@/db/query";
import { foldName, similarity, trigramSet, unaccentedLower } from "@/db/search/daemon-ops";
import { bestFace } from "@/db/search/daemon-search";
import { search, type SearchRequest } from "@/db/search/engine";
import { checkExactNames } from "@/db/search/exact-name-check";
import { SUGGESTION_SIMILARITY } from "@/db/search/names";
import { displayOptionsOf } from "@/lib/search/display-options";
import { readAnyLength } from "@/lib/search/reader";
import {
  cardNames,
  database,
  expectFinds,
  expectIgnored,
  expectNames,
  find,
  names,
  searchData,
} from "./search-data";
import {
  criteriaLines,
  editedLine,
  extrasLines,
  loadPrintings,
  markMissing,
  printingId,
  searchLine,
  searchLines,
  suggestCardLines,
  testArea,
} from "./search-fixtures";
import { syntheticId } from "./scryfall-fixtures";

const fixtures = searchData({ printings: searchLines, control: "Shock", controlSearch: "shock" });

const BOLTS = [
  ...["Boltwing Marauder", "Emeritus of Conflict // Lightning Bolt", "Firebolt"],
  ...["Lightning Bolt"],
];
const LIGHTNING_BOLTS = ["Emeritus of Conflict // Lightning Bolt", "Lightning Bolt"];
const LIM_DUL = ["Lim-Dûl's Hex", "Lim-Dûl the Necromancer"];

const named = (from: string, n: number, name: string, oracle_id?: string) =>
  editedLine(searchLine(from), n, { name, ...(oracle_id && { oracle_id }) });

describe("searching names", () => {
  it("matches plain words inside names, ignoring accents, hyphens, punctuation and capitals", async () => {
    await expectNames(["limdul", "lim-dul", "LIM-DÛL", "name:limdul"], LIM_DUL);
    expect(await names("bolt")).toEqual(BOLTS);
  });

  it("reads Æ and unfolded Latin letters (ø, ß, œ) as ASCII letters", async () => {
    await expectNames(["æther", '!"Æther Vial"'], ["Aether Vial"]);
    expect(await names("bølt")).toEqual(BOLTS);
    expect(await names('!"lightning bølt"')).toEqual(LIGHTNING_BOLTS);
    expect(await names("þe necromancer")).toEqual(["Lim-Dûl the Necromancer"]);
  });

  it("matches punctuation words, lone !, lone -, and unknown comparisons as Scryfall does", async () => {
    await expectNames(["bolt //", "bolt &", 'bolt " "'], BOLTS);
    await expectNames(["bolt ★", "bolt #"], []);
    await expectFinds("bolt !", BOLTS);
    await expectFinds("bolt -", []);
    expect(await names("lightning: bolt")).toEqual(LIGHTNING_BOLTS);
    expect(await names("bo<lt")).toEqual(BOLTS);
    expect(await names("bolt -fire<bolt")).toEqual(BOLTS.filter((name) => name !== "Firebolt"));
    const unknown = await find("shock bo:lt");
    expect(cardNames(unknown)).toEqual(["Shock"]);
    expect(unknown.warnings.map((warning) => warning.reason)).toEqual(['unknown search word "bo"']);
    expect(await search(database.db, { text: "bolt(t:instant)" })).toMatchObject({
      ok: false,
      refusal: "unpaired-bracket",
    });
  });

  it("matches a quoted phrase as one piece, keeping marks and accents as written", async () => {
    expect(await names('"lightning bolt"')).toEqual(LIGHTNING_BOLTS);
    expect(await names('"bolt lightning"')).toEqual([]);
    await expectNames(['"lim-dûl"', '"LIM-DÛL"', 'name:"lim-dûl"'], LIM_DUL);
    await expectNames(['"lim-dul"', '"lim dûl"'], []);
    expect(await names('"lightning  bolt"')).toEqual(LIGHTNING_BOLTS);
    expect(await names('"e // i"')).toEqual(["Fire // Ice"]);
  });

  it("matches ! with the exact name, or one face's name, ignoring capitals, spaces and accents", async () => {
    await expectNames(
      ['!"Lightning Bolt"', '!"lightning bolt"', "!lightningbolt"],
      LIGHTNING_BOLTS,
    );
    await expectNames(["!fire", '!"fire // ice"', '!"fire ice"'], ["Fire // Ice"]);
    expect(await names('!"lim-dul the necromancer"')).toEqual(["Lim-Dûl the Necromancer"]);
    expect(await names(`!"Lim Dûl's Hex"`)).toEqual(["Lim-Dûl's Hex"]);
    expect(await names("!bolt")).toEqual([]);
    await expectNames(["!“Lightning Bolt”", "!'Lightning Bolt'"], LIGHTNING_BOLTS);
    expect(await names("'cause or bolt")).toEqual(BOLTS);
    expect(await checkExactNames(database.db)).toMatchObject({ missed: [] });
  });

  it("reports a printing in checkExactNames when its exact name only finds another card", async () => {
    const name = "Lightning\u00a0Bolt";
    await loadPrintings(database, [
      named("Shock", 30, name, "ad184ae3-d678-4b84-b917-d99e43e21101"),
    ]);
    expect(await names(`!"${name}"`)).toContain("Lightning Bolt");
    expect(await checkExactNames(database.db)).toMatchObject({
      missed: [{ id: syntheticId(30), name }],
    });
  });

  it("runs a name: pattern over the whole name, as written, and warns on invalid patterns", async () => {
    expect(await names("name:/^lightning bolt$/")).toEqual(["Lightning Bolt"]);
    expect(await names("name:/fire \\/\\/ ice/")).toEqual(["Fire // Ice"]);
    expect(await names("name:/LIM-DÛL/")).toEqual(LIM_DUL);
    expect(await names("name:/lim-dul/")).toEqual([]);
    expect(await names("name:/\\bbolt\\b/")).toEqual(LIGHTNING_BOLTS);
    expect(await names("bolt -name:/^fire/")).toEqual(BOLTS.filter((name) => name !== "Firebolt"));
    expect(await names("name=limdul")).toEqual(LIM_DUL);
    const invalid = await find("name:/bolt(/ shock");
    expect(cardNames(invalid)).toEqual(["Shock"]);
    expect(invalid.warnings).toMatchObject([{ text: "name:/bolt(/", kind: "invalid" }]);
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

// A name word also matches a printing's flavour name (#614).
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

  const swallows = withFaceFlavorNames(searchLine(INVASION), 22, [
    "African Swallow",
    "European Swallow",
  ]);
  const backside = withFaceFlavorNames(searchLine(INVASION), 23, [undefined, "Secret Backside"]);
  const backsideId = (JSON.parse(backside) as { id: string }).id;
  const emptyOwn = editedLine(
    withFaceFlavorNames(searchLine(INVASION), 24, ["Godzilla", "Mothra"]),
    24,
    { flavor_name: "" },
  );
  const emptyOwnId = (JSON.parse(emptyOwn) as { id: string }).id;

  fixtures.also(async () => {
    await loadPrintings(database, [felix, bridge, swallows, backside, emptyOwn]);
  });

  it("matches plain words, quoted phrases and ! against a printing's flavour name, never regex", async () => {
    await expectNames(
      ["felix", "FELIX", '"feral felix"', "name:felix", '!"Feral Felix"'],
      ["Shock"],
    );
    await expectNames(["khazaddum", '!"bridge of khazad-dum"', '"khazad-dûm"'], ["Wasteland"]);
    expect(await names('"khazad-dum"')).toEqual([]);
    expect(await prints("felix")).toEqual([felixId]);
    expect(await prints("shock -felix")).toEqual([printingId("Shock")]);
    expect(await names("shock feral")).toEqual(["Shock"]);
    expect(await names("shockferal")).toEqual([]);
    await expectNames(["name:/felix/", "name:/^feral felix$/"], []);
  });

  it("reads every face's flavour name for plain words, front face's for quotes, whole for !", async () => {
    await expectNames(
      ["european swallow", '"african swallow"', '!"african swallow // european swallow"'],
      [INVASION],
    );
    await expectNames(['"european swallow"', '!"african swallow"'], []);
    expect(await prints("secretbackside")).toEqual([backsideId]);
    expect(await prints('"secret backside"')).toEqual([]);
    expect(await prints('invasion -"secret backside"')).toContain(backsideId);
  });

  it("reads the faces' flavour names when the card's own is empty", async () => {
    for (const text of ["mothra", '"godzilla"', '!"godzilla // mothra"']) {
      expect(await prints(text), text).toEqual([emptyOwnId]);
    }
  });

  it("checks single-faced, multi-faced, and card/face flavour names in checkExactNames", async () => {
    const result = await checkExactNames(database.db);
    expect(result.missed).toEqual([]);
    // Counts every printing's own name, face names, and flavour names (including face-only).
    expect(result.names).toBeGreaterThanOrEqual(20);
    expect(result.checked).toBeGreaterThanOrEqual(result.names);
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

  it("suggests nothing when the search finds cards, or nothing is close", async () => {
    expect(await suggestion("lightning bolt include:unstocked")).toBeUndefined();
    expect(await suggestion("xqzvw")).toBeUndefined();
  });

  // The bar is SUGGESTION_SIMILARITY, 0.5. `bonecrusher gaint` is 0.64 alike to
  // Bonecrusher Giant. `brainstrom` is 0.47 alike to both Brainstorm and Brainstone, and
  // `thrax` is 0.44 alike to Thrash, so a lower bar would suggest Brainstone and Thrash.
  describe("the bar", () => {
    const cards = ["Bonecrusher Giant // Stomp", "Brainstone", "Brainstorm", "Thrash // Threat"];
    fixtures.also(async () => {
      await loadPrintings(
        database,
        cards.map((name) => suggestCardLines.find((line) => JSON.parse(line).name === name)!),
      );
    });

    it.each([
      ["bonecrusher gaint", "Bonecrusher Giant"],
      ["brainstrom", undefined],
      ["thrax", undefined],
    ])("suggests a name only when it is at least half alike: %j gives %j", async (text, name) => {
      expect(await suggestion(text)).toBe(name);
    });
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

  // The daemon picks the same one (search-daemon.test.ts).
  it("suggests the first by its characters of two names alike but for their capitals", async () => {
    const twins = ["Zurgo and Xa", "Zurgo And Xa"];
    await loadPrintings(
      database,
      twins.map((name, n) => named("Shock", 7 + n, name, syntheticId(907 + n))),
    );
    expect(await suggestion("zurgo xa ad")).toBe("Zurgo And Xa");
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
    // Invoke Prejudice's one printing has a content warning.
    expect(await suggestion("invoke prejudce")).toBeUndefined();
    await markMissing(database, [printingId("Shock")]);
    expect(await suggestion("shockk")).toBeUndefined();
    // An extra, unless the search shows extras.
    await loadPrintings(database, [allInGoodTime]);
    expect(await suggestion("all in god time")).toBeUndefined();
    expect(await suggestion("all in god time include:extras")).toBe("All in Good Time");
    expect(await suggestion("all in god time t:token")).toBe("All in Good Time");
  });

  it("suppresses suggestions when plain words match a flavour name or mix name and flavour name", async () => {
    const flavorShock = editedLine(searchLine("Shock"), 40, { flavor_name: "Feral Felix" });
    const nearCard = named("Shock", 41, "Feral Felis", syntheticId(941));
    await loadPrintings(database, [flavorShock, nearCard]);
    // Without the flavour-name check, "feral felix" would suggest "Feral Felis".
    expect(await suggestion("feral felix t:creature")).toBeUndefined();
    expect(await suggestion("shock feral t:creature")).toBeUndefined();
    // A typo in the flavour name itself still suggests the near card name.
    expect(await suggestion("feral felixx t:creature")).toBe("Feral Felis");
  });

  it("matches the Unicode trigram reference in daemon bestFace across ASCII, Unicode, ties and long names", () => {
    const reference = (typedWords: string, cardNames: string[]): string | undefined => {
      const typed = trigramSet(unaccentedLower(nameLettersAsRead(typedWords)));
      let best: { face: string; score: number; folded: string } | undefined;
      for (const name of cardNames) {
        const faces = name.includes(" // ") ? [...name.split(" // "), name] : [name];
        for (const face of faces) {
          const letters = unaccentedLower(nameLettersAsRead(face));
          if (letters.length + 1 < typed.size * SUGGESTION_SIMILARITY) continue;
          const score = similarity(typed, letters);
          if (score < SUGGESTION_SIMILARITY) continue;
          const folded = foldName(face);
          const sooner =
            !best ||
            score > best.score ||
            (score === best.score &&
              (folded < best.folded || (folded === best.folded && face < best.face)));
          if (sooner) best = { face, score, folded };
        }
      }
      return best?.face;
    };
    const longAscii = `${"a".repeat(250)} ${"b".repeat(250)}`;
    const pool = [
      "Lightning Bolt",
      "Sol Ring",
      "Bonecrusher Giant // Stomp",
      "A // B // C",
      "Lim-Dûl the Necromancer",
      "Æther Vial",
      "Zurgo and Xa",
      "Zurgo And Xa",
      "Bølt of Þran",
      "Große Straße",
      "絶対領域",
      "Half² and ½",
      "---",
      longAscii,
    ];
    for (const query of [
      "lightening bolt",
      "sol ringg",
      "bonecrusher gaint",
      "lim-dul the necromancr",
      "æther vial",
      "aether vail",
      "zurgo xa ad",
      "bolt of thran",
      "grosse strasse",
      "絶対領域",
      "half and",
      "---",
      "",
      longAscii.slice(0, -1),
      "xqzvw",
    ]) {
      expect(bestFace(query, pool), query).toBe(reference(query, pool));
    }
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

    it("replaces name words at the front, keeps the rest and display options, and respects length and area rules", async () => {
      expect(await corrected("Lightening Bolt t:instant")).toEqual({
        name: "Lightning Bolt",
        search: "lightning bolt t:instant",
      });
      expect(await correctedSearch("t:instant -t:creature lightening c:r bolt")).toBe(
        "lightning bolt t:instant -t:creature c:r",
      );
      const display = await corrected("lightening bolt include:unstocked order:usd");
      expect(display?.search).toBe("lightning bolt include:unstocked order:usd");
      expect(displayOptionsOf(readAnyLength(display!.search))).toMatchObject({
        order: "usd",
        unstockedShown: true,
      });
      const result = await search(database.db, { text: display!.search });
      expect(result.ok && cardNames(result)).toContain("Lightning Bolt");
      expect(await corrected("(lightening bolt) -t:creature")).toBeUndefined();
      expect((await corrected("lightening bolt", { area: testArea }))?.search).toBe(
        "lightning bolt",
      );
      expect(await corrected(`lightnig bolt -o:"${"z".repeat(981)}"`)).toBeUndefined();
    });

    it("cleans colons, quotes and apostrophes in suggested names, and handles two-faced names", async () => {
      const delver = criteriaLines.find((line) =>
        (JSON.parse(line) as { name: string }).name.startsWith("Delver of Secrets"),
      )!;
      await loadPrintings(database, [
        delver,
        named("Shock", 7, "Circle of Protection: Red", "5c7f4b2e-0d3a-4d8e-9a51-1f2b3c4d5e6f"),
        named("Shock", 8, 'Henzie "Toolbox" Torre', "7a1e2c3d-4b5f-4e6a-8c7d-9e0f1a2b3c4d"),
        named("Shock", 9, "Light 'Em Up", "9d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f60"),
      ]);
      expect(await corrected("insectile aberation")).toEqual({
        name: "Insectile Aberration",
        search: "insectile aberration",
      });
      expect(await correctedSearch('"circle of protecton: red"')).toBe("circle of protection red");
      expect(await correctedSearch("henzie toolbx torre")).toBe("henzie toolbox torre");
      const link = (await corrected("lihgt em up -o:don't"))?.search;
      expect(await names(link!)).toEqual(["Light 'Em Up"]);
    });

    // In quotes a name must keep its own marks, or the link finds nothing.
    it("keeps the marks of a name it must write in quotes, or offers none", async () => {
      await loadPrintings(database, [
        named("Shock", 7, 'Meet and Greet "Sisay"', syntheticId(907)),
        named("Shock", 8, "Bounty: Gorra Tash and Silas", syntheticId(908)),
        named("Shock", 9, `"Rock 'n' Roll" or Bust`, syntheticId(909)),
        named("Shock", 10, `Ravens 'Neath "Moonlit" Sky`, syntheticId(910)),
      ]);
      for (const [text, link, name] of [
        ["meat and greet sisay", `'meet and greet "sisay"'`, 'Meet and Greet "Sisay"'],
        [
          "bounty gora tash and silas",
          '"bounty: gorra tash and silas"',
          "Bounty: Gorra Tash and Silas",
        ],
        // Neither kind of quote mark can hold this one. Plain words find it without its '.
        ["ravens neath moonlit skyy", "ravens neath moonlit sky", `Ravens 'Neath "Moonlit" Sky`],
      ] as const) {
        const typed = `${text} -o:don't`;
        expect(await correctedSearch(typed), text).toBe(`${link} -o:don't`);
        expect(await names(`${link} -o:don't`), text).toEqual([name]);
      }
      expect(await corrected("rock n roll bsut")).toBeUndefined();
    });

    // The mark that closed a value cut short opens no quote (LCB-168). Without o>"rmendahl the
    // one in the bracket would open a phrase, and without the phrase the one after o: would be
    // the mark that f>"ire leaves.
    it("offers nothing when the rest of the search would read as something else", async () => {
      const text = 'o>"rmendahl profane prnce t:creature';
      expect(await correctedSearch(text)).toBe("ormendahl, profane prince t:creature");
      expect(await corrected('o>"rmendahl profane prnce ("t:creature)')).toBeUndefined();
      expect(await corrected('(f>"ire x) "lightening bolt" o:"draw')).toBeUndefined();
    });

    // Its open quote still runs to the end (#165), with the name's marks and without them.
    it("keeps a value still being typed after a quoted comparison", async () => {
      expect(await correctedSearch('o>"rmendahl profane prnce" o:"lifelink, tr')).toBe(
        'ormendahl, profane prince o:"lifelink, tr',
      );
    });

    // The database or a later word can mark a term, which its text alone doesn't show.
    it("keeps a term that only the whole search shows is ignored or replaced", async () => {
      expect(await correctedSearch("lightening bolt order:usd order:name")).toBe(
        "lightning bolt order:usd order:name",
      );
      expect(await correctedSearch("lightening bolt (kw:fly t:elf)")).toBe(
        "lightning bolt (kw:fly t:elf)",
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

  it("never show a missing printing, even to a search naming it exactly", async () => {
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

  it("refuse text over 1,000 characters", async () => {
    expect(await search(database.db, { text: "bolt ".repeat(201) })).toMatchObject({
      ok: false,
      refusal: "too-long",
      message: expect.stringMatching(/1,000/),
    });
  });

  it("refuse a search holding a NUL character", async () => {
    for (const text of ["goblin\0", "t:gob\0lin", "o:/a\0/"]) {
      expect(await search(database.db, { text }), text).toMatchObject({
        ok: false,
        refusal: "nul-character",
        warnings: [],
      });
    }
  });
});
