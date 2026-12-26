import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readCardDetails } from "@/db/card-details";
import { refreshCardNames } from "@/db/card-names";
import { findWrittenCards, writtenCards } from "@/db/written-cards";
import type { DeckEntry } from "@/lib/deck/deck-list";
import {
  openTestDatabase,
  resetScryfall,
  type TestDatabase,
  watchDatabaseWrites,
  type WatchedDatabase,
} from "./db";
import { ids, line as fixtureLine, syntheticId } from "./scryfall-fixtures";
import {
  criteriaLines,
  digitalKeywordLines,
  editedLine,
  extrasLines,
  layoutLines,
  loadPrintings,
  loadSets,
  markMissing,
  printingId,
  searchLine,
  searchLines,
  setIdOf,
  setListLines,
} from "./search-fixtures";

let database: TestDatabase;
let writes: WatchedDatabase;

const oracleIdOf = (line: string) => (JSON.parse(line) as { oracle_id: string }).oracle_id;
const idOf = (line: string) => (JSON.parse(line) as { id: string }).id;

const shock = searchLine("Shock");
const superlatorium = criteriaLines.find((line) => line.includes('"The Superlatorium"'))!;
const digitalShock = editedLine(shock, 301, { digital: true, games: ["arena"], set: "ana" });
// Another attraction named The Superlatorium, as Unfinity prints six.
const otherSuperlatorium = editedLine(superlatorium, 302, {
  oracle_id: syntheticId(303),
  set: "zzz",
});
const shockInCapitals = editedLine(shock, 304, { set: "zzz", collector_number: "S304" });

// dd1, evg and mmq as Scryfall lists them, each with the ID its printings name
// (setIdOf), as an Arena or Magic Online code finds its set's own printings.
const setLine = (code: string, codes: { arena_code?: string; mtgo_code?: string }) =>
  JSON.stringify({
    ...(JSON.parse(setListLines[0]!) as Record<string, unknown>),
    id: setIdOf(code),
    code,
    name: code,
    arena_code: undefined,
    mtgo_code: undefined,
    ...codes,
  });
const sets = [
  setLine("dd1", { arena_code: "evg", mtgo_code: "evg" }),
  setLine("evg", {}),
  setLine("mmq", { arena_code: "mm", mtgo_code: "mm" }),
  setLine("zmo", { mtgo_code: "mo" }),
  setLine("zar", { arena_code: "ar" }),
];
const shockIn = (n: number, set: string, collector_number: string) =>
  editedLine(shock, n, { set, collector_number });
const shockInDd1 = shockIn(320, "dd1", "1");
const shockInEvg = shockIn(321, "evg", "1");
const shockOnlyInDd1 = shockIn(322, "dd1", "26");
const shockInMmq = shockIn(323, "mmq", "77");
const shockInZmo = shockIn(324, "zmo", "5");
const shockInZar = shockIn(325, "zar", "6");

const aLightningBolt = editedLine(searchLine("Lightning Bolt", "m11"), 330, {
  name: "A-Lightning Bolt",
  oracle_id: syntheticId(331),
});
const boltFlavoredShock = editedLine(shock, 332, { flavor_name: "Lightning Bolt" });

// Crystalline Giant's iko 387, flavour-named on the card, and Voldaren Bloodcaster's vow
// 338, on its faces alone: Dracula, Lord of Blood // Dracula, Lord of Bats.
const crystallineGiant = criteriaLines.find((line) =>
  line.includes('"Mechagodzilla, the Weapon"'),
)!;
const dracula = readFileSync("test/fixtures/face-flavor-name.jsonl", "utf8").trim();

const reversible = layoutLines.find((line) => line.includes('"Mechtitan // Mechtitan"'))!;

const NOT_OURS = syntheticId(999);

const load = async () => {
  await resetScryfall(database);
  await loadSets(database, sets);
  await loadPrintings(
    database,
    [
      ...searchLines,
      ...extrasLines,
      superlatorium,
      otherSuperlatorium,
      shockInCapitals,
      shockInDd1,
      shockInEvg,
      shockOnlyInDd1,
      shockInMmq,
      shockInZmo,
      shockInZar,
      aLightningBolt,
      boltFlavoredShock,
      crystallineGiant,
      dracula,
    ],
    { digital: [digitalShock, ...digitalKeywordLines] },
  );
};

