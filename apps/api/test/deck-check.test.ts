import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect, type PgTransactionConfig } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres, { type Sql } from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { rows, type Db } from "@/db/query";
import { loadShops } from "@/db/shops";
import { writeShopStock } from "@/db/stock";
import { writtenCards } from "@/db/written-cards";
import { checkDeck, type DeckCheck, type DeckCheckOptions } from "@/lib/deck/check";
import { runDeckCommand } from "@/lib/deck/command";
import type { DeckEntry, DeckList } from "@/lib/deck/deck-list";
import { readPastedDeck } from "@/lib/deck/read-paste";
import { errorMessage } from "@/lib/error-message";
import { resetMoxfieldGate } from "@/lib/moxfield/gate";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
  watchDatabaseWrites,
  type WatchedDatabase,
} from "./db";
import { testShop } from "./fixtures";
import {
  DECK_ID,
  DECK_LINK,
  moxfieldDeck,
  startMoxfieldStandIn,
  type MoxfieldStandIn,
} from "./moxfield-stand-in";
import {
  defaultLines,
  editedLine,
  layoutLines,
  loadPrintings,
  loadStock,
  lookLines,
  pictureLines,
  printingId,
  searchLine,
  searchLines,
  setsLines,
  testShops,
  testArea,
} from "./search-fixtures";
import { syntheticId } from "./scryfall-fixtures";

let database: TestDatabase;
let writes: WatchedDatabase;
let stockArrived: Date;

const load = async () => {
  await database.rows(sql`TRUNCATE moxfield_pace`);
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, searchLines);
  stockArrived = await loadStock(database, [
    { shop: "test-downtown", scryfallId: printingId("Shock"), quantity: 1 },
    { shop: "test-downtown", scryfallId: printingId("Lightning Bolt", "m11") },
    { shop: "test-midtown", scryfallId: printingId("Emeritus of Conflict // Lightning Bolt") },
    { shop: "test-oklahoma-city", scryfallId: printingId("Shock"), quantity: 4 },
    { shop: "test-oklahoma-city", scryfallId: printingId("Firebolt") },
    { shop: "test-unlisted", scryfallId: printingId("Shock"), quantity: 9 },
  ]);
};

beforeAll(async () => {
  database = await openTestDatabase();
  writes = await watchDatabaseWrites(database, { leftEmpty: ["moxfield_pace"] });
});

beforeEach(() => writes.loadUnlessHeld(load));

afterAll(async () => {
  await database.rows(sql`TRUNCATE moxfield_pace`);
  await database.close();
});

const deckOf = (entries: DeckEntry[]): DeckList => ({
  source: { kind: "paste" },
  entries,
  leftOut: [],
});

const twoShock: DeckEntry = {
  section: "main",
  quantity: 2,
  name: "Shock",
  scryfallId: printingId("Shock"),
};
const bolt: DeckEntry = { section: "main", quantity: 1, name: "Lightning Bolt" };
const maybeFirebolt: DeckEntry = { section: "maybe", quantity: 1, name: "Firebolt" };
const notACard: DeckEntry = { section: "sideboard", quantity: 3, name: "Not A Card" };
const deck = deckOf([twoShock, bolt, maybeFirebolt, notACard]);

// A check that wasn't refused, and its ranked shops as "slug copies-covered".
async function checked(options: DeckCheckOptions = {}, db: Db = database.db, list = deck) {
  const check = await checkDeck(db, list, options);
  if (!check.ok) throw new Error(check.refusal);
  return check;
}

function pasted(text: string): DeckList {
  const read = readPastedDeck(text);
  if (!read.ok) throw new Error(read.message);
  return read.deck;
}

interface PlanNode {
  "Relation Name"?: string;
  "Function Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  Plans?: PlanNode[];
}

// How many entries a deck's cards are looked up for, and how many times the lookups read
// card printings and how many they took, as Postgres counts them while it runs the statement.
async function lookupWork({ entries }: DeckList) {
  const [explained] = await database.rows<{ "QUERY PLAN": unknown }>(
    sql`EXPLAIN (ANALYZE, FORMAT JSON) ${writtenCards(entries)}`,
  );
  const plan = explained!["QUERY PLAN"];
  const [{ Plan }] = (typeof plan === "string" ? JSON.parse(plan) : plan) as [{ Plan: PlanNode }];
  const nodes = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(nodes)];
  const sum = (of: (node: PlanNode) => number) =>
    nodes(Plan).reduce((total, node) => total + of(node), 0);
  return {
    lookups: sum((node) =>
      node["Function Name"] === "jsonb_to_recordset"
        ? node["Actual Rows"] * node["Actual Loops"]
        : 0,
    ),
    printingReads: sum((node) =>
      node["Relation Name"] === "card_printing" ? node["Actual Loops"] : 0,
    ),
    printingsTaken: sum((node) =>
      node["Relation Name"] === "card_printing" ? node["Actual Rows"] * node["Actual Loops"] : 0,
    ),
  };
}

const covering = ({ cover }: Awaited<ReturnType<typeof checked>>) =>
  cover.shops.map(({ shop, covered }) => `${shop.slug} ${covered}`);
const shopsCovering = async (options: DeckCheckOptions = {}) => covering(await checked(options));

