import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { nameAsMatched } from "@/db/fold";
import type { Db } from "@/db/query";
import { cardPrinting, exactNamesOf, flavorNameOf, shop, stockLine } from "@/db/schema";
import { loadShops } from "@/db/shops";
import { cardsStockJson } from "@/db/stock";
import {
  findWrittenCards,
  readWrittenCards,
  writtenCards,
  type WrittenCard,
} from "@/db/written-cards";
import { checkDeck, type DeckCheckOptions } from "@/lib/deck/check";
import { deckAnswer } from "@/lib/deck/deck-endpoint";
import type { DeckEntry, DeckList } from "@/lib/deck/deck-list";
import { readPastedDeck } from "@/lib/deck/read-paste";
import { processPrintingLine } from "@/lib/scryfall/printings";
import { inContract } from "../contract-check";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import { testShop } from "../fixtures";
import { syntheticId } from "../scryfall-fixtures";
import {
  criteriaLines,
  defaultLines,
  editedLine,
  layoutLines,
  loadPrintings,
  loadSets,
  lookLines,
  pictureLines,
  printingId,
  searchLine,
  searchLines,
  setsLines,
  setListLines,
  testPoint,
} from "../search-fixtures";
import { fixtureLines, full, lists } from "./deck-cases";

// Runs the deck check's real SQL (src/db/written-cards.ts, src/db/stock.ts, src/db/shops.ts)
// with src/lib/deck/check.ts on every input of a small domain. A full run holds every
// printing in the test fixtures.

const dialect = new PgDialect();
const jsonLine = (line: string) =>
  JSON.parse(line) as { id: string; name: string; oracle_id: string };

const superlatorium = criteriaLines.find((line) => jsonLine(line).name === "The Superlatorium")!;
const otherSuperlatorium = editedLine(superlatorium, 302, {
  oracle_id: syntheticId(303),
  set: "zzz",
});

const BASICS = ["Plains", "Island", "Swamp", "Mountain", "Forest"];
const landLines = BASICS.map((name) =>
  [...setsLines, ...lookLines, ...pictureLines, ...defaultLines, ...layoutLines].find(
    (line) => jsonLine(line).name === name,
  )!,
);
const forest = landLines.at(-1)!;
const snowForest = editedLine(forest, 601, {
  name: "Snow-Covered Forest",
  oracle_id: "5f0d3be8-e63e-4ade-ae58-6b0c14f2ce6d",
});

// Near to far from the test point, and the other way round in a set of slugs a language's own
// order may sort apart from plain text.
const SHOPS = ["test-c", "test-b-a", "test-ba"];
const shopEntries = SHOPS.map((slug, at) =>
  testShop(slug, {
    location: { lat: testPoint.lat + at / 10, lng: testPoint.lng, source: "manual" },
  }),
);

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, shopEntries);
  await loadSets(database, setListLines);
  const known = [...searchLines, ...landLines, snowForest, superlatorium, otherSuperlatorium];
  await loadPrintings(database, full ? everyPaperPrinting(known) : known);
}, 120_000);

afterAll(async () => {
  await resetShops(database);
  await resetScryfall(database);
  await database.close();
});

// What `work` writes is undone.
async function undone(work: (tx: Db) => Promise<void>) {
  const finished = new Error("finished");
  await database.db
    .transaction(async (tx) => {
      await work(tx);
      throw finished;
    })
    .catch((error: unknown) => {
      if (error !== finished) throw error;
    });
}

const entry = (name: string, more: Partial<DeckEntry> = {}): DeckEntry => ({
  section: "main",
  quantity: 1,
  name,
  ...more,
});
const deckOf = (entries: DeckEntry[]): DeckList => ({
  source: { kind: "paste" },
  entries,
  leftOut: [],
});

async function checked(db: Db, deck: DeckList, options: DeckCheckOptions = {}) {
  const check = await checkDeck(db, deck, { timeLimitMs: 60_000, ...options });
  if (!check.ok) throw new Error(check.refusal);
  return check;
}

interface Stocked {
  slug: string;
  scryfallId: string;
  condition?: string;
  cents?: number;
}