beforeAll(async () => {
  database = await openTestDatabase();
  writes = await watchDatabaseWrites(database);
});

beforeEach(() => writes.loadUnlessHeld(load));

afterAll(async () => {
  await database.close();
});

const entry = (written: Partial<DeckEntry> & { name: string }): DeckEntry => ({
  section: "main",
  quantity: 1,
  ...written,
});

async function found(written: Partial<DeckEntry> & { name: string }) {
  const [card] = await findWrittenCards(database.db, [entry(written)]);
  return card;
}

const card = (
  name: string,
  by: string,
  line: string,
  printing: { setCode: string; collectorNumber: string } | null,
) => ({
  found: "card",
  by,
  cardKey: oracleIdOf(line),
  name,
  printing: printing && { scryfallId: idOf(line), ...printing },
});

describe("an entry's Scryfall ID", () => {
  it("finds its shown printing, which it names", async () => {
    expect(await found({ name: "Shock", scryfallId: printingId("Shock") })).toEqual(
      card("Shock", "id", shock, { setCode: "m21", collectorNumber: "159" }),
    );
  });

  it("finds a printing with a content warning as not shown, never by its name", async () => {
    const id = printingId("Invoke Prejudice");
    expect(await found({ name: "Shock", scryfallId: id })).toEqual({ found: "not-shown" });
    expect(await found({ name: "Invoke Prejudice" })).toEqual({ found: "none" });
  });

  it("finds a missing printing's card by its shown printings, naming no printing", async () => {
    const lea = printingId("Lightning Bolt", "lea");
    await markMissing(database, [lea]);
    expect(await found({ name: "Lightning Bolt", scryfallId: lea })).toEqual(
      card("Lightning Bolt", "id", searchLine("Lightning Bolt", "lea"), null),
    );
    await markMissing(database, [printingId("Lightning Bolt", "m11")]);
    expect(await found({ name: "Lightning Bolt", scryfallId: lea })).toEqual({
      found: "not-shown",
    });
  });

  it("finds a digital-only printing's card by its paper printings", async () => {
    expect(await found({ name: "Shock", scryfallId: idOf(digitalShock) })).toEqual(
      card("Shock", "digital-id", shock, null),
    );
    const klement = digitalKeywordLines[0]!;
    expect(await found({ name: "Klement, Novice Acolyte", scryfallId: idOf(klement) })).toEqual({
      found: "digital-only",
    });
  });

  it("names a digital-only printing's card without a reversible printing's repeat, whichever was stored first", async () => {
    const { card_faces } = JSON.parse(reversible) as { card_faces: Record<string, unknown>[] };
    const sides = card_faces.map((face) => ({
      ...face,
      name: "Shock",
      oracle_id: oracleIdOf(shock),
    }));
    const twoSided = editedLine(reversible, 342, { name: "Shock // Shock", card_faces: sides });
    await resetScryfall(database);
    await loadPrintings(database, [twoSided, shock], { digital: [digitalShock] });
    expect(await found({ name: "Shock", scryfallId: idOf(digitalShock) })).toEqual(
      card("Shock", "digital-id", shock, null),
    );
  });
});