describe("checking a deck", () => {
  it("finds each counted entry's card and ranks the counted shops by copies covered", async () => {
    const check = await checked();
    expect(check.entries.map(({ entry, card }) => [entry.name, card.found])).toEqual([
      ["Shock", "card"],
      ["Lightning Bolt", "card"],
      ["Not A Card", "none"],
    ]);
    expect(covering(check)).toEqual(["test-downtown 2", "test-oklahoma-city 2", "test-midtown 0"]);
    expect(check.shopsLeftOut).toBe(0);
  });

  it("lists the stock lines it took with the set code and collector number stored for each printing", async () => {
    const check = await checked();
    const downtown = check.cover.shops.find(({ shop }) => shop.slug === "test-downtown")!;
    const nearMint = {
      finish: "nonfoil",
      condition: "near_mint",
      lang: "en",
      shopPriceCents: 100,
      lastUpdated: stockArrived,
      madeUp: false,
    };
    expect(downtown.needs.map(({ need, lines }) => [need.entry.name, lines])).toEqual([
      [
        "Shock",
        [
          {
            scryfallId: printingId("Shock"),
            setCode: "m21",
            collectorNumber: "159",
            ...nearMint,
            copies: 1,
          },
        ],
      ],
      [
        "Lightning Bolt",
        [
          {
            scryfallId: printingId("Lightning Bolt", "m11"),
            setCode: "m11",
            collectorNumber: "149",
            ...nearMint,
            copies: 1,
          },
        ],
      ],
    ]);
  });

  it("gives each stock line it took the time its shop's stock reached us", async () => {
    const laterArrived = await loadStock(database, [
      { shop: "test-oklahoma-city", scryfallId: printingId("Shock"), quantity: 4 },
    ]);
    const check = await checked();
    const times = check.cover.shops.flatMap(({ shop, needs }) =>
      needs.flatMap(({ lines }) => lines.map(({ lastUpdated }) => [shop.slug, lastUpdated])),
    );
    expect(times).toEqual([
      ["test-downtown", stockArrived],
      ["test-downtown", stockArrived],
      ["test-oklahoma-city", laterArrived],
    ]);
  });

  it("checks the current quantities and prices when the same deck comes back", async () => {
    const list = deckOf([twoShock]);
    const downtown = async () => {
      const { cover } = await checked({}, database.db, list);
      return cover.shops.find(({ shop }) => shop.slug === "test-downtown");
    };
    expect(await downtown()).toMatchObject({ covered: 1, pricedSubtotalCents: 100n });
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: printingId("Shock"), quantity: 2, shopPrice: "3.14" },
    ]);
    expect(await downtown()).toMatchObject({ covered: 2, pricedSubtotalCents: 628n });
    await loadStock(database, [{ shop: "test-downtown", scryfallId: printingId("Firebolt") }]);
    expect(await downtown()).toMatchObject({ covered: 0, pricedSubtotalCents: 0n });
  });

  it("counts the optional boards only when the player includes them", async () => {
    expect(await shopsCovering({ include: new Set(["maybe"]) })).toEqual([
      "test-oklahoma-city 3",
      "test-downtown 2",
      "test-midtown 0",
    ]);
  });

  it("with exact printings, counts only the printing an entry names", async () => {
    const check = await checked({ mode: "exact" });
    expect(check.cover.exactShortfall).toBe(1);
    expect(covering(check)).toEqual(["test-oklahoma-city 2", "test-downtown 1", "test-midtown 0"]);
  });

  it("with a search area, ranks only the shops inside it, nearest first on a tie", async () => {
    await loadStock(database, [
      { shop: "test-midtown", scryfallId: printingId("Shock"), quantity: 2 },
      { shop: "test-midtown", scryfallId: printingId("Lightning Bolt", "m11") },
    ]);
    expect(await shopsCovering({ area: testArea })).toEqual(["test-midtown 3", "test-downtown 2"]);
    const check = await checked({ area: { ...testArea, miles: 300 } });
    expect(check.cover.shops[0]!.shop).toEqual({
      slug: "test-midtown",
      name: "Test Midtown Cards",
      distanceMiles: expect.closeTo(5.5, 0),
      noStockYet: false,
    });
  });

  it("ranks and marks a listed shop with no stock arrival, changing no order or count", async () => {
    await loadShops(database.db, [
      testShop("test-broken-arrow"),
      testShop("test-hidden", { listed: false }),
    ]);
    const ranked = async () => {
      const check = await checked();
      const shops = check.cover.shops.map(({ shop, covered }) => [shop.slug, covered]);
      const marked = check.cover.shops.filter(({ shop }) => shop.noStockYet);
      return {
        shops,
        shopsLeftOut: check.shopsLeftOut,
        marked: marked.map(({ shop }) => shop.slug),
      };
    };
    const shops = [
      ["test-downtown", 2],
      ["test-oklahoma-city", 2],
      ["test-broken-arrow", 0],
      ["test-midtown", 0],
    ];
    expect(await ranked()).toEqual({ shops, shopsLeftOut: 0, marked: ["test-broken-arrow"] });
    const arrival = { shop: "test-broken-arrow", source: "test", arrivedAt: new Date(), lines: [] };
    await writeShopStock(database.db, arrival);
    expect(await ranked()).toEqual({ shops, shopsLeftOut: 0, marked: [] });
  });

  it("ranks only the shops its stock read reached, and counts those left out", async () => {
    // Downtown's 2 lines fit and Oklahoma City's third passes 2. Midtown, between them by
    // slug, has none of these cards, so it was read and covers none.
    const check = await checked({ mostStockLines: 2 });
    expect(covering(check)).toEqual(["test-downtown 2", "test-midtown 0"]);
    expect(check.shopsLeftOut).toBe(1);
  });

  it("with exact printings, reads no listings of other printings and does not count them toward the limit", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: printingId("Lightning Bolt", "lea"), quantity: 2 },
      { shop: "test-downtown", scryfallId: printingId("Lightning Bolt", "m11"), quantity: 1 },
      { shop: "test-midtown", scryfallId: printingId("Lightning Bolt", "lea"), quantity: 3 },
      { shop: "test-oklahoma-city", scryfallId: printingId("Lightning Bolt", "m11"), quantity: 1 },
    ]);
    const exactBolt = deckOf([
      {
        section: "main",
        quantity: 1,
        name: "Lightning Bolt",
        scryfallId: printingId("Lightning Bolt", "m11"),
      },
    ]);
    // Only the two m11 listings count; the lea listings are never read, so mostStockLines: 2
    // reaches every counted shop with zero left out.
    const check = await checked({ mode: "exact", mostStockLines: 2 }, database.db, exactBolt);
    expect(check.shopsLeftOut).toBe(0);
    expect(covering(check)).toEqual(["test-downtown 1", "test-oklahoma-city 1", "test-midtown 0"]);
  });

  it("with exact printings, stops at the limit, skips what isn't in stock or listed, and reads nothing for a name alone", async () => {
    const exact = (list: DeckList, mostStockLines?: number) =>
      checked(
        { mode: "exact", ...(mostStockLines === undefined ? {} : { mostStockLines }) },
        database.db,
        list,
      );
    // Downtown's Shock fits and Oklahoma City's passes 1. The unlisted shop's Shock is no line.
    const cut = await exact(deckOf([twoShock, bolt]), 1);
    expect(covering(cut)).toEqual(["test-downtown 1", "test-midtown 0"]);
    expect(cut.shopsLeftOut).toBe(1);
    expect(cut.cover.exactShortfall).toBe(1);

    // An entry that names no printing asks for no listing, so no limit leaves a shop out.
    const nameAlone = await exact(deckOf([bolt]), 0);
    expect(covering(nameAlone)).toEqual([
      "test-downtown 0",
      "test-midtown 0",
      "test-oklahoma-city 0",
    ]);
    expect(nameAlone.shopsLeftOut).toBe(0);

    await loadStock(database, [
      { shop: "test-downtown", scryfallId: printingId("Shock"), quantity: null, inStock: false },
    ]);
    const soldOut = await exact(deckOf([twoShock]), 1);
    expect(covering(soldOut)).toEqual([
      "test-oklahoma-city 2",
      "test-downtown 0",
      "test-midtown 0",
    ]);
    expect(soldOut.shopsLeftOut).toBe(0);
  });

  it("runs inside the caller's transaction, leaving its timeout in place", async () => {
    await database.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '9s'`);
      const check = await checked({}, tx);
      expect(covering(check)).toEqual([
        "test-downtown 2",
        "test-oklahoma-city 2",
        "test-midtown 0",
      ]);
      const [setting] = await rows<{ timeout: string }>(
        tx,
        sql`SELECT current_setting('statement_timeout') AS timeout`,
      );
      expect(setting).toEqual({ timeout: "9s" });
      // With no card found, every counted shop is ranked covering none.
      const none = await checked({}, tx, deckOf([notACard]));
      expect(none.cover.shops.map(({ covered }) => covered)).toEqual([0, 0, 0]);
    });
  });

  it("is refused past its time limit", async () => {
    expect(await checkDeck(database.db, deck, { timeLimitMs: 0 })).toEqual({
      ok: false,
      refusal: "timed-out",
    });
  });

  it("looks each different line up once, however often a paste repeats it", async () => {
    const repeated = pasted(
      Array.from({ length: 500 }, () => "1 Shock\n1 Lightning Bolt").join("\n"),
    );
    const merged = pasted("500 Shock\n500 Lightning Bolt");
    expect(repeated.entries).toHaveLength(1_000);

    const one = await checked({}, database.db, merged);
    const many = await checked({}, database.db, repeated);
    expect(many.entries.map(({ card }) => card)).toEqual(
      Array.from({ length: 500 }, () => one.entries.map(({ card }) => card)).flat(),
    );
    const copiesCovered = ({ cover }: typeof one) =>
      cover.shops.map(({ shop, covered, needs }) => [
        shop.slug,
        covered,
        needs.flatMap(({ lines }) => lines).reduce((sum, { copies }) => sum + copies, 0),
      ]);
    expect(copiesCovered(many)).toEqual(copiesCovered(one));
    expect(many.cover.exactShortfall).toBe(one.cover.exactShortfall);
    expect(many.shopsLeftOut).toBe(one.shopsLeftOut);

    // The 1,000 lines are 2 lookups, each reading card printings as often as the 2 lines do.
    const manyWork = await lookupWork(repeated);
    expect(manyWork.lookups).toBe(2);
    expect(manyWork).toEqual(await lookupWork(merged));
  });

  it("reads a name's printings once, however many set codes a paste writes it under", async () => {
    const flavored = editedLine(searchLine("Shock"), 361, { flavor_name: "Sudden Jolt" });
    await loadPrintings(database, [flavored]);
    const codes = Array.from({ length: 300 }, (_, n) => `q${n.toString(36).padStart(2, "0")}`);
    // By its name, by a flavour name and by Arena's name for a rebalanced card.
    for (const name of ["Shock", "Sudden Jolt", "A-Shock"]) {
      const { entries } = await checked(
        {},
        database.db,
        pasted(codes.map((code) => `1 ${name} (${code})`).join("\n")),
      );
      expect(entries.map(({ entry, card }) => [entry.setCode, card.found])).toEqual(
        codes.map((code) => [code, "card"]),
      );
      const many = await lookupWork(deckOf(entries.map(({ entry }) => entry)));
      const one = await lookupWork(pasted(`1 ${name} (${codes[0]})`));
      expect(many.lookups).toBe(codes.length);
      expect(many.printingReads, name).toBe(one.printingReads);
    }
    // One found by its set and number reads none by name.
    expect((await lookupWork(pasted("1 Shock (M21) 159"))).printingReads).toBe(1);
  });

  it("checks short non-Latin flavour names in one pass instead of scanning per entry", async () => {
    const japaneseFlavor = editedLine(searchLine("Shock"), 360, {
      flavor_name: "国士無双",
      set: "rfin",
      collector_number: "J1",
    });
    await loadPrintings(database, [japaneseFlavor]);
    const shortMisses = [
      "ぶどう弾",
      "稲妻",
      "対抗呪文",
      "太陽の指輪",
      "渦まく知識",
      "剣を鍬に",
      "暗黒の儀式",
      "思案",
      "定業",
      "意志の力",
      "Молния",
      "Контрзаклинание",
      "Кольцо Солнца",
      "Пустошь",
      "Шок",
    ];
    const oneShort = pasted("1 Lightning Bolt\n1 ぶどう弾\n");
    const manyShort = pasted(
      ["1 Lightning Bolt", "1 国士無双", ...shortMisses.map((name) => `1 ${name}`)].join("\n"),
    );

    const check = await checked({}, database.db, manyShort);
    expect(check.entries.slice(0, 3).map(({ entry, card }) => [entry.name, card.found])).toEqual([
      ["Lightning Bolt", "card"],
      ["国士無双", "card"],
      ["ぶどう弾", "none"],
    ]);
    expect(check.entries.slice(2).every(({ card }) => card.found === "none")).toBe(true);

    // Adding 15 short names adds their by-name lookups and one hit read, not a flavour
    // scan per miss.
    const oneWork = await lookupWork(oneShort);
    const manyWork = await lookupWork(manyShort);
    expect(manyWork.lookups).toBe(shortMisses.length + 2);
    expect(manyWork.printingReads - oneWork.printingReads).toBeLessThanOrEqual(
      shortMisses.length + 2,
    );
  });

  // "the★" and "the☆" are different names with the same three letters, which many flavour
  // names hold.
  it("reads longer flavour names once, however many names could be part of one", async () => {
    const flavored = editedLine(searchLine("Shock"), 361, { flavor_name: "The Storm" });
    await loadPrintings(database, [flavored]);
    const names = (count: number) =>
      Array.from({ length: count }, (_, n) => `1 the${String.fromCodePoint(0x4e00 + n)}`);
    const many = pasted([...names(20), "1 The Storm"].join("\n"));
    const { entries } = await checked({}, database.db, many);
    expect(entries.map(({ card }) => card.found)).toEqual([...names(20).map(() => "none"), "card"]);

    // Each name more is looked for once among card names, and flavour names aren't read again.
    const oneWork = await lookupWork(pasted(names(1).join("\n")));
    const manyWork = await lookupWork(pasted(names(20).join("\n")));
    expect(manyWork.printingReads - oneWork.printingReads).toBeLessThanOrEqual(19);
  });

  it.each(["Lightning Bolt", "A-Lightning Bolt"])(
    "takes the printings of %s once, however many sets a paste writes it with",
    async (name) => {
      const inSets = (count: number) =>
        pasted(Array.from({ length: count }, (_, n) => `1 ${name} (zz${n}) 1`).join("\n"));
      const { entries } = await checked({}, database.db, inSets(20));
      expect(entries.map(({ card }) => card.found)).toEqual(entries.map(() => "card"));

      const twoWork = await lookupWork(inSets(2));
      const manyWork = await lookupWork(inSets(20));
      expect(twoWork.printingsTaken).toBeGreaterThan(0);
      expect(manyWork.printingsTaken).toBe(twoWork.printingsTaken);
    },
  );
});

describe("basic lands in a deck check", () => {
  type Card = { id: string; name: string; oracle_id: string; card_faces: object[] };
  const read = (line: string) => JSON.parse(line) as Card;
  const lineNamed = (name: string) =>
    [...setsLines, ...lookLines, ...pictureLines, ...defaultLines, ...layoutLines].find(
      (line) => read(line).name === name,
    )!;
  const NAMES = ["Plains", "Island", "Swamp", "Mountain", "Forest"];
  const forest = lineNamed("Forest");
  const reversible = lineNamed("Mechtitan // Mechtitan");
  const [SNOW, WASTES, REVERSIBLE] = [syntheticId(601), syntheticId(602), syntheticId(603)];
  const lands = [
    ...NAMES.map(lineNamed),
    editedLine(forest, 601, {
      name: "Snow-Covered Forest",
      oracle_id: "5f0d3be8-e63e-4ade-ae58-6b0c14f2ce6d",
    }),
    editedLine(forest, 602, { name: "Wastes", oracle_id: "05d24b0c-904a-46b6-b42a-96a4d91a0dd4" }),
    // Both sides are Forest, as rex 25's are, so the printing's name is "Forest // Forest".
    editedLine(reversible, 603, {
      name: "Forest // Forest",
      card_faces: read(reversible).card_faces.map((face) => ({
        ...face,
        name: "Forest",
        oracle_id: read(forest).oracle_id,
      })),
    }),
  ];
  const everyLandAt = (shop: string) =>
    lands.map((line) => ({ shop, scryfallId: read(line).id, quantity: 20 }));

  beforeEach(() => loadPrintings(database, lands));

  const list = `2 Shock
12 Forest
1 Forest (ZEN) 246
1 Forest // Forest (SLD) s603
8 Island
1 Plains
1 Swamp
1 Mountain`;

  it.each(["any", "exact"] as const)(
    "ranks two shops that differ only in basic lands as equals, with %s printings",
    async (mode) => {
      const shock = { scryfallId: printingId("Shock"), quantity: 2 };
      await loadStock(database, [
        { shop: "test-downtown", ...shock },
        { shop: "test-midtown", ...shock },
        ...everyLandAt("test-midtown"),
      ]);
      const deck = pasted(list.replace("2 Shock", "2 Shock (M21) 159"));
      const check = await checked({ mode, area: testArea }, database.db, deck);
      const shops = check.cover.shops.map(({ shop, needs: _needs, ...cover }) => [
        shop.slug,
        cover,
      ]);
      const same = {
        covered: 2,
        mayHaveMore: false,
        pricedSubtotalCents: 200n,
        unpricedCopies: 0,
      };
      // The nearer shop goes first, as for any tie.
      expect(shops).toEqual([
        ["test-downtown", same],
        ["test-midtown", same],
      ]);
      expect(check.cover.exactShortfall).toBe(0);
      expect(check.entries.map(({ entry }) => entry.name)).toEqual(["Shock"]);
      expect(
        check.basicLands.map(({ entry, card }) => [
          entry.quantity,
          card.found === "card" && card.name,
        ]),
      ).toEqual([
        [12, "Forest"],
        [1, "Forest"],
        [1, "Forest // Forest"],
        [8, "Island"],
        [1, "Plains"],
        [1, "Swamp"],
        [1, "Mountain"],
      ]);
    },
  );

  it("counts snow-covered basics and Wastes", async () => {
    await loadStock(database, everyLandAt("test-midtown"));
    const deck = pasted("3 Snow-Covered Forest\n2 Wastes\n4 Forest");
    const check = await checked({}, database.db, deck);
    expect(covering(check)[0]).toBe("test-midtown 5");
    const taken = check.cover.shops[0]!.needs.flatMap(({ lines }) => lines);
    expect(taken.map(({ scryfallId, copies }) => [scryfallId, copies])).toEqual([
      [SNOW, 3],
      [WASTES, 2],
    ]);
  });

  it("reads no basic land listing, so none uses up the most it reads", async () => {
    await loadStock(database, everyLandAt("test-downtown"));
    await loadStock(database, [
      { shop: "test-midtown", scryfallId: printingId("Shock"), quantity: 2 },
    ]);
    const check = await checked({ mostStockLines: 2 }, database.db, pasted(list));
    expect(check.shopsLeftOut).toBe(0);
    expect(covering(check)[0]).toBe("test-midtown 2");
  });

  it("compares no shop on a list of basic lands alone", async () => {
    await loadStock(database, everyLandAt("test-midtown"));
    const deck = pasted("24 Forest\n1 Forest // Forest (SLD) s603");
    const check = await checked({}, database.db, deck);
    expect(check.entries).toEqual([]);
    expect(check.basicLands.map(({ card }) => card)).toMatchObject([
      { found: "card", by: "name", printing: null },
      { found: "card", by: "set-and-number", printing: { scryfallId: REVERSIBLE } },
    ]);
    expect(check.cover.shops.map(({ covered, needs }) => [covered, needs])).toEqual([
      [0, []],
      [0, []],
      [0, []],
    ]);
  });
});

// An advisory lock the check's statement that reads stock lines takes once it has its
// snapshot, before reading anything: holding it holds that statement there.
const GATE = 788_127;

// The database as a check reaches it, its statement that reads stock lines waiting at GATE.
function gatedAtStockRead(db: Db): Db {
  const dialect = new PgDialect();
  const gating = (target: Db): Db =>
    new Proxy(target, {
      get(on, key, receiver) {
        if (key === "transaction") {
          return (work: (tx: Db) => Promise<unknown>, config?: PgTransactionConfig) =>
            on.transaction((tx) => work(gating(tx)), config);
        }
        if (key === "select") {
          return (fields: Record<string, SQL>) => ({
            from(source: SQL) {
              const query = on.select(fields).from(source);
              if (!dialect.sqlToQuery(source).sql.includes('"stock_line"')) return query;
              return query.where(sql`(SELECT pg_advisory_xact_lock(${GATE}::bigint)) IS NOT NULL`);
            },
          });
        }
        return Reflect.get(on, key, receiver);
      },
    });
  return gating(db);
}

describe.runIf(hasRealPostgres)("checking a deck while a shop and its stock arrive", () => {
  let other: Sql;
  const oneShock = deckOf([{ ...twoShock, quantity: 1 }]);

  // Lists the shop and stocks one Shock there, in one commit.
  const deliver = (db: Db, slug: string) =>
    db.transaction(async (tx) => {
      await loadShops(tx, [testShop(slug)]);
      await writeShopStock(tx, {
        shop: slug,
        source: "test",
        arrivedAt: new Date(),
        lines: [
          {
            scryfallId: printingId("Shock"),
            finish: "nonfoil",
            condition: "near_mint",
            lang: "en",
            quantity: 1,
            shopPrice: "1.00",
          },
        ],
      });
    });

  // Waits, from another session, for the check's stock read to wait for GATE.
  async function waitingAtGate(db: Db, checking: Promise<DeckCheck>) {
    let ended = false;
    void checking.then(
      () => (ended = true),
      () => (ended = true),
    );
    for (;;) {
      const [lock] = await rows<{ waiting: boolean }>(
        db,
        sql`SELECT EXISTS (
          SELECT FROM pg_locks
          WHERE locktype = 'advisory' AND NOT granted AND objid::bigint = ${GATE}
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
        ) AS waiting`,
      );
      if (lock!.waiting) return;
      if (ended) {
        const check = JSON.stringify(await checking);
        throw new Error(`the check ended before its stock read reached the gate: ${check}`);
      }
      await delay(10);
    }
  }

  // Checks the deck on `db` while a second session holds GATE: once the check's stock read
  // waits there, the session lists test-new with one Shock and commits, `holdMs` later.
  async function checkWhileDelivering(db: Db, options: DeckCheckOptions = {}, holdMs = 0) {
    let checking!: Promise<DeckCheck>;
    await drizzle({ client: other }).transaction(async (holder) => {
      await holder.execute(sql`SELECT pg_advisory_xact_lock(${GATE}::bigint)`);
      checking = checkDeck(gatedAtStockRead(db), oneShock, options);
      await waitingAtGate(holder, checking);
      await deliver(holder, "test-new");
      await delay(holdMs);
    });
    return checking;
  }

  // The copies the shop covers, or undefined when the check didn't rank it.
  const covers = (check: DeckCheck, slug: string) => {
    if (!check.ok) throw new Error(check.refusal);
    return check.cover.shops.find(({ shop }) => shop.slug === slug)?.covered;
  };

  beforeAll(() => {
    other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  });

  afterAll(async () => {
    await other.end();
  });

  for (const mode of ["any", "exact"] as const) {
    it(`never ranks a shop without the stock that arrived with it, with ${mode} printings`, async () => {
      const racing = await checkWhileDelivering(database.db, { mode });
      expect(covers(racing, "test-new")).toBeOneOf([undefined, 1]);
      expect(covers(await checkDeck(database.db, oneShock, { mode }), "test-new")).toBe(1);
    });
  }

  const rollBack = new Error("rolls back the caller's transaction");
  for (const isolationLevel of ["read committed", "repeatable read"] as const) {
    it(`in the caller's ${isolationLevel} transaction, ranks its own writes, never half a delivery`, async () => {
      const settings = sql`SELECT current_setting('statement_timeout') AS timeout,
        current_setting('lock_timeout') AS lock`;
      let racing!: DeckCheck;
      let before: unknown;
      let after: unknown;
      const caller = database.db.transaction(
        async (tx) => {
          await tx.execute(sql`SET LOCAL statement_timeout = '9s'`);
          await tx.execute(sql`SET LOCAL lock_timeout = '4s'`);
          await rows(tx, sql`SELECT count(*) FROM shop`);
          await deliver(tx, "test-own");
          before = await rows(tx, settings);
          racing = await checkWhileDelivering(tx);
          after = await rows(tx, settings);
          throw rollBack;
        },
        { isolationLevel },
      );
      await expect(caller).rejects.toBe(rollBack);
      expect(covers(racing, "test-own")).toBe(1);
      expect(covers(racing, "test-new")).toBeOneOf([undefined, 1]);
      expect(after).toEqual(before);
      const next = await checkDeck(database.db, oneShock);
      expect(covers(next, "test-own")).toBeUndefined();
      expect(covers(next, "test-new")).toBe(1);
    });
  }

  it("aborts immediately when given an already-aborted signal without querying Postgres", async () => {
    const cancel = new AbortController();
    cancel.abort();
    const reads = vi.spyOn(database.db, "transaction");
    try {
      await expect(checkDeck(database.db, oneShock, { signal: cancel.signal })).rejects.toThrow(
        "The request was aborted",
      );
      expect(reads).not.toHaveBeenCalled();
    } finally {
      reads.mockRestore();
    }
  });
});