// Straight into the table, one copy a listing, so a case costs one statement.
async function stock(db: Db, lines: Stocked[]) {
  if (lines.length === 0) return;
  const values = lines.map(
    ({ slug, scryfallId, condition = "near_mint", cents = 100 }) =>
      sql`((SELECT ${shop.id} FROM ${shop} WHERE ${shop.slug} = ${slug}), ${scryfallId}::uuid, 'nonfoil',
        ${condition}, 'en', 1, true, ${cents}::numeric / 100, 'test')`,
  );
  await db.execute(sql`INSERT INTO ${stockLine}
    (shop_id, scryfall_id, finish, condition, lang, quantity, in_stock, shop_price, source)
    VALUES ${sql.join(values, sql`, `)}`);
}

describe("the card found for each entry", () => {
  // One card found, one ambiguous and one unknown in each of the three SQL shapes.
  const SHAPES = [
    [entry("Shock"), entry("The Superlatorium"), entry("Not A Card")],
    [
      entry("Shock", { setCode: "M21", collectorNumber: "159" }),
      entry("The Superlatorium", { setCode: "abc" }),
      entry("Not A Card", { setCode: "m21", collectorNumber: "159" }),
    ],
    [entry("Shock", { scryfallId: printingId("Shock") }), entry("A-The Superlatorium"), entry("X")],
  ];

  it("is the entry's own, one for each, however lines repeat and whichever SQL shape reads them", async () => {
    const all = SHAPES.flat();
    const alone = new Map<DeckEntry, WrittenCard>();
    for (const one of all) alone.set(one, (await findWrittenCards(database.db, [one]))[0]!);
    const kinds = SHAPES.map((shape) => shape.map((one) => alone.get(one)!.found));
    expect(kinds).toEqual([
      ["card", "several", "none"],
      ["card", "several", "none"],
      ["card", "several", "none"],
    ]);
    // In a normal run, each shape's entries twice, then those of all three together.
    const decks = full
      ? [...lists(all, 3), ...SHAPES.flatMap((shape) => [...lists(shape, 4)])]
      : [...SHAPES, all].map((some) => [...some, ...some.toReversed()]);
    await undone(async (tx) => {
      // Compiling the statement would take longer than running it.
      await tx.execute(sql`SET LOCAL jit = off`);
      for (const deck of decks) {
        const found = await findWrittenCards(tx, deck);
        expect(found).toEqual(deck.map((one) => alone.get(one)));
      }
    });
    expect(decks).toHaveLength(full ? 820 + 3 * 121 : 4);
  }, 120_000);

  it("has the same card key in SQL and TypeScript for all 2,160 shapes of an answer", async () => {
    // The real CASE that picks the key for the stock read, run on made-up answers.
    const rendered = dialect.sqlToQuery(writtenCards([entry("Shock")])).sql;
    const picked = /SELECT entry\.places, (CASE[\s\S]*?\bEND) AS card_key,/.exec(rendered)?.[1];
    if (!picked || /\$\d/.test(picked)) throw new Error("the statement no longer picks a key so");
    const pickedPrinting = /AS card_key,\s*(CASE[\s\S]*?\bEND) AS printing_id,/.exec(rendered)?.[1];
    if (!pickedPrinting || /\$\d/.test(pickedPrinting)) {
      throw new Error("the statement no longer picks a printing so");
    }
    const key = (n: number) => syntheticId(n);
    const printing = (n: number) => ({
      card_key: key(n),
      name: `Card ${n}`,
      scryfall_id: key(100 + n),
      set_code: "tst",
      collector_number: String(n),
    });
    const named = (n: number) => [
      null,
      [{ cardKey: key(n), name: `Card ${n}` }],
      [
        { cardKey: key(n), name: `Card ${n}` },
        { cardKey: key(n + 1), name: `Card ${n}` },
      ],
    ];
    const booleans = [true, false];
    const byIds = [
      null,
      ...booleans.flatMap((content_warning) =>
        booleans.map((shown) => ({ ...printing(1), content_warning, shown })),
      ),
    ];
    const shapes = byIds.flatMap((by_id) =>
      [null, { card_key: key(2) }].flatMap((by_digital) =>
        [null, { name: "Shown" }].flatMap((shown_card) =>
          [null, printing(3)].flatMap((by_literal_number) =>
            [null, printing(4)].flatMap((by_number) =>
              named(10).flatMap((by_name) =>
                named(20).flatMap((by_flavor_name) =>
                  named(30).map((by_rebalanced_name) => ({
                    by_id,
                    by_digital,
                    shown_card,
                    by_literal_number,
                    by_number,
                    by_name: { cards: by_name },
                    by_flavor_name: { cards: by_flavor_name },
                    by_rebalanced_name: { cards: by_rebalanced_name },
                  })),
                ),
              ),
            ),
          ),
        ),
      ),
    );
    expect(shapes).toHaveLength(2_160);
    const columns = {
      by_id: "scryfall_id text, card_key text, content_warning boolean, shown boolean",
      by_digital: "card_key text",
      shown_card: "name text",
      by_literal_number: "scryfall_id text, card_key text",
      by_number: "scryfall_id text, card_key text",
      by_name: "cards jsonb",
      by_flavor_name: "cards jsonb",
      by_rebalanced_name: "cards jsonb",
    };
    // jsonb_to_record gives a row of nulls for a missing one, as LEFT JOIN LATERAL does.
    const joins = Object.entries(columns)
      .map(
        ([name, type]) =>
          `LEFT JOIN LATERAL jsonb_to_record(COALESCE(NULLIF(shape->'${name}', 'null'), '{}'))
            AS ${name} (${type}) ON true`,
      )
      .join("\n");
    const keys = await database.rows<{ card_key: string | null; printing_id: string | null }>(
      sql`SELECT ${sql.raw(picked)} AS card_key, ${sql.raw(pickedPrinting)} AS printing_id
        FROM jsonb_array_elements(${JSON.stringify(shapes)}::text::jsonb) WITH ORDINALITY AS each (shape, n)
        ${sql.raw(joins)} ORDER BY n`,
    );
    const text = (value: unknown) => (value === null ? null : JSON.stringify(value));
    const answers = shapes.map((shape, place) => ({
      place,
      card_key: keys[place]!.card_key,
      printing_id: keys[place]!.printing_id,
      by_id: text(shape.by_id),
      by_digital: text(shape.by_digital),
      shown_name: shape.shown_card?.name ?? null,
      by_number: text(shape.by_literal_number ?? shape.by_number),
      by_name: text(shape.by_name.cards),
      by_flavor_name: text(shape.by_flavor_name.cards),
      by_rebalanced_name: text(shape.by_rebalanced_name.cards),
    }));
    // readWrittenCards throws when its own key differs.
    const cards = readWrittenCards(JSON.stringify(answers));
    expect(cards).toHaveLength(2_160);
    const found = cards.filter((card) => card.found === "card");
    expect(found).toHaveLength(944);
    // A printing found is always one of the card found.
    const owners = new Map([1, 3, 4].map((n) => [key(100 + n), key(n)]));
    const owned = found.filter(({ printing }) => printing);
    const mixed = owned.filter(({ printing, cardKey }) => {
      return owners.get(printing!.scryfallId) !== cardKey;
    });
    expect(mixed).toEqual([]);
    expect(owned.length).toBeGreaterThan(100);
    const swapped = answers.map((row) => ({ ...row, card_key: row.card_key ? key(99) : null }));
    expect(() => readWrittenCards(JSON.stringify(swapped))).toThrow("counts as card");
  });

  it("holds the printing it names, for every printing looked up by ID and by set and number", async () => {
    const printings = await database.rows<{
      id: string;
      key: string;
      name: string;
      set: string;
      number: string;
    }>(
      sql`SELECT scryfall_id::text AS id, COALESCE(oracle_id, scryfall_id)::text AS key, name,
        set_code AS set, collector_number AS number
        FROM card_printing WHERE NOT content_warning AND missing_since IS NULL`,
    );
    expect(printings.length).toBeGreaterThan(full ? 1_000 : 25);
    for (let from = 0; from < printings.length; from += 500) {
      const batch = printings.slice(from, from + 500);
      const byId = batch.map(({ id }) => entry("Not A Card", { scryfallId: id }));
      const byNumber = batch.map(({ name, set, number }) =>
        entry(name, { setCode: set, collectorNumber: number }),
      );
      for (const deck of [byId, byNumber]) {
        const found = await findWrittenCards(database.db, deck);
        found.forEach((card, at) => {
          const { id, key } = batch[at]!;
          if (card.found !== "card" || card.cardKey !== key || card.printing?.scryfallId !== id) {
            throw new Error(`${JSON.stringify(batch[at])} was found as ${JSON.stringify(card)}`);
          }
        });
      }
    }
    // With one copy of each at one price, every entry takes its own printing from its card's
    // copies.
    const decks = printings.filter(
      ({ key }) => !BASICS.some((_, at) => jsonLine(landLines[at]!).oracle_id === key),
    );
    await undone(async (tx) => {
      const some = decks.slice(0, 900);
      for (let from = 0; from < some.length; from += 300) {
        await stock(
          tx,
          some.slice(from, from + 300).map(({ id }) => ({ slug: "test-c", scryfallId: id })),
        );
      }
      const deck = deckOf(some.map(({ id }) => entry("Not A Card", { scryfallId: id })));
      const { cover } = await checked(tx, deck);
      const taken = cover.shops.find((one) => one.shop.slug === "test-c")!.needs;
      expect(taken.map(({ lines }) => lines.map(({ scryfallId }) => scryfallId))).toEqual(
        some.map(({ id }) => [id]),
      );
    });
  }, 120_000);
});