describe("an entry's set code and collector number", () => {
  // Written with the printing's own number, or in other capitals.
  const expectNamed = async (line: string) => {
    for (const collectorNumber of ["S340", "s340"]) {
      const written = { setCode: "zzz", collectorNumber };
      expect(await found({ name: "Shock", ...written })).toEqual(
        card("Shock", "set-and-number", line, { setCode: "zzz", collectorNumber: "S340" }),
      );
      const [page] = await readCardDetails(database.db, written);
      expect(page!.printing.scryfallId).toBe(idOf(line));
    }
  };

  it("find the shown printing with them and the entry's name when its ID isn't ours", async () => {
    const written = { scryfallId: NOT_OURS, setCode: "M21", collectorNumber: "159" };
    expect(await found({ name: "Shock", ...written })).toEqual(
      card("Shock", "set-and-number", shock, { setCode: "m21", collectorNumber: "159" }),
    );
    expect(await found({ name: "Lightning Bolt", ...written })).toMatchObject({ by: "name" });
  });

  it("find a collector number written in other capitals", async () => {
    expect(await found({ name: "Shock", setCode: "zzz", collectorNumber: "s304" })).toEqual(
      card("Shock", "set-and-number", shockInCapitals, { setCode: "zzz", collectorNumber: "S304" }),
    );
  });

  it("name a set by its own code before one whose Arena or Magic Online code it is", async () => {
    const at = (setCode: string, collectorNumber: string) =>
      found({ name: "Shock", setCode, collectorNumber });
    const printing = (line: string) => {
      const { set, collector_number } = JSON.parse(line) as Record<string, string>;
      return card("Shock", "set-and-number", line, {
        setCode: set!,
        collectorNumber: collector_number!,
      });
    };
    expect(await at("EVG", "1")).toEqual(printing(shockInEvg));
    expect(await at("DD1", "1")).toEqual(printing(shockInDd1));
    expect(await at("EVG", "26")).toEqual(printing(shockOnlyInDd1));
    expect(await at("MM", "77")).toEqual(printing(shockInMmq));
    expect(await at("MO", "5")).toEqual(printing(shockInZmo));
    expect(await at("AR", "6")).toEqual(printing(shockInZar));
  });

  it.each([
    [
      "the English one",
      { lang: "ja", released_at: "2021-01-01" },
      { lang: "en", released_at: "2020-01-01" },
    ],
    ["the newest", { released_at: "2020-01-01" }, { released_at: "2021-01-01" }],
  ])("name %s of two printings that share them, as the card's page does", async (_, a, b) => {
    const twin = (n: number, changes: Record<string, unknown>) =>
      editedLine(shock, n, { set: "zzz", collector_number: "S340", ...changes });
    const [passedOver, named] = [twin(340, a), twin(341, b)];
    await loadPrintings(database, [passedOver, named]);
    await expectNamed(named);
  });

  it("name the lower ID of two printings alike in language and day, whichever was stored first", async () => {
    const twin = (n: number) => shockIn(n, "zzz", "S340");
    await loadPrintings(database, [twin(341), twin(340)]);
    await expectNamed(twin(340));
  });

  it("find a printing by its flavour name", async () => {
    const written = { setCode: "IKO", collectorNumber: "387" };
    expect(await found({ name: "Mechagodzilla, the Weapon", ...written })).toEqual(
      card("Crystalline Giant", "set-and-number", crystallineGiant, {
        setCode: "iko",
        collectorNumber: "387",
      }),
    );
    expect(
      await found({ name: "Dracula, Lord of Bats", setCode: "VOW", collectorNumber: "338" }),
    ).toEqual(
      card("Voldaren Bloodcaster // Bloodbat Summoner", "set-and-number", dracula, {
        setCode: "vow",
        collectorNumber: "338",
      }),
    );
  });
});