describe("npm run deck", { timeout: 30_000 }, () => {
  // Runs in this process on the test database, with `input` as standard input.
  const deckPrints = async (args: string[], input: string) => {
    let out = "";
    await runDeckCommand(args, {
      withDb: (work) => work(database.db),
      readStdin: async () => input,
      print: (text) => (out += `${text}\n`),
    });
    return out.trim().split("\n");
  };

  it("says of a shop with no stock arrival that we do not have its stock yet, not that it covers none", async () => {
    await loadShops(database.db, [testShop("test-broken-arrow")]);
    const shopLines = async () => {
      const printed = await deckPrints(["--paste", "-"], "2 Shock\n1 Lightning Bolt\n");
      return printed.slice(printed.indexOf("Shops, most copies covered first:") + 1);
    };
    const covering = [
      "  test-downtown: 2 of 3 copies, $2.00",
      "    short: 1 of 2 Shock",
      "  test-oklahoma-city: 2 of 3 copies, $2.00",
      "    short: 1 Lightning Bolt",
    ];
    expect(await shopLines()).toEqual([
      ...covering,
      "  test-broken-arrow: we do not have its stock yet",
      "  1 more counted shop covers none",
    ]);
    const arrival = { shop: "test-broken-arrow", source: "test", arrivedAt: new Date(), lines: [] };
    await writeShopStock(database.db, arrival);
    expect(await shopLines()).toEqual([...covering, "  2 more counted shops cover none"]);
  });

  it("lists basic lands apart from the entries it counts", async () => {
    const forest = pictureLines.find((line) => JSON.parse(line).name === "Forest")!;
    await loadPrintings(database, [forest]);
    const printed = await deckPrints(["--paste", "-"], "2 Shock\n12 Forest\n1 Forest (ZEN) 246\n");
    expect(printed).toEqual([
      "Counted: 2 copies in 1 entry",
      "main: 2 copies in 1 entry",
      "  2 Shock: by name",
      "Basic lands, never counted: 13 copies in 2 entries",
      "  12 Forest: by name",
      `  1 Forest (ZEN 246): by set and number, as zen 246 ${JSON.parse(forest).id}`,
      "Found: 2 of 2 copies",
      "Any printing counts, cheapest copies first.",
      "Shops, most copies covered first:",
      "  test-oklahoma-city: 2 of 2 copies, $2.00",
      "  test-downtown: 1 of 2 copies, $1.00",
      "    short: 1 of 2 Shock",
      "  1 more counted shop covers none",
    ]);
  });

  it("compares no shops on a list of basic lands alone", async () => {
    const forest = pictureLines.find((line) => JSON.parse(line).name === "Forest")!;
    await loadPrintings(database, [forest]);
    expect(await deckPrints(["--paste", "-"], "12 Forest\n")).toEqual([
      "Counted: 0 copies in 0 entries",
      "Basic lands, never counted: 12 copies in 1 entry",
      "  12 Forest: by name",
      "No cards to compare shops on.",
    ]);
  });

  it("prints each shop's subtotal to the cent, past what a number holds", async () => {
    // 903 entries of 999 copies, all at downtown's $99,999,999.99, the most a stock
    // line's shop price holds.
    const shock = printingId("Shock");
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: shock, quantity: 903 * 999, shopPrice: "99999999.99" },
      { shop: "test-oklahoma-city", scryfallId: shock, quantity: 3, shopPrice: "1.35" },
      {
        shop: "test-oklahoma-city",
        scryfallId: shock,
        finish: "foil",
        quantity: 2,
        shopPrice: null,
      },
      { shop: "test-midtown", scryfallId: shock, quantity: 1, shopPrice: null },
    ]);
    const paste = Array.from({ length: 903 }, () => "999 Shock").join("\n");
    const printed = await deckPrints(["--paste", "-"], paste);
    // Each shop's line, without the entries it is short of.
    expect(printed.filter((line) => line.startsWith("  test-"))).toEqual([
      "  test-downtown: 902097 of 902097 copies, $90209699990979.03",
      "  test-oklahoma-city: 5 of 902097 copies, $4.05, 2 copies with no shop price",
      "  test-midtown: 1 of 902097 copies, 1 copy with no shop price",
    ]);
  });
});