describe("basic lands", () => {
  it("are set apart the same way in SQL and TypeScript, and no listing of one is read", async () => {
    const options = [
      ...landLines.map((line) => ({ card: entry(jsonLine(line).name), basic: true })),
      { card: entry("Not A Card", { scryfallId: jsonLine(forest).id.toUpperCase() }), basic: true },
      { card: entry("Snow-Covered Forest"), basic: false },
      { card: entry("Shock"), basic: false },
      { card: entry("Not A Card"), basic: false },
    ];
    const decks = full ? [...lists(options, 3)] : [options, options.toReversed()];
    await undone(async (tx) => {
      const stocked = [...landLines, snowForest, searchLine("Shock")];
      await stock(
        tx,
        stocked.map((line) => ({ slug: "test-c", scryfallId: jsonLine(line).id })),
      );
      for (const deck of decks) {
        const others = new Set(
          deck
            .filter(({ basic, card }) => !basic && card.name !== "Not A Card")
            .map(({ card }) => card.name),
        );
        const list = deckOf(deck.map(({ card }) => ({ ...card })));
        // As many listings as the deck's other cards have: one basic land read would leave
        // the shop out.
        const check = await checked(tx, list, { mostStockLines: others.size });
        expect(check.shopsLeftOut).toBe(0);
        const isBasic = new Map(list.entries.map((one, at) => [one, deck[at]!.basic]));
        expect(check.basicLands.map((one) => one.entry)).toEqual(
          list.entries.filter((one) => isBasic.get(one)),
        );
        expect(check.entries.map((one) => one.entry)).toEqual(
          list.entries.filter((one) => !isBasic.get(one)),
        );
      }
    });
    expect(decks).toHaveLength(full ? 820 : 2);
  }, 120_000);
});