describe("an entry's name", () => {
  it("matches an accented flavour name with and without the set and number", async () => {
    const name = "Ǿrb of Ǽther";
    const line = editedLine(shock, 345, {
      flavor_name: name,
      set: "mmq",
      collector_number: "345",
    });
    await loadPrintings(database, [line]);
    const printing = { setCode: "mmq", collectorNumber: "345" };
    expect(await found({ name, ...printing })).toEqual(
      card("Shock", "set-and-number", line, printing),
    );
    expect(await found({ name })).toEqual(card("Shock", "flavor-name", line, null));
  });

  it("matches a second mark on a letter and a separator inside one face's flavour name", async () => {
    const marked = "\u01fe\u0338rb";
    const split = "Ǿ // Ǽ";
    const markedShock = editedLine(shock, 351, {
      flavor_name: marked,
      set: "mmq",
      collector_number: "351",
    });
    const [front, back] = (JSON.parse(dracula) as { card_faces: object[] }).card_faces;
    const splitFace = (n: number, flavor_name: string) =>
      editedLine(dracula, n, {
        set: "mmq",
        collector_number: `${n}`,
        card_faces: [
          { ...front, flavor_name: "Straße" },
          { ...back, flavor_name },
        ],
      });
    const shortFace = splitFace(352, split);
    const longFace = splitFace(353, "Ash // Ǿ");
    await loadPrintings(database, [markedShock, shortFace, longFace]);
    const voldaren = "Voldaren Bloodcaster // Bloodbat Summoner";
    for (const [name, cardName, line, collectorNumber] of [
      [marked, "Shock", markedShock, "351"],
      [split, voldaren, shortFace, "352"],
      ["Ash // Ǿ", voldaren, longFace, "353"],
    ] as const) {
      const printing = { setCode: "mmq", collectorNumber };
      expect(await found({ name })).toEqual(card(cardName, "flavor-name", line, null));
      expect(await found({ name, ...printing })).toEqual(
        card(cardName, "set-and-number", line, printing),
      );
    }
    const inShortFace = { setCode: "mmq", collectorNumber: "352" };
    for (const name of ["Straße", `Straße // ${split}`]) {
      expect(await found({ name })).toEqual(card(voldaren, "flavor-name", shortFace, null));
      expect(await found({ name, ...inShortFace })).toEqual(
        card(voldaren, "set-and-number", shortFace, inShortFace),
      );
    }

    const wholeName = editedLine(shock, 354, {
      flavor_name: split,
      set: "mmq",
      collector_number: "354",
    });
    await loadPrintings(database, [wholeName]);
    expect(await found({ name: split })).toEqual(card("Shock", "flavor-name", wholeName, null));
    for (const name of [`${marked}s`, `${split}x`, "Straße // Ǿ", "Ǿ", "Ǽ", "Ash"]) {
      for (const collectorNumber of ["352", "353", "354"]) {
        expect(await found({ name, setCode: "mmq", collectorNumber })).toEqual({ found: "none" });
      }
      expect(await found({ name })).toEqual({ found: "none" });
    }

    // A split card whose flavour name is only on the card, so its halves come from it.
    const halves = editedLine(searchLine("Fire // Ice"), 357, { flavor_name: "Ember // Ǣ" });
    await loadPrintings(database, [halves]);
    for (const name of ["Ember", "Ǣ", "Ember // Ǣ"]) {
      expect(await found({ name })).toEqual(card("Fire // Ice", "flavor-name", halves, null));
    }
  });

  it("finds a name of underscores only when written exactly with its set and number", async () => {
    const blank = editedLine(shock, 355, {
      name: "_____",
      oracle_id: syntheticId(356),
      set: "unh",
      collector_number: "23",
    });
    await loadPrintings(database, [blank]);
    const printing = { setCode: "unh", collectorNumber: "23" };
    expect(await found({ name: "_____", ...printing })).toEqual(
      card("_____", "set-and-number", blank, printing),
    );
    for (const near of [
      { name: "______", ...printing },
      { name: "…", ...printing },
      { name: "_____", setCode: "unh", collectorNumber: "24" },
      { name: "_____", setCode: "unh" },
      { name: "_____" },
    ]) {
      expect(await found(near)).toEqual({ found: "none" });
    }
  });

  it("prefers the full name of a split card to another card's face", async () => {
    const fireAndIce = searchLine("Fire // Ice");
    const other = editedLine(fireAndIce, 346, {
      name: "Fire Ice // Snow",
      oracle_id: syntheticId(347),
    });
    await loadPrintings(database, [other]);
    expect(await found({ name: "Fire // Ice" })).toEqual(
      card("Fire // Ice", "name", fireAndIce, null),
    );
  });

  it("finds a card by its whole name before one with a face of that name", async () => {
    expect(await found({ name: "Lightning Bolt" })).toEqual(
      card("Lightning Bolt", "name", searchLine("Lightning Bolt", "m11"), null),
    );
    expect(await found({ name: "Ice" })).toEqual(
      card("Fire // Ice", "name", searchLine("Fire // Ice"), null),
    );
  });

  it("is folded as a typed exact name is", async () => {
    expect(await found({ name: "lim-dul’s HEX" })).toEqual(
      card("Lim-Dûl's Hex", "name", searchLine("Lim-Dûl's Hex"), null),
    );
  });

  it("matches alternate letters around a single colon and keeps a double colon", async () => {
    const bolt = card("Lightning Bolt", "name", searchLine("Lightning Bolt", "m11"), null);
    const list = ["Ligĥtniŋ:BøLT", "Ligĥtniŋ::BøLT", "Lightning Bolt"];
    expect(
      await findWrittenCards(
        database.db,
        list.map((name) => entry({ name })),
      ),
    ).toEqual([bolt, { found: "none" }, bolt]);
  });

  it("finds an extra only in the tokens, planes and schemes boards", async () => {
    expect(await found({ name: "All in Good Time" })).toEqual({ found: "none" });
    expect(await found({ name: "All in Good Time", section: "schemes" })).toMatchObject({
      found: "card",
      by: "name",
    });
  });

  it("hides a joke promo outside extras boards but keeps the ordinary printing", async () => {
    expect(await found({ name: "Gifts Given" })).toEqual({ found: "none" });
    expect(await found({ name: "Gifts Given", section: "tokens" })).toMatchObject({
      found: "card",
      by: "name",
      name: "Gifts Given",
    });
    expect(await found({ name: "Rules Lawyer" })).toMatchObject({
      found: "card",
      by: "name",
      name: "Rules Lawyer",
    });
  });

  it("finds a reversible printing whose faces have different oracle IDs", async () => {
    const jinnie = JSON.parse(fixtureLine(ids.reversible)) as { card_faces: object[] };
    const [front, back] = jinnie.card_faces;
    const reversible = editedLine(fixtureLine(ids.reversible), 342, {
      card_faces: [front, { ...back, oracle_id: syntheticId(343) }],
    });
    await loadPrintings(database, [reversible]);
    expect(
      await found({ name: "Jinnie Fay, Jetmir's Second // Jinnie Fay, Jetmir's Second" }),
    ).toEqual({
      found: "card",
      by: "name",
      cardKey: idOf(reversible),
      name: "Jinnie Fay, Jetmir's Second // Jinnie Fay, Jetmir's Second",
      printing: null,
    });
  });

  it("breaks a name tie by an entry's Arena or Magic Online set code without a collector number", async () => {
    const mmqAttraction = editedLine(superlatorium, 340, {
      oracle_id: syntheticId(341),
      set: "mmq",
    });
    await loadPrintings(database, [mmqAttraction]);
    expect(
      await found({ name: "The Superlatorium", section: "attractions", setCode: "MM" }),
    ).toEqual(card("The Superlatorium", "name", mmqAttraction, null));
  });

  it("names several cards when none comes first, unless the entry's set picks one", async () => {
    const cards = [superlatorium, otherSuperlatorium].map((line) => ({
      cardKey: oracleIdOf(line),
      name: "The Superlatorium",
    }));
    const attraction = { name: "The Superlatorium", section: "attractions" as const };
    expect(await found(attraction)).toEqual({
      found: "several",
      cards: cards.sort((a, b) => a.cardKey.localeCompare(b.cardKey)),
    });
    expect(await found({ ...attraction, setCode: "zzz" })).toEqual(
      card("The Superlatorium", "name", otherSuperlatorium, null),
    );
  });

  // A deck's entries are looked up together, and the same entry once (written-cards.ts).
  // A name on a board that takes extras, or with a set, is a different lookup.
  it("answers each entry of a deck as it answers that entry alone", async () => {
    const goodTime = { name: "All in Good Time" };
    const attraction = { name: "The Superlatorium", section: "attractions" as const };
    const entries = [
      goodTime,
      { ...goodTime, section: "schemes" as const },
      { ...goodTime, quantity: 3 },
      attraction,
      { ...attraction, setCode: "zzz" },
      { ...attraction, setCode: "unf" },
      { ...attraction, setCode: "nope" },
      attraction,
      { name: "Shock", setCode: "EVG", collectorNumber: "1" },
      { name: "Shock", setCode: "EVG", collectorNumber: "26" },
      { name: "Shock", setCode: "MM", collectorNumber: "77" },
      { name: "Shock", setCode: "zzz", collectorNumber: "s304" },
      { name: "Mechagodzilla, the Weapon", setCode: "IKO", collectorNumber: "387" },
      { name: "Lightning Bolt" },
    ].map(entry);
    const alone = [];
    for (const written of entries) alone.push(...(await findWrittenCards(database.db, [written])));
    expect(alone.map(({ found }) => found)).toEqual([
      "none",
      "card",
      "none",
      "several",
      "card",
      "card",
      "several",
      "several",
      "card",
      "card",
      "card",
      "card",
      "card",
      "card",
    ]);
    expect(await findWrittenCards(database.db, entries)).toEqual(alone);
  });

  it("finds a split card written with one slash, as Magic Online writes it", async () => {
    expect(await found({ name: "Fire/Ice" })).toEqual(
      card("Fire // Ice", "name", searchLine("Fire // Ice"), null),
    );
  });

  it("finds a card by a printing's flavour name, the whole or one face's", async () => {
    expect(await found({ name: "Mechagodzilla, the Weapon" })).toEqual(
      card("Crystalline Giant", "flavor-name", crystallineGiant, null),
    );
    const voldaren = card(
      "Voldaren Bloodcaster // Bloodbat Summoner",
      "flavor-name",
      dracula,
      null,
    );
    expect(await found({ name: "Dracula, Lord of Bats" })).toEqual(voldaren);
    expect(await found({ name: "dracula lord of blood" })).toEqual(voldaren);
    expect(await found({ name: "Dracula, Lord of Blood // Dracula, Lord of Bats" })).toEqual(
      voldaren,
    );
  });

  it("finds a printing with a short non-Latin flavour name, leaves misses unresolved, and matches mixed pastes", async () => {
    const japaneseFlavor = editedLine(crystallineGiant, 348, {
      flavor_name: "国士無双",
      set: "rfin",
      collector_number: "J1",
    });
    const shortFaceFlavor = editedLine(dracula, 349, {
      card_faces: (JSON.parse(dracula) as { card_faces: Record<string, unknown>[] }).card_faces.map(
        (face, index) => (index === 1 ? { ...face, flavor_name: "魔女の予見" } : face),
      ),
    });
    const shortLatinFlavor = editedLine(shock, 350, { flavor_name: "OX" });
    await loadPrintings(database, [japaneseFlavor, shortFaceFlavor, shortLatinFlavor]);

    expect(await found({ name: "国士無双", setCode: "RFIN", collectorNumber: "J1" })).toEqual(
      card("Crystalline Giant", "set-and-number", japaneseFlavor, {
        setCode: "rfin",
        collectorNumber: "J1",
      }),
    );
    expect(await found({ name: "国士無双" })).toEqual(
      card("Crystalline Giant", "flavor-name", japaneseFlavor, null),
    );
    expect(await found({ name: "魔女の予見" })).toEqual(
      card("Voldaren Bloodcaster // Bloodbat Summoner", "flavor-name", shortFaceFlavor, null),
    );
    expect(await found({ name: "ox" })).toEqual(
      card("Shock", "flavor-name", shortLatinFlavor, null),
    );
    expect(await found({ name: "ぶどう弾" })).toEqual({ found: "none" });
    expect(await found({ name: "Молния" })).toEqual({ found: "none" });

    const mixed = [
      entry({ name: "Lightning Bolt" }),
      entry({ name: "国士無双" }),
      entry({ name: "ぶどう弾" }),
      entry({ name: "魔女の予見" }),
      entry({ name: "Молния" }),
      entry({ name: "ox" }),
      entry({ name: "…" }),
      entry({ name: "Mechagodzilla, the Weapon" }),
      entry({ name: "Shock" }),
    ];
    const alone = [];
    for (const written of mixed) alone.push(...(await findWrittenCards(database.db, [written])));
    expect(await findWrittenCards(database.db, mixed)).toEqual(alone);
  });

  it("finds a card by its name before a printing with that flavour name", async () => {
    expect(await found({ name: "Lightning Bolt" })).toEqual(
      card("Lightning Bolt", "name", searchLine("Lightning Bolt", "m11"), null),
    );
  });

  it("finds Arena's rebalanced card as the paper card, after a card named with A-", async () => {
    expect(await found({ name: "A-Shock" })).toEqual(card("Shock", "rebalanced-name", shock, null));
    expect(await found({ name: "a-shock" })).toEqual(card("Shock", "rebalanced-name", shock, null));
    expect(await found({ name: "A-Lightning Bolt" })).toEqual(
      card("A-Lightning Bolt", "name", aLightningBolt, null),
    );
    expect(await found({ name: "A-Not A Card" })).toEqual({ found: "none" });
  });

  it("finds nothing for a name no shown printing has", async () => {
    expect(await found({ name: "Not A Card" })).toEqual({ found: "none" });
    expect(await found({ name: "…" })).toEqual({ found: "none" });
  });
});