describe("npm run deck --link", () => {
  let standIn: MoxfieldStandIn;
  beforeAll(async () => {
    standIn = await startMoxfieldStandIn();
  });
  afterAll(() => standIn.close());
  beforeEach(() => {
    resetMoxfieldGate();
    vi.stubEnv("MOXFIELD_USER_AGENT", "LocalCardboardTest/1.0");
    standIn.asked.length = 0;
    standIn.answer(
      200,
      moxfieldDeck([
        { quantity: 2, name: "Shock", scryfallId: printingId("Shock") },
        { quantity: 1, name: "Lightning Bolt", scryfallId: printingId("Lightning Bolt", "m11") },
      ]),
    );
  });
  afterEach(() => {
    resetMoxfieldGate();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const deck = async (args: string[], input = "") => {
    let connects = 0;
    let out = "";
    const lines = () => out.trim().split("\n");
    try {
      await runDeckCommand(args, {
        withDb: <T>(work: (db: Db) => Promise<T>) => {
          connects += 1;
          return work(database.db);
        },
        readStdin: async () => input,
        print: (text) => (out += `${text}\n`),
        endpoint: standIn.endpoint,
      });
      return { connects, out: lines(), error: "" };
    } catch (error) {
      return { connects, out: lines(), error: errorMessage(error) };
    }
  };
  const shopsOf = (out: string[]) => out.slice(out.indexOf("Shops, most copies covered first:"));

  it("checks the deck its Moxfield link names, with the shops its list gets", async () => {
    const linked = await deck(["--link", DECK_LINK]);
    expect(standIn.asked).toEqual([`/v3/decks/all/${DECK_ID}`]);
    expect(linked).toMatchObject({ connects: 1, error: "" });
    expect(linked.out[0]).toBe("Fixture Test Deck (commander, unlisted)");
    expect(linked.out).toContain("Found: 3 of 3 copies");
    const listed = await deck(["--paste", "-"], "2 Shock\n1 Lightning Bolt\n");
    expect(shopsOf(linked.out)).toEqual(shopsOf(listed.out));
    expect(shopsOf(linked.out)).toContain("  test-downtown: 2 of 3 copies, $2.00");
  });

  it("with --parse-only, prints the deck it read from the link", async () => {
    expect(await deck(["--link", DECK_LINK, "--parse-only"])).toEqual({
      connects: 1,
      out: [
        "Fixture Test Deck (commander, unlisted)",
        "Counted: 3 copies in 2 entries",
        "main: 3 copies in 2 entries",
        "  2 Shock",
        "  1 Lightning Bolt",
      ],
      error: "",
    });
  });

  it("refuses --link beside --saved or --paste, and no deck at all, before connecting", async () => {
    const twoDecks = "--saved, --paste and --link each name a deck to read: give one";
    for (const other of [
      ["--saved", "deck.json"],
      ["--paste", "-"],
    ]) {
      expect(await deck(["--link", DECK_LINK, ...other])).toEqual({
        connects: 0,
        out: [""],
        error: twoDecks,
      });
    }
    expect(await deck([])).toEqual({
      connects: 0,
      out: [""],
      error: "--saved, --paste or --link names the deck to read",
    });
    expect(standIn.asked).toEqual([]);
  });

  it("prints getMoxfieldDeck's reason for a link it can't read", async () => {
    expect(await deck(["--link", "https://example.com/decks/x"])).toMatchObject({
      out: [""],
      error: "That is not a Moxfield deck's address, such as moxfield.com/decks/…",
    });
    expect(standIn.asked).toEqual([]);
    standIn.answer(404, { status: 404, title: "Not Found" });
    expect(await deck(["--link", DECK_LINK])).toMatchObject({
      out: [""],
      error:
        "Moxfield has no public or unlisted deck at that address. If the deck is private, paste its deck list instead",
    });
    expect(standIn.asked).toEqual([`/v3/decks/all/${DECK_ID}`]);
  });

  it("tells why it stopped at once, then stores the pause before it closes its connection", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    standIn.answer(429, {});
    let down = true;
    const update: Db["update"] = (table) => {
      if (down) throw new Error("connection lost");
      return database.db.update(table);
    };
    const db = Object.create(database.db, { update: { value: update } }) as Db;
    const paused = () =>
      database.rows(sql`SELECT blocked_until > clock_timestamp() AS paused FROM moxfield_pace`);
    let closed = false;
    let close = () => {};
    const closing = new Promise<void>((resolve) => (close = resolve));
    const command = runDeckCommand(["--link", DECK_LINK], {
      withDb: async (work) => {
        try {
          return await work(db);
        } finally {
          closed = true;
          close();
        }
      },
      readStdin: async () => "",
      print: () => {},
      endpoint: standIn.endpoint,
    });
    await expect(command).rejects.toThrow("Moxfield asked us to stop for a while");
    expect(await paused()).toEqual([{ paused: null }]);
    expect(closed).toBe(false);
    down = false;
    await closing;
    expect(await paused()).toEqual([{ paused: true }]);
    await database.rows(sql`TRUNCATE moxfield_pace`);
  });
});

describe("npm run deck --lines", () => {
  it("lists under each shop the stock lines it took for each entry, cheapest first", async () => {
    const arrived = await loadStock(database, [
      {
        shop: "test-downtown",
        scryfallId: printingId("Lightning Bolt", "lea"),
        quantity: 3,
        shopPrice: null,
        condition: "lightly_played",
      },
      {
        shop: "test-downtown",
        scryfallId: printingId("Lightning Bolt", "m11"),
        quantity: 2,
        shopPrice: "0.50",
      },
      {
        shop: "test-downtown",
        scryfallId: printingId("Lightning Bolt", "m11"),
        finish: "foil",
        lang: "ja",
        shopPrice: "2.25",
      },
    ]);
    const print = async (args: string[]) => {
      let out = "";
      await runDeckCommand(["--paste", "-", ...args], {
        withDb: (work) => work(database.db),
        readStdin: async () => "4 Lightning Bolt\n",
        print: (text) => (out += text),
      });
      return out.split("\n");
    };
    const printed = await print(["--lines"]);
    const updated = `last updated ${arrived.toISOString()}`;
    expect(printed.slice(printed.indexOf("Shops, most copies covered first:") + 1)).toEqual([
      "  test-downtown: 4 of 4 copies, $3.25, 1 copy with no shop price",
      "    4 Lightning Bolt",
      `      2 of m11 149, nonfoil, near_mint, en, $0.50 each, ${updated}`,
      `      1 of m11 149, foil, near_mint, ja, $2.25 each, ${updated}`,
      `      1 of lea 161, nonfoil, lightly_played, en, no shop price, ${updated}`,
      "  2 more counted shops cover none",
    ]);
    const listed = (line: string) => line.startsWith("    4 ") || line.startsWith("      ");
    expect(await print([])).toEqual(printed.filter((line) => !listed(line)));
  });
});

describe("npm run deck with made-up stock", () => {
  it("marks each shop that has some and each made-up line, and nothing else", async () => {
    const arrivedAt = new Date(stockArrived.getTime() + 1);
    const madeUpShock = {
      scryfallId: printingId("Shock"),
      finish: "nonfoil",
      condition: "near_mint",
      lang: "en",
      quantity: 1,
      shopPrice: "0.35",
    } as const;
    // Downtown keeps its other line, from another source.
    for (const shop of ["test-downtown", "test-midtown"]) {
      await writeShopStock(database.db, {
        shop,
        source: "made-up",
        arrivedAt,
        lines: [madeUpShock],
      });
    }
    let out = "";
    await runDeckCommand(["--paste", "-", "--lines"], {
      withDb: (work) => work(database.db),
      readStdin: async () => "1 Shock\n1 Lightning Bolt (M11) 149\n",
      print: (text) => (out += text),
    });
    const printed = out.split("\n");
    const madeUpLine = `      1 of m21 159, nonfoil, near_mint, en, $0.35 each, last updated ${arrivedAt.toISOString()}, made-up stock`;
    const otherLine = (printing: string) =>
      `      1 of ${printing}, nonfoil, near_mint, en, $1.00 each, last updated ${stockArrived.toISOString()}`;
    expect(printed.slice(printed.indexOf("Shops, most copies covered first:") + 1)).toEqual([
      "  test-downtown: 2 of 2 copies, $1.35, includes made-up stock",
      "    1 Shock",
      madeUpLine,
      "    1 Lightning Bolt (M11 149)",
      otherLine("m11 149"),
      "  test-midtown: 1 of 2 copies, $0.35, includes made-up stock",
      "    short: 1 Lightning Bolt (M11 149)",
      "    1 Shock",
      madeUpLine,
      "  test-oklahoma-city: 1 of 2 copies, $1.00",
      "    short: 1 Lightning Bolt (M11 149)",
      "    1 Shock",
      otherLine("m21 159"),
    ]);
  });
});

describe("npm run deck on a saved deck's collector number", { timeout: 30_000 }, () => {
  const folder = mkdtempSync(join(tmpdir(), "deck-saved-"));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  // The test deck with its first printing's collector number replaced, saved to a file.
  const savedWithNumber = (cn: string) => {
    const deck = JSON.parse(readFileSync("test/fixtures/moxfield-deck.json", "utf8"));
    deck.boards.mainboard.cards.EbPg6.printingData[0].card.cn = cn;
    const file = join(folder, `${cn.codePointAt(0)}.json`);
    writeFileSync(file, JSON.stringify(deck));
    return file;
  };

  // Runs in this process on the test database, counting each time it connects.
  const deckCommand = async (args: string[]) => {
    let connects = 0;
    let out = "";
    try {
      await runDeckCommand(args, {
        withDb: <T>(work: (db: Db) => Promise<T>) => {
          connects += 1;
          return work(database.db);
        },
        readStdin: async () => "",
        print: (text) => (out += text),
      });
      return { connects, out, error: "" };
    } catch (error) {
      return { connects, out, error: errorMessage(error) };
    }
  };

  it("refuses an unpaired surrogate with or without --parse-only, before any lookup", async () => {
    const refused = {
      connects: 0,
      out: "",
      error:
        "Moxfield's deck is not in the shape we read: entries.0.collectorNumber: holds an unpaired surrogate",
    };
    for (const half of ["\ud800", "\udc00"]) {
      const file = savedWithNumber(half);
      expect(await deckCommand(["--saved", file, "--parse-only"])).toEqual(refused);
      expect(await deckCommand(["--saved", file])).toEqual(refused);
    }
  });

  it("looks a pair up as any other collector number", async () => {
    const asSaved = await deckCommand(["--saved", savedWithNumber("309")]);
    const paired = await deckCommand(["--saved", savedWithNumber("\u{1d7d9}")]);
    expect(paired).toEqual({
      ...asSaved,
      out: asSaved.out.replace("(m21 309)", "(m21 \u{1d7d9})"),
    });
    expect(paired).toMatchObject({ connects: 1, error: "" });
  });
});

describe("per-shop SQL pruning in deck checks", () => {
  const m11Line = searchLine("Lightning Bolt", "m11");
  const m11 = printingId("Lightning Bolt", "m11");
  const lea = printingId("Lightning Bolt", "lea");
  const extraBolt = (n: number, set: string) =>
    editedLine(m11Line, n, { set, collector_number: `${n}` });
  const idOf = (line: string) => (JSON.parse(line) as { id: string }).id;

  it("keeps every listing in the cutoff price tier for named-printing ties, and prunes costlier tiers before the line cap", async () => {
    const zz1Line = extraBolt(701, "zz1");
    const zz2Line = extraBolt(702, "zz2");
    const zz3Line = extraBolt(703, "zz3");
    const [zz1, zz2, zz3] = [zz1Line, zz2Line, zz3Line].map(idOf) as [string, string, string];
    await loadPrintings(database, [zz1Line, zz2Line, zz3Line]);
    await loadStock(database, [
      // Cheaper tier (1 copy), cutoff tier tie ($1.00: lea + m11), and costlier tiers pruned in SQL.
      { shop: "test-downtown", scryfallId: zz1, quantity: 1, shopPrice: "0.50" },
      { shop: "test-downtown", scryfallId: lea, quantity: 1, shopPrice: "1.00" },
      { shop: "test-downtown", scryfallId: m11, quantity: 1, shopPrice: "1.00" },
      { shop: "test-downtown", scryfallId: zz2, quantity: 4, shopPrice: "5.00" },
      { shop: "test-downtown", scryfallId: zz3, quantity: 4, shopPrice: "6.00" },
      { shop: "test-oklahoma-city", scryfallId: lea, quantity: 2, shopPrice: "2.00" },
    ]);

    // 3 kept lines at test-downtown (zz1, lea, m11) + 1 at test-oklahoma-city = 4 lines total.
    // Without pruning, test-downtown's 5 lines alone would exceed mostStockLines: 4 and drop OKC.
    const check = await checked(
      { mode: "any", mostStockLines: 4 },
      database.db,
      pasted("2 Lightning Bolt (M11) 149"),
    );
    expect(check.shopsLeftOut).toBe(0);
    const downtown = check.cover.shops.find(({ shop }) => shop.slug === "test-downtown")!;
    expect(downtown).toMatchObject({
      covered: 2,
      mayHaveMore: false,
      pricedSubtotalCents: 150n,
      unpricedCopies: 0,
    });
    expect(downtown.needs[0]).toMatchObject({
      covered: 2,
      hasExactPrinting: true,
    });
    expect(downtown.needs[0]!.lines.map(({ scryfallId, copies }) => [scryfallId, copies])).toEqual([
      [zz1, 1],
      [m11, 1],
    ]);
    const okc = check.cover.shops.find(({ shop }) => shop.slug === "test-oklahoma-city")!;
    expect(okc).toMatchObject({ covered: 2, pricedSubtotalCents: 400n });
  });

  it("keeps a costlier requested printing in any mode so hasExactPrinting stays true", async () => {
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: lea, quantity: 4, shopPrice: "0.50" },
      { shop: "test-downtown", scryfallId: m11, quantity: 1, shopPrice: "10.00" },
    ]);
    const named = await checked({ mode: "any" }, database.db, pasted("2 Lightning Bolt (M11) 149"));
    const downtownNamed = named.cover.shops.find(({ shop }) => shop.slug === "test-downtown")!;
    expect(downtownNamed).toMatchObject({ covered: 2, pricedSubtotalCents: 100n });
    expect(downtownNamed.needs[0]).toMatchObject({
      covered: 2,
      hasExactPrinting: true,
      lines: [{ scryfallId: lea, copies: 2 }],
    });

    const unnamed = await checked({ mode: "any" }, database.db, pasted("2 Lightning Bolt"));
    const downtownUnnamed = unnamed.cover.shops.find(({ shop }) => shop.slug === "test-downtown")!;
    expect(downtownUnnamed.needs[0]).toMatchObject({
      covered: 2,
      hasExactPrinting: false,
    });
  });

  it("keeps quantity-unknown and unpriced listings whenever a shop is short so mayHaveMore stays exact", async () => {
    const zz1Line = extraBolt(704, "zz1");
    const zz1 = idOf(zz1Line);
    await loadPrintings(database, [zz1Line]);
    await writeShopStock(database.db, {
      shop: "test-downtown",
      source: "test",
      arrivedAt: new Date(stockArrived.getTime() + 60_000),
      lines: [
        {
          scryfallId: lea,
          finish: "nonfoil",
          condition: "near_mint",
          lang: "en",
          quantity: 1,
          shopPrice: "1.00",
        },
        {
          scryfallId: zz1,
          finish: "nonfoil",
          condition: "near_mint",
          lang: "en",
          quantity: 1,
          shopPrice: "2.00",
        },
        {
          scryfallId: m11,
          finish: "nonfoil",
          condition: "near_mint",
          lang: "en",
          inStock: true,
          shopPrice: null,
        },
      ],
    });

    const short = await checked({ mode: "any" }, database.db, pasted("4 Lightning Bolt"));
    const downtownShort = short.cover.shops.find(({ shop }) => shop.slug === "test-downtown")!;
    expect(downtownShort).toMatchObject({
      covered: 3,
      mayHaveMore: true,
      pricedSubtotalCents: 300n,
      unpricedCopies: 1,
    });
    expect(downtownShort.needs[0]).toMatchObject({ covered: 3, mayHaveMore: true });

    const covered = await checked({ mode: "any" }, database.db, pasted("2 Lightning Bolt"));
    const downtownCovered = covered.cover.shops.find(({ shop }) => shop.slug === "test-downtown")!;
    expect(downtownCovered).toMatchObject({
      covered: 2,
      mayHaveMore: false,
      pricedSubtotalCents: 300n,
      unpricedCopies: 0,
    });
  });

  it("in exact mode, reads only requested printings and prunes costlier tiers before the line cap", async () => {
    const zz1Line = extraBolt(705, "zz1");
    const zz2Line = extraBolt(706, "zz2");
    const [zz1, zz2] = [zz1Line, zz2Line].map(idOf) as [string, string];
    await loadPrintings(database, [zz1Line, zz2Line]);
    await loadStock(database, [
      // Other printings of the same card must not consume stock-line budget in exact mode.
      { shop: "test-downtown", scryfallId: lea, quantity: 4, shopPrice: "0.25" },
      { shop: "test-downtown", scryfallId: zz1, quantity: 4, shopPrice: "0.30" },
      { shop: "test-downtown", scryfallId: zz2, quantity: 4, shopPrice: "0.40" },
      // Requested printing m11: two cheap tiers cover 2 copies; the $9.00 foil tier is pruned.
      { shop: "test-downtown", scryfallId: m11, quantity: 1, shopPrice: "1.00" },
      {
        shop: "test-downtown",
        scryfallId: m11,
        condition: "lightly_played",
        quantity: 1,
        shopPrice: "2.00",
      },
      { shop: "test-downtown", scryfallId: m11, finish: "foil", quantity: 2, shopPrice: "9.00" },
      { shop: "test-oklahoma-city", scryfallId: m11, quantity: 2, shopPrice: "1.50" },
    ]);

    // 2 kept m11 lines at test-downtown + 1 at test-oklahoma-city = 3 lines total.
    const check = await checked(
      { mode: "exact", mostStockLines: 3 },
      database.db,
      pasted("2 Lightning Bolt (M11) 149\n1 Lightning Bolt"),
    );
    expect(check.shopsLeftOut).toBe(0);
    expect(check.cover.exactShortfall).toBe(1);
    const downtown = check.cover.shops.find(({ shop }) => shop.slug === "test-downtown")!;
    expect(downtown).toMatchObject({ covered: 2, pricedSubtotalCents: 300n });
    expect(downtown.needs[0]).toMatchObject({ covered: 2, hasExactPrinting: true });
    expect(downtown.needs[1]).toMatchObject({ covered: 0, hasExactPrinting: false });
    const okc = check.cover.shops.find(({ shop }) => shop.slug === "test-oklahoma-city")!;
    expect(okc).toMatchObject({ covered: 2, pricedSubtotalCents: 300n });
  });
});