describe("the shops ranked", () => {
  it("had every listing read, and the rest are counted, wherever the read stops", async () => {
    const conditions = ["near_mint", "lightly_played", "moderately_played", "heavily_played"];
    const shock = printingId("Shock");
    const list = deckOf([entry("Shock", { quantity: 99 })]);
    const near = { place: testPoint, miles: 100 };
    // No area, near to far, and far to near.
    const areas = [undefined, near, { ...near, place: { ...testPoint, lat: testPoint.lat + 0.3 } }];
    const collated = await database.rows<{ slug: string }>(
      sql`SELECT slug FROM shop ORDER BY slug`,
    );
    const orders = [collated.map(({ slug }) => slug), SHOPS, SHOPS.toReversed()];
    let cases = 0;
    const most = full ? 4 : 2;
    const counts = [...lists([0, 1, 2, 3, 4], 3)].filter(
      (placed) => placed.length === 3 && placed.reduce((sum, n) => sum + n, 0) <= most,
    );
    for (const placed of full
      ? counts
      : [
          [1, 0, 1],
          [0, 2, 0],
        ]) {
      await undone(async (tx) => {
        await stock(
          tx,
          SHOPS.flatMap((slug, at) =>
            conditions
              .slice(0, placed[at])
              .map((condition) => ({ slug, scryfallId: shock, condition })),
          ),
        );
        for (let limit = 0; limit <= most; limit++) {
          for (const [at, area] of areas.entries()) {
            const listings = orders[at]!.flatMap((slug) =>
              Array.from({ length: placed[SHOPS.indexOf(slug)]! }, () => slug),
            );
            const stopped = orders[at]!.indexOf(listings[limit]!);
            const reached = stopped < 0 ? orders[at]! : orders[at]!.slice(0, stopped);
            const check = await checked(tx, list, { area, mostStockLines: limit });
            const ranked = check.cover.shops.map(({ shop: found, covered }) => [
              found.slug,
              covered,
            ]);
            expect(Object.fromEntries(ranked)).toEqual(
              Object.fromEntries(reached.map((slug) => [slug, placed[SHOPS.indexOf(slug)]])),
            );
            expect(check.shopsLeftOut).toBe(SHOPS.length - reached.length);
            cases++;
          }
        }
      });
    }
    expect(cases).toBe(full ? 35 * 5 * 3 : 2 * 3 * 3);
  }, 120_000);
});