describe("a deck list's entries", () => {
  it("are found in their order, each its own way", async () => {
    const entries = [
      entry({ name: "Not A Card" }),
      entry({ name: "Shock", scryfallId: printingId("Shock") }),
      entry({ name: "Lightning Bolt" }),
    ];
    const cards = await findWrittenCards(database.db, entries);
    expect(cards.map((card) => (card.found === "card" ? card.by : card.found))).toEqual([
      "none",
      "id",
      "name",
    ]);
    expect(await findWrittenCards(database.db, [])).toEqual([]);
  });

  it("matches card_name_index identically to card_printing across all name edge cases", async () => {
    const plusMace = editedLine(shock, 370, { name: "+2 Mace", oracle_id: syntheticId(371) });
    const blank = editedLine(shock, 372, {
      name: "_____",
      oracle_id: syntheticId(373),
      set: "unh",
      collector_number: "23",
    });
    const jinnie = JSON.parse(fixtureLine(ids.reversible)) as { card_faces: object[] };
    const [front, back] = jinnie.card_faces;
    const twoSided = editedLine(fixtureLine(ids.reversible), 374, {
      card_faces: [front, { ...back, oracle_id: syntheticId(375) }],
    });
    await loadPrintings(database, [plusMace, blank, twoSided]);

    const entries = [
      entry({ name: "Shock" }),
      entry({ name: "Lightning Bolt" }),
      entry({ name: "Ice" }),
      entry({ name: "Fire/Ice" }),
      entry({ name: "Lim-Dûl's Hex" }),
      entry({ name: "+2 Mace" }),
      entry({ name: "2 Mace" }),
      entry({ name: "Ligĥtniŋ::BøLT" }),
      entry({ name: "_____" }),
      entry({ name: "_____", setCode: "unh", collectorNumber: "23" }),
      entry({ name: "All in Good Time" }),
      entry({ name: "All in Good Time", section: "schemes" }),
      entry({ name: "Gifts Given" }),
      entry({ name: "Gifts Given", section: "tokens" }),
      entry({ name: "Rules Lawyer" }),
      entry({ name: "The Superlatorium", section: "attractions" }),
      entry({ name: "The Superlatorium", section: "attractions", setCode: "zzz" }),
      entry({ name: "Mechagodzilla, the Weapon" }),
      entry({ name: "Dracula, Lord of Bats" }),
      entry({ name: "A-Shock" }),
      entry({ name: "A-Lightning Bolt" }),
      entry({ name: "Jinnie Fay, Jetmir's Second // Jinnie Fay, Jetmir's Second" }),
      entry({ name: "Not A Card" }),
    ];

    const withoutIndex = await findWrittenCards(database.db, entries);
    await refreshCardNames(database.db);
    const withIndex = await findWrittenCards(database.db, entries);
    expect(withIndex).toEqual(withoutIndex);
  });

  it("skips the short_flavor scan when a deck has Scryfall IDs and misses but no short names", async () => {
    const entries = [
      entry({ name: "Shock", scryfallId: printingId("Shock") }),
      entry({ name: "Not A Card At All" }),
    ];
    const [explained] = await database.rows<{ "QUERY PLAN": unknown }>(
      sql`EXPLAIN (ANALYZE, FORMAT JSON) ${writtenCards(entries)}`,
    );
    const planText = JSON.stringify(explained!["QUERY PLAN"]);
    expect(planText).toContain('"Subplan Name":"CTE short_flavor"');
    const match = /"Subplan Name":"CTE short_flavor"[^}]*"Actual Loops":(\d+)/.exec(planText);
    expect(match?.[1]).toBe("0");
  });
});