describe("a deck check's reply", () => {
  it("mentions every entry once, points each need at its own entry and keeps to the contract", async () => {
    const LINES = [
      "1 Shock",
      "2 Forest",
      "1 Not A Card",
      "1 Shock [Maybeboard]",
      "4 The Superlatorium",
    ];
    let decks = 0;
    await undone(async (tx) => {
      await stock(tx, [{ slug: "test-c", scryfallId: printingId("Shock") }]);
      const repeated = Array.from({ length: 1_000 }, () => "1 Shock");
      for (const lines of [...(full ? lists(LINES, 4) : [[], LINES]), repeated]) {
        const pasted = readPastedDeck(lines.join("\n"));
        if (!pasted.ok) throw new Error(pasted.message);
        const { entries } = pasted.deck;
        expect(new Set(entries).size).toBe(lines.length);
        const check = await checked(tx, pasted.deck);
        const reply = inContract("POST /api/deck", 200, deckAnswer(pasted.deck, check));
        const written = (one: { quantity: number; name: string }) => `${one.quantity} ${one.name}`;
        const mentioned = [
          ...reply.entries.map((one) => written(one.entry)),
          ...reply.basicLandsLeftOut.map((one) => written(one.entry)),
          ...reply.notCounted.map(written),
        ];
        expect(mentioned.toSorted()).toEqual(entries.map(written).toSorted());
        // Each found entry has one need, in order, though equal lines read the same.
        const found = reply.entries.flatMap(({ card }, at) => (card.found === "card" ? [at] : []));
        for (const { needs } of reply.shops) expect(needs.map((need) => need.entry)).toEqual(found);
        decks++;
      }
    });
    expect(decks).toBe(full ? 782 : 3);
  }, 120_000);
});

describe("a stored card name", () => {
  // The name as the deck check sends it to Postgres (asMatched in written-cards.ts).
  function asSent(names: string[]): (string | null)[] {
    const params = dialect.sqlToQuery(writtenCards(names.map((name) => entry(name)))).params;
    const sent = params.find((param) => typeof param === "string" && param.startsWith("["));
    const lookups = JSON.parse(sent as string) as { name: string | null; places: number[] }[];
    const read: (string | null)[] = names.map(() => null);
    for (const { name, places } of lookups) for (const place of places) read[place] = name;
    return read;
  }

  // The characters the two folds read apart, which no name we hold has. TypeScript drops odd
  // white space from what a player types, and SQL keeps it. SQL splits a symbol such as ≠ into
  // = and a mark it drops, and TypeScript splits only letters.
  const isOddSpace = (letter: string) => /[^\S ]/.test(letter);
  const isSplitSymbol = (letter: string) =>
    !/\p{L}/u.test(letter) && letter.normalize("NFD") !== letter;
  const readsApart = (letter: string) => isOddSpace(letter) || isSplitSymbol(letter);

  // Each has its own Unicode version. counterexamples/schema.test.ts shows a letter that only
  // Node knows.
  it("folds the same in SQL and TypeScript for every character both know but odd white space and split symbols", async () => {
    // A normal run takes the Latin, Greek and Cyrillic letters, and the symbols.
    const codes = Array.from({ length: full ? 0x110000 : 0x2300 }, (_, code) => code).filter(
      (code) =>
        code > 0 && (code < 0xd800 || code > 0xdfff) && (full || code < 0x500 || code >= 0x2000),
    );
    const differing = new Set<number>();
    for (let from = 0; from < codes.length; from += 20_000) {
      const batch = codes.slice(from, from + 20_000);
      for (const write of [(letter: string) => letter, (letter: string) => `a${letter}b`]) {
        const stored = batch.map((code) => write(String.fromCodePoint(code)));
        const sent = asSent(stored).map((name) => name ?? "");
        const rows = await database.rows<{ n: number }>(sql`SELECT n::int
          FROM jsonb_array_elements_text(${JSON.stringify(stored)}::text::jsonb) WITH ORDINALITY AS stored (name, n)
          JOIN jsonb_array_elements_text(${JSON.stringify(sent)}::text::jsonb) WITH ORDINALITY AS sent (name, n)
            USING (n)
          WHERE ${nameAsMatched(sql`stored.name`)} <> sent.name AND unicode_assigned(stored.name)`);
        for (const { n } of rows) differing.add(batch[n - 1]!);
      }
    }
    const letters = [...differing].map((code) => String.fromCodePoint(code));
    expect(letters.filter((letter) => !readsApart(letter))).toEqual([]);
    expect(letters).toContain("\u00a0");
    expect(letters).toContain("≠");
  }, 300_000);

  it("finds its own card: whole names, faces and flavour names, for every fixture printing", async () => {
    const flavor = flavorNameOf(cardPrinting);
    const flavorNames = exactNamesOf(
      { name: flavor.whole, data: cardPrinting.data },
      "flavor_name",
    );
    const kinds: { written: SQL; names: SQL }[] = [
      { written: sql`${cardPrinting.name}`, names: exactNamesOf(cardPrinting) },
      {
        written: sql`jsonb_array_elements(COALESCE(${cardPrinting.data}->'card_faces', '[]'))->>'name'`,
        names: exactNamesOf(cardPrinting),
      },
      { written: flavor.whole, names: flavorNames },
      {
        written: sql`jsonb_array_elements(COALESCE(${cardPrinting.data}->'card_faces', '[]'))->>'flavor_name'`,
        names: flavorNames,
      },
    ];
    let checkedNames = 0;
    for (const { written, names } of kinds) {
      const stored = await database.rows<{ id: string; name: string | null }>(
        sql`SELECT scryfall_id::text AS id, ${written} AS name FROM ${cardPrinting}`,
      );
      const named = stored.filter((one): one is { id: string; name: string } => Boolean(one.name));
      const sent = asSent(named.map(({ name }) => name));
      const asked = named.map(({ id }, at) => ({ id, name: sent[at] ?? "" }));
      const lost = await database.rows<{ name: string }>(sql`SELECT asked.name
        FROM jsonb_to_recordset(${JSON.stringify(asked)}::text::jsonb) AS asked (id uuid, name text)
        JOIN ${cardPrinting} ON ${cardPrinting.scryfallId} = asked.id
        WHERE NOT ${names} @> ARRAY[asked.name]`);
      expect(lost).toEqual([]);
      expect(named.some(({ name }) => /::/.test(name) || [...name].some(readsApart))).toBe(false);
      checkedNames += named.length;
    }
    expect(checkedNames).toBeGreaterThan(full ? 1_000 : 25);
  }, 120_000);
});

describe("a shop price read for the deck check", () => {
  // smt/deck.py proves it for every price the column can hold. This ties it to Postgres.
  it("keeps its exact cents through a double and JSON", async () => {
    const { sql: statement } = dialect.sqlToQuery(cardsStockJson(sql`'{}'::uuid[]`).json);
    const read = /(\(line\.shop_price \* 100\)::\w+) AS shop_price_cents/.exec(statement)?.[1];
    if (!read) throw new Error("the statement no longer reads a price so");
    const most = full ? 5_000_000 : 5_000;
    const [found] = await database.rows<{ checked: number; wrong: number }>(sql`
      SELECT count(*)::int AS checked, count(*) FILTER (WHERE read <> cents)::int AS wrong
      FROM (
        SELECT cents, (json_build_object('c', ${sql.raw(read)})->>'c')::numeric AS read
        FROM (
          SELECT cents, (cents::numeric / 100)::numeric(10, 2) AS shop_price
          FROM (
            SELECT generate_series(0, ${most}::bigint)
            UNION ALL SELECT 9999999999 - generate_series(0, ${most}::bigint)
          ) AS prices (cents)
        ) AS line
      ) AS each`);
    expect(found).toEqual({ checked: 2 * (most + 1), wrong: 0 });
  }, 120_000);
});

// Every paper printing in the test fixtures, by Scryfall ID, `known` first.
function everyPaperPrinting(known: string[]): string[] {
  const kept = new Map<string, string>();
  for (const line of [...known, ...fixtureLines()]) {
    const { id } = jsonLine(line);
    if (id && !kept.has(id) && processPrintingLine(line, 1).kind === "printing") kept.set(id, line);
  }
  return [...kept.values()];
}
