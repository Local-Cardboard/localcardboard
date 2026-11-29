import { gzipSync } from "node:zlib";
import { asc, eq, isNotNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cardKeyword,
  cardPrinting,
  cardSet,
  cardSymbol,
  digitalPrinting,
  importRun,
} from "@/db/schema";
import { search } from "@/db/search/engine";
import { findWrittenCards } from "@/db/written-cards";
import { userAgent, createHttpClient } from "@/lib/http-client";
import { TYPE_CATALOGS } from "@/lib/scryfall/api";
import { checkScryfall, importScryfall, type ImportOptions } from "@/lib/scryfall/import";
import { runCommand, runDamagedImport, steadyOutput } from "./command";
import { hasRealPostgres, openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import {
  fakeScryfall,
  type FakeScryfallState,
  fixtureLines,
  fixtureSetList,
  fixtureSymbolList,
  fixtureTypeCatalogs,
  ids,
  line,
  PAPER_PRINTINGS,
  PAPER_SETS,
  SYMBOLS,
  syntheticId,
  syntheticLines,
  syntheticPrinting,
} from "./scryfall-fixtures";

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetScryfall(database);
});

afterAll(async () => {
  await database.close();
});

function run(
  fake: ReturnType<typeof fakeScryfall>,
  options: Partial<Pick<ImportOptions, "force" | "allowMissing">> = {},
) {
  return importScryfall({
    db: database.db,
    client: createHttpClient({ fetch: fake.fetch, sleep: async () => {} }),
    ...options,
  });
}

async function load(...args: Parameters<typeof run>) {
  const outcome = await run(...args);
  if (outcome.status === "failed") throw new Error(outcome.error);
  return outcome;
}

// The next night's file: a day newer than the one the fake lists now, with `changes`
// made to what it answers.
function nextFile(fake: ReturnType<typeof fakeScryfall>, changes: Partial<FakeScryfallState> = {}) {
  const next = new Date(Date.parse(fake.state.updatedAt) + 24 * 60 * 60 * 1000);
  Object.assign(fake.state, changes, { updatedAt: next.toISOString().replace("Z", "+00:00") });
  return fake;
}

const printings = () =>
  database.db.select().from(cardPrinting).orderBy(asc(cardPrinting.scryfallId));
const printing = async (id: string) =>
  (await database.db.select().from(cardPrinting).where(eq(cardPrinting.scryfallId, id)))[0];
const sets = () => database.db.select().from(cardSet).orderBy(asc(cardSet.scryfallId));
const runs = () => database.db.select().from(importRun).orderBy(asc(importRun.id));
const missingCount = async (table: typeof cardPrinting | typeof cardSet | typeof cardSymbol) =>
  (await database.db.select().from(table).where(isNotNull(table.missingSince))).length;

const keywords = async () =>
  (await database.db.select().from(cardKeyword)).map((row) => row.keyword).sort();

const digitalPrintings = () =>
  database.db.select().from(digitalPrinting).orderBy(asc(digitalPrinting.scryfallId));

// How many types t: knows from each of Scryfall's type catalogs, and one catalog's.
const storedTypeCounts = async () =>
  Object.fromEntries(
    (
      await database.rows<{ catalog: string; types: number }>(
        sql`SELECT catalog, count(*)::int AS types FROM card_type GROUP BY catalog`,
      )
    ).map((row) => [row.catalog, row.types]),
  );
const typesIn = async (catalog: string) =>
  (
    await database.rows<{ type: string }>(
      sql`SELECT type FROM card_type WHERE catalog = ${catalog} ORDER BY type`,
    )
  ).map((row) => row.type);

const nothing = { added: 0, changed: 0, markedMissing: 0, returned: 0 };

// The fixture's reversible printing (both sides Jinnie Fay), and made-up copies of it
// with other sides.
const reversible = JSON.parse(line(ids.reversible)) as { card_faces: [object, object] };
const reversibleWith = (n: number, faces: object[]) =>
  JSON.stringify({ ...reversible, id: syntheticId(n), card_faces: faces });

// A fixture printing's line with `changes` made to it.
const changedLine = (id: string, changes: Record<string, unknown>) =>
  JSON.stringify({ ...(JSON.parse(line(id)) as object), ...changes });

// A printing's line, a fixture's unless given, with its keys written in the opposite
// order, its ID in capitals and new prices: the same printing, stored the same, as
// jsonb keeps no key order, Postgres reads a UUID in either case and prices aren't kept.
const respelledLine = (id: string, from = line(id)) =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries({
        ...JSON.parse(from),
        id: id.toUpperCase(),
        prices: { usd: "99.99" },
      }).reverse(),
    ),
  );

// Every line of a reading counted once: kept, digital-only, repeated or odd.
const accountedFor = (counts: {
  kept?: number;
  digitalSkipped?: number;
  repeated?: number;
  oddRecords?: readonly unknown[];
}) =>
  (counts.kept ?? 0) +
  (counts.digitalSkipped ?? 0) +
  (counts.repeated ?? 0) +
  (counts.oddRecords?.length ?? 0);

describe("importScryfall", () => {
  it("loads every paper printing, set and symbol on the first run", async () => {
    const result = await load(fakeScryfall());
    expect(result.status).toBe("succeeded");
    expect(result.counts).toMatchObject({
      printings: { ...nothing, added: PAPER_PRINTINGS },
      sets: { ...nothing, added: PAPER_SETS },
      symbols: { ...nothing, added: SYMBOLS },
      lines: 18,
      kept: PAPER_PRINTINGS,
      digitalSkipped: 2,
      withoutTcgplayerProductId: 2,
      oddRecords: [],
    });

    expect(await printings()).toHaveLength(PAPER_PRINTINGS);
    expect(await printing(ids.digital)).toBeUndefined();
    expect(await printing(ids.notInPaper)).toBeUndefined();

    const bolt = await printing(ids.bolt);
    expect(bolt).toMatchObject({
      oracleId: "4457ed35-7c10-48c8-9776-456485fdf070",
      name: "Lightning Bolt",
      setCode: "m11",
      collectorNumber: "149",
      lang: "en",
      releasedAt: "2010-07-16",
      finishes: ["nonfoil", "foil"],
      tcgplayerId: 35427,
      tcgplayerEtchedId: null,
      missingSince: null,
    });
    expect(bolt?.data.prices).toBeUndefined();
    expect(bolt?.data.purchase_uris).toBeUndefined();
    expect(bolt?.data.image_uris).toBeDefined();

    // Both sides are Jinnie Fay, so the printing takes the oracle ID they share. It
    // has no type line of its own, so it takes its sides', joined.
    expect(await printing(ids.reversible)).toMatchObject({
      oracleId: "61fbaaf2-4286-4e9a-b9cb-aa31262b596a",
      typeLine: "Legendary Creature — Elf Druid // Legendary Creature — Elf Druid",
    });
    expect(await printing(ids.etched)).toMatchObject({
      finishes: ["nonfoil", "foil", "etched"],
      tcgplayerId: 235270,
      tcgplayerEtchedId: 235269,
    });
    expect(await printing(ids.japaneseOnly)).toMatchObject({ lang: "ja", tcgplayerId: null });

    const [tm21] = await database.db.select().from(cardSet).where(eq(cardSet.code, "tm21"));
    expect(tm21).toMatchObject({
      name: "Core Set 2021 Tokens",
      setType: "token",
      parentSetCode: "m21",
    });
    const [isd] = await database.db.select().from(cardSet).where(eq(cardSet.code, "isd"));
    expect(isd).toMatchObject({ blockCode: "isd", block: "Innistrad" });
    expect(await database.db.select().from(cardSet).where(eq(cardSet.code, "yone"))).toEqual([]);

    // Stored as objects, not as JSON text wrapped in a string.
    const kinds = await database.rows<{ kind: string }>(sql`
      SELECT DISTINCT jsonb_typeof(data) AS kind FROM card_printing
      UNION SELECT DISTINCT jsonb_typeof(data) FROM card_set
      UNION SELECT DISTINCT jsonb_typeof(data) FROM card_symbol`);
    expect(kinds).toEqual([{ kind: "object" }]);

    const [tap] = await database.db.select().from(cardSymbol).where(eq(cardSymbol.symbol, "{T}"));
    expect(tap).toMatchObject({
      english: "tap this permanent",
      svgUri: "https://svgs.scryfall.io/card-symbols/T.svg",
      representsMana: false,
    });

    const [logged] = await runs();
    expect(logged).toMatchObject({
      source: "scryfall",
      status: "succeeded",
      fileUpdatedAt: new Date("2026-10-28T09:05:49.381Z"),
      error: null,
    });
    expect(logged?.counts).toEqual(JSON.parse(JSON.stringify(result.counts)));
  });

  it("leaves a reversible card's oracle ID empty when its sides are different cards", async () => {
    const reversible = JSON.parse(line(ids.reversible)) as { card_faces: { oracle_id: string }[] };
    reversible.card_faces[1]!.oracle_id = "4457ed35-7c10-48c8-9776-456485fdf070";
    const lines = fixtureLines.map((text) =>
      text === line(ids.reversible) ? JSON.stringify(reversible) : text,
    );
    await run(fakeScryfall({ lines }));
    expect(await printing(ids.reversible)).toMatchObject({ oracleId: null });
  });

  it("stores edge-case printings' lookup columns exactly", async () => {
    const [front, back] = reversible.card_faces;
    const boltOracleId = "4457ed35-7c10-48c8-9776-456485fdf070";
    const result = await load(
      fakeScryfall({
        lines: [
          ...fixtureLines,
          syntheticPrinting(1, { tcgplayer_id: 2_147_483_647, tcgplayer_etched_id: 2_147_483_647 }),
          syntheticPrinting(2, { released_at: "2024-02-29" }),
          syntheticPrinting(3, { finishes: [] }),
          reversibleWith(4, [front, { ...back, oracle_id: boltOracleId }]),
          reversibleWith(5, [front, { ...back, oracle_id: undefined }]),
          syntheticPrinting(6, { released_at: "2023-02-29" }),
        ],
      }),
    );

    expect(await printing(syntheticId(1))).toMatchObject({
      tcgplayerId: 2_147_483_647,
      tcgplayerEtchedId: 2_147_483_647,
    });
    expect(await printing(syntheticId(2))).toMatchObject({ releasedAt: "2024-02-29" });
    expect(await printing(syntheticId(3))).toMatchObject({ finishes: [] });
    // Sides that agree share their oracle ID; sides that differ, or where one has
    // none, leave the printing without one.
    expect(await printing(ids.reversible)).toMatchObject({
      oracleId: "61fbaaf2-4286-4e9a-b9cb-aa31262b596a",
    });
    expect(await printing(syntheticId(4))).toMatchObject({ oracleId: null });
    expect(await printing(syntheticId(5))).toMatchObject({ oracleId: null });

    expect(result.counts.oddRecords).toMatchObject([
      { id: syntheticId(6), problem: /^released_at: / },
    ]);
    expect(await printing(syntheticId(6))).toBeUndefined();
  });

  it("works out every lookup column from the stored object (decision 52)", async () => {
    await run(fakeScryfall());
    // Changed by hand, not by an import, as a migration changing a formula would.
    const change = (table: string, key: string, value: string, changes: object) =>
      database.rows(sql`
        UPDATE ${sql.identifier(table)} SET data = data || ${JSON.stringify(changes)}::text::jsonb
        WHERE ${sql.identifier(key)}::text = ${value}`);
    await change("card_printing", "scryfall_id", ids.bolt, {
      oracle_id: "61fbaaf2-4286-4e9a-b9cb-aa31262b596a",
      name: "Lightning Blot",
      set: "m10",
      collector_number: "146",
      lang: "de",
      released_at: "2009-07-17",
      finishes: ["foil"],
      tcgplayer_id: 1,
      tcgplayer_etched_id: 2,
    });
    await change("card_set", "code", "tm21", {
      code: "tm21x",
      name: "Changed Tokens",
      set_type: "memorabilia",
      released_at: "2024-02-29",
      block_code: "m21",
      block: "Core Set 2021",
      parent_set_code: null,
      tcgplayer_id: 3,
      icon_svg_uri: "https://svgs.scryfall.io/sets/changed.svg",
    });
    await change("card_symbol", "symbol", "{T}", {
      english: "tap it",
      svg_uri: null,
      represents_mana: true,
    });

    expect(await printing(ids.bolt)).toMatchObject({
      scryfallId: ids.bolt,
      oracleId: "61fbaaf2-4286-4e9a-b9cb-aa31262b596a",
      name: "Lightning Blot",
      setCode: "m10",
      collectorNumber: "146",
      lang: "de",
      releasedAt: "2009-07-17",
      finishes: ["foil"],
      tcgplayerId: 1,
      tcgplayerEtchedId: 2,
    });
    const [set] = await database.db.select().from(cardSet).where(eq(cardSet.code, "tm21x"));
    expect(set).toMatchObject({
      name: "Changed Tokens",
      setType: "memorabilia",
      releasedAt: "2024-02-29",
      blockCode: "m21",
      block: "Core Set 2021",
      parentSetCode: null,
      tcgplayerId: 3,
      iconSvgUri: "https://svgs.scryfall.io/sets/changed.svg",
    });
    const [tap] = await database.db.select().from(cardSymbol).where(eq(cardSymbol.symbol, "{T}"));
    expect(tap).toMatchObject({ english: "tap it", svgUri: null, representsMana: true });
  });

  it("finds the set of every printing", async () => {
    await run(fakeScryfall());
    const orphans = await database.rows<{ set_code: string }>(sql`
      SELECT p.set_code FROM card_printing p
      LEFT JOIN card_set s ON s.scryfall_id = p.set_id
      WHERE s.scryfall_id IS NULL`);
    expect(orphans).toEqual([]);
  });

  it("changes nothing when the same data comes again", async () => {
    const fake = fakeScryfall();
    await load(fake);
    const before = await printings();
    expect((await load(fake, { force: true })).counts).toMatchObject({
      printings: nothing,
      sets: nothing,
      symbols: nothing,
    });
    expect(await printings()).toEqual(before);
  });

  it("leaves an unchanged card file unread, but still refreshes sets, symbols and types, and logs the run as unchanged", async () => {
    const fake = fakeScryfall();
    await run(fake);
    const before = await printings();
    fake.state.symbols = [
      ...fixtureSymbolList.data,
      { symbol: "{NEW}", english: "a new symbol", represents_mana: false, svg_uri: null },
    ];
    fake.state.sets = fixtureSetList.data.map((set) =>
      set.code === "m11" ? { ...set, name: "Magic 2011 (renamed)" } : set,
    );
    const battleTypes = fixtureTypeCatalogs["battle-types"]!;
    fake.state.catalogs = {
      ...fixtureTypeCatalogs,
      "battle-types": { ...battleTypes, total_values: 1, data: ["Skirmish"] },
    };
    fake.state.lines = fixtureLines.filter((l) => l !== line(ids.split));
    fake.requests.length = 0;

    const result = await run(fake);
    const counts = {
      printings: null,
      sets: { ...nothing, changed: 1 },
      symbols: { ...nothing, added: 1 },
      types: expect.objectContaining({ "battle-types": 1 }),
      peakMemoryMb: expect.any(Number),
    };
    expect(result).toEqual({ status: "unchanged", fileUri: expect.any(String), counts });
    expect(
      fake.requests.some((request) => request.url.startsWith("https://data.scryfall.io/")),
    ).toBe(false);
    expect(await printings()).toEqual(before);
    expect(await typesIn("battle-types")).toEqual(["Skirmish"]);
    const [, logged] = await runs();
    expect(logged).toMatchObject({ status: "unchanged", counts });
  });

  it("updates only the printing that changed", async () => {
    const fake = fakeScryfall();
    await load(fake);
    const before = await printing(ids.split);
    const bolt = JSON.parse(line(ids.bolt));
    const lines = fixtureLines.map((l) =>
      l === line(ids.bolt) ? JSON.stringify({ ...bolt, tcgplayer_id: 99999 }) : l,
    );

    expect((await load(nextFile(fake, { lines }))).counts.printings).toEqual({
      ...nothing,
      changed: 1,
    });
    expect(await printing(ids.bolt)).toMatchObject({ tcgplayerId: 99999 });
    expect(await printing(ids.split)).toEqual(before);
  });

  it("marks a dropped printing missing, and clears it when the printing comes back", async () => {
    const fake = fakeScryfall();
    await load(fake);
    const withoutBolt = fixtureLines.filter((l) => l !== line(ids.bolt));
    expect((await load(nextFile(fake, { lines: withoutBolt }))).counts.printings).toEqual({
      ...nothing,
      markedMissing: 1,
    });
    expect((await printing(ids.bolt))?.missingSince).not.toBeNull();

    expect((await load(nextFile(fake, { lines: fixtureLines }))).counts.printings).toEqual({
      ...nothing,
      returned: 1,
    });
    expect((await printing(ids.bolt))?.missingSince).toBeNull();
  });

  it("keeps the keywords of every printing it reads, digital-only ones too, for kw:", async () => {
    // Specialize is listed only by Arena cards; Saru's Flash by a preview no game lists yet.
    const arenaOnly = JSON.stringify({
      ...(JSON.parse(line(ids.digital)) as object),
      keywords: ["Specialize", "Flying"],
    });
    const lines = fixtureLines.map((each) => (each.includes(ids.digital) ? arenaOnly : each));
    await run(fakeScryfall({ lines }));
    expect(await printing(ids.digital)).toBeUndefined();
    expect(await keywords()).toEqual([
      "Flash",
      "Flying",
      "Specialize",
      "Storm",
      "Transform",
      "Vigilance",
    ]);
  });

  it("rebuilds the keywords from each run's card file, dropping ones no printing lists any more", async () => {
    const fake = fakeScryfall();
    await load(fake);
    const withoutVigilance = fixtureLines.map((each) =>
      each.includes('"Vigilance"') ? each.replace('["Vigilance"]', "[]") : each,
    );
    await load(nextFile(fake, { lines: withoutVigilance }));
    expect(await keywords()).toEqual(["Flash", "Flying", "Storm", "Transform"]);
  });

  it("leaves the keywords alone when the card file hasn't changed", async () => {
    await run(fakeScryfall());
    await run(fakeScryfall());
    expect(await keywords()).toEqual(["Flash", "Flying", "Storm", "Transform", "Vigilance"]);
  });

  it("keeps what the print counts read of each digital-only printing, rebuilt from each run's card file", async () => {
    // Kemba's Outfitter, on Arena alone, and Saru, a preview no game lists yet.
    const fake = fakeScryfall();
    const firstFile = fake.state.updatedAt;
    expect((await load(fake)).counts.digitalKept).toBe(2);
    const kemba = {
      scryfallId: ids.digital,
      oracleId: "cbf8d277-35b7-4047-b17e-677a73c874f2",
      setCode: "yone",
      setId: "d34ef41f-624e-4bf2-9cec-7a7325e474c5",
      variation: false,
    };
    const saru = {
      scryfallId: ids.notInPaper,
      oracleId: "b6a21e53-6f62-4874-b9cc-84ae177a0da6",
      setCode: "trk",
      setId: "b47039dc-da5a-448c-8feb-e77d458108a6",
      variation: false,
    };
    expect(await digitalPrintings()).toEqual([kemba, saru]);

    // Saru reaches paper: it is a printing like any other, and no longer one of these.
    const inPaper = JSON.stringify({ ...JSON.parse(line(ids.notInPaper)), games: ["paper"] });
    const lines = fixtureLines.map((each) => (each.includes(ids.notInPaper) ? inPaper : each));
    await load(nextFile(fake, { lines }));
    expect(await digitalPrintings()).toEqual([kemba]);
    expect(await printing(ids.notInPaper)).toBeDefined();

    // A stale listing of the first file, where Saru was still digital-only, is left
    // unread, and leaves them alone.
    Object.assign(fake.state, { lines: fixtureLines, updatedAt: firstFile });
    const stale = await run(fake);
    expect(stale.status).toBe("unchanged");
    expect(stale.counts).not.toHaveProperty("digitalKept");
    expect(await digitalPrintings()).toEqual([kemba]);
  });

  it("keeps a digital-only printing that turns odd as it was, as it keeps an odd paper printing", async () => {
    const fake = fakeScryfall();
    await load(fake);
    const odd = JSON.stringify({ ...JSON.parse(line(ids.digital)), set: "" });
    const lines = fixtureLines.map((each) => (each.includes(ids.digital) ? odd : each));
    await load(nextFile(fake, { lines }));
    expect((await digitalPrintings()).map((row) => row.setCode)).toEqual(["yone", "trk"]);
  });

  it("keeps Scryfall's type catalogs for t:, asked for as its other API requests are", async () => {
    const fake = fakeScryfall();
    const result = await load(fake);
    // Counted from Scryfall's own answers (Nov 1, 2026): 561 types.
    const expected = {
      "card-types": 19,
      supertypes: 7,
      "artifact-types": 21,
      "battle-types": 1,
      "creature-types": 377,
      "enchantment-types": 13,
      "land-types": 18,
      "planeswalker-types": 99,
      "spell-types": 6,
    };
    expect(result.counts.types).toEqual(expected);
    expect(await storedTypeCounts()).toEqual(expected);
    expect(await typesIn("battle-types")).toEqual(["Siege"]);
    expect(await typesIn("artifact-types")).toContain("Communicator");

    const catalogRequests = fake.requests.filter((request) =>
      request.url.startsWith("https://api.scryfall.com/catalog/"),
    );
    expect(catalogRequests.map((request) => request.url).sort()).toEqual(
      Object.keys(expected)
        .map((name) => `https://api.scryfall.com/catalog/${name}`)
        .sort(),
    );
    for (const request of catalogRequests) {
      expect(request).toMatchObject({ userAgent, accept: "application/json" });
    }
  });

  it.each([
    [
      "comes back empty",
      { total_values: 0, data: [] },
      /^Scryfall type catalog land-types: data: no types/,
    ],
    ["holds something other than a type", { total_values: 2, data: ["Desert", 7] }, /land-types/],
    ["holds a blank type", { total_values: 2, data: ["Desert", " "] }, /land-types/],
    [
      "holds fewer types than it says",
      { total_values: 3, data: ["Desert", "Forest"] },
      /land-types/,
    ],
    [
      "lists a type twice",
      { total_values: 3, data: ["Desert", "Forest", "Desert"] },
      /^Scryfall type catalog land-types: data: lists Desert twice/,
    ],
  ])("fails, changing nothing, when a type catalog %s", async (_, change, error) => {
    const fake = fakeScryfall();
    await run(fake);
    const before = await storedTypeCounts();
    fake.state.catalogs = {
      ...fixtureTypeCatalogs,
      "land-types": { ...fixtureTypeCatalogs["land-types"]!, ...change },
    };
    fake.requests.length = 0;

    expect(await run(fake, { force: true })).toMatchObject({
      status: "failed",
      error: expect.stringMatching(error),
    });
    // Before any database work, so the card file was never downloaded.
    expect(
      fake.requests.some((request) => request.url.startsWith("https://data.scryfall.io/")),
    ).toBe(false);
    expect(await storedTypeCounts()).toEqual(before);
  });

  it("stores JSON with backslashes, quotes and tabs exactly", async () => {
    // On real Postgres this goes through COPY, whose escaping is the risky part.
    const tricky = 'C:\\path "quoted"\ttab\nline \\N end\\';
    const fake = fakeScryfall({
      lines: [JSON.stringify({ ...JSON.parse(line(ids.bolt)), flavor_text: tricky })],
    });
    await run(fake);
    expect((await printing(ids.bolt))?.data.flavor_text).toBe(tricky);
  });
});

// The limit itself is in safety-brake.test.ts's table.
describe("the safety brake", () => {
  // Imports 1,000 extra printings four times: about 4.5 s alone on PGlite, past 5 s
  // when the whole suite shares the machine.
  it(
    "lets 1% of printings go, stops at more, and --allow-missing lets it through",
    { timeout: 15_000 },
    async () => {
      const many = [...fixtureLines, ...syntheticLines(1000)];
      const fake = fakeScryfall({ lines: many });
      await load(fake);
      const present = PAPER_PRINTINGS + 1000;

      const tenGone = await load(nextFile(fake, { lines: many.slice(0, -10) }));
      expect(tenGone.counts.printings?.markedMissing).toBe(10);

      expect(await run(nextFile(fake, { lines: many.slice(0, -21) }))).toMatchObject({
        status: "failed",
        error:
          `safety brake: 11 of ${present - 10} printings (1.1%) would go, so nothing was changed. ` +
          "If the drop is real, rerun with --allow-missing.",
      });
      expect(await missingCount(cardPrinting)).toBe(10);

      // The same file again: the stopped run loaded nothing, so it is still newer.
      const allowed = (await load(fake, { allowMissing: true })).counts;
      expect(allowed.printings?.markedMissing).toBe(11);
      expect(allowed.brakeOverridden).toEqual([
        { what: "printings", wouldGo: 11, outOf: present - 10 },
      ]);
      expect(await missingCount(cardPrinting)).toBe(21);
    },
  );

  it("doesn't trip on one vanished symbol, but does on five", async () => {
    const fake = fakeScryfall();
    await load(fake);
    const oneGone = await load(nextFile(fake, { symbols: fixtureSymbolList.data.slice(1) }));
    expect(oneGone.counts.symbols.markedMissing).toBe(1);

    expect(await run(nextFile(fake, { symbols: fixtureSymbolList.data.slice(6) }))).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/^safety brake: 5 of 83 symbols/),
    });
    expect(await missingCount(cardSymbol)).toBe(1);
  });

  it("stops a run that would mark 5 of 16 printings missing, changing nothing and logging what would have gone; --allow-missing lets it through", async () => {
    const fake = fakeScryfall();
    await load(fake);
    const stored = async () => ({ printings: await printings(), sets: await sets() });
    const before = await stored();

    const paper = fixtureLines.filter(
      (l) => !l.includes(ids.digital) && !l.includes(ids.notInPaper),
    );
    fake.state.lines = paper.slice(5);
    fake.state.updatedAt = "2026-10-29T09:05:49.381+00:00";
    const share = { what: "printings", wouldGo: 5, outOf: PAPER_PRINTINGS };
    const message =
      "safety brake: 5 of 16 printings (31.3%) would go, so nothing was changed. " +
      "If the drop is real, rerun with --allow-missing.";
    expect(await run(fake)).toMatchObject({ status: "failed", error: message });
    expect(await stored()).toEqual(before);
    expect((await runs())[1]).toMatchObject({
      status: "failed",
      counts: { brakeStopped: [share] },
      error: message,
    });

    const allowed = await load(fake, { allowMissing: true });
    expect(allowed.counts).toMatchObject({
      printings: { markedMissing: 5 },
      brakeOverridden: [share],
    });
    expect((await runs())[2]).toMatchObject({
      status: "succeeded",
      counts: { brakeOverridden: [share] },
    });
  });

  it("measures sets replaced under their codes against the sets stored before the run", async () => {
    const fake = fakeScryfall();
    await load(fake);
    const replaced = fixtureSetList.data.filter((set) => !set.digital).slice(0, 5);
    const sets = fixtureSetList.data.map((set) => {
      const at = replaced.indexOf(set);
      return at === -1 ? set : { ...set, id: syntheticId(910 + at) };
    });
    const share = { what: "sets", wouldGo: 5, outOf: PAPER_SETS };
    expect(await run(nextFile(fake, { sets }))).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/^safety brake: 5 of 16 sets/),
    });
    expect(await missingCount(cardSet)).toBe(0);

    const allowed = await load(fake, { allowMissing: true });
    expect(allowed.counts.sets).toEqual({ ...nothing, markedMissing: 5, added: 5 });
    expect(allowed.counts.brakeOverridden).toEqual([share]);
  });
});

// The fixture's Star Trek set, and a made-up set Scryfall lists in its place under the
// same code, trk (decision 145).
describe("a set whose code another set takes", () => {
  const starTrek = fixtureSetList.data.find((set) => set.code === "trk") as { id: string };
  const newTrek = { ...starTrek, id: syntheticId(900), name: "Star Trek Again" };
  const others = fixtureSetList.data.filter((set) => set !== starTrek);
  const inStarTrek = syntheticPrinting(1, { set: "trk", set_id: starTrek.id });
  const inNewTrek = syntheticPrinting(2, { set: "trk", set_id: newTrek.id });

  // Each stored set with code trk, by ID, and whether it's missing.
  const trekSets = async () =>
    (await sets())
      .filter((set) => set.code === "trk")
      .map((set) => ({ id: set.scryfallId, missing: set.missingSince !== null }));
  const newTrekHoldsTrk = [
    { id: newTrek.id, missing: false },
    { id: starTrek.id, missing: true },
  ];

  it("keeps a dropped set and its printing when a new set takes its code, and changes nothing when the file comes again", async () => {
    const fake = fakeScryfall({ lines: [...fixtureLines, inStarTrek] });
    await load(fake);
    const dropped = await load(nextFile(fake, { sets: others, lines: fixtureLines }));
    expect(dropped.counts).toMatchObject({
      sets: { ...nothing, markedMissing: 1 },
      printings: { ...nothing, markedMissing: 1 },
    });

    const lines = [...fixtureLines, inNewTrek];
    const taken = await load(nextFile(fake, { sets: [...others, newTrek], lines }));
    expect(taken.counts).toMatchObject({
      sets: { ...nothing, added: 1 },
      printings: { ...nothing, added: 1 },
    });
    expect(await trekSets()).toEqual(newTrekHoldsTrk);
    expect(await printing(syntheticId(1))).toMatchObject({ setCode: "trk", setId: starTrek.id });
    expect((await printing(syntheticId(1)))?.missingSince).not.toBeNull();
    expect(await printing(syntheticId(2))).toMatchObject({ setCode: "trk", setId: newTrek.id });

    const again = await load(nextFile(fake));
    expect(again.counts).toMatchObject({ sets: nothing, printings: nothing });
    expect(await trekSets()).toEqual(newTrekHoldsTrk);
    expect((await runs()).map((logged) => logged.status)).toEqual([
      "succeeded",
      "succeeded",
      "succeeded",
      "succeeded",
    ]);
  });

  it("hands a code to a new set in the run that drops the old one", async () => {
    const fake = fakeScryfall();
    await load(fake);
    const replaced = await load(nextFile(fake, { sets: [...others, newTrek] }));
    expect(replaced.counts.sets).toEqual({ ...nothing, markedMissing: 1, added: 1 });
    expect(await trekSets()).toEqual(newTrekHoldsTrk);
  });

  it("gives a set that comes back its code again, marking the set that took it missing", async () => {
    const fake = fakeScryfall();
    await load(fake);
    await load(nextFile(fake, { sets: [...others, newTrek] }));
    const renamed = { ...starTrek, name: "Star Trek, Back" };
    const back = await load(nextFile(fake, { sets: [...others, renamed] }));
    expect(back.counts.sets).toEqual({ ...nothing, markedMissing: 1, changed: 1, returned: 1 });
    expect(await trekSets()).toEqual([
      { id: newTrek.id, missing: true },
      { id: starTrek.id, missing: false },
    ]);
  });

  const upperId = starTrek.id.toUpperCase();
  it.each([
    [
      "two sets have one code",
      [newTrek],
      `sets ${starTrek.id} and ${newTrek.id} both have code 'trk'`,
    ],
    [
      "two sets have one code in other capitals",
      [{ ...newTrek, code: "TRK" }],
      `sets ${starTrek.id} and ${newTrek.id} both have code 'trk'`,
    ],
    [
      "one set is listed twice, its ID in capitals",
      [{ ...starTrek, id: upperId }],
      `set ${upperId} is listed twice`,
    ],
  ])(
    "fails at the set list, before the card file, when %s, changing nothing",
    async (_, added, why) => {
      const fake = fakeScryfall();
      await load(fake);
      const stored = async () => ({
        printings: await printings(),
        sets: await sets(),
      });
      const before = await stored();
      fake.requests.length = 0;

      const result = await run(nextFile(fake, { sets: [...fixtureSetList.data, ...added] }));
      const error = `Scryfall set list: ${why}`;
      expect(result).toMatchObject({ status: "failed", error });
      expect(await stored()).toEqual(before);
      expect(
        fake.requests.some((request) => request.url.startsWith("https://data.scryfall.io/")),
      ).toBe(false);
      expect((await runs())[1]).toMatchObject({ status: "failed", error });
    },
  );

  it("fails at the set list when a code isn't in lower case, the form a typed code is read in", async () => {
    const fake = fakeScryfall();
    const shouted = [...others, { ...starTrek, code: "TRK" }];
    const error = `Scryfall set list: set ${starTrek.id} has code 'TRK', not in lower case`;
    expect(await run(nextFile(fake, { sets: shouted }))).toMatchObject({
      status: "failed",
      error,
    });
    expect(await sets()).toEqual([]);
  });

  // Paper sets from the fixture's list, and what each code becomes in the next file.
  const paperSets = fixtureSetList.data.filter((set) => !set.digital) as {
    id: string;
    code: string;
  }[];
  const recoded = (moves: Record<string, string>) =>
    fixtureSetList.data.map((set) =>
      typeof set.code === "string" && Object.hasOwn(moves, set.code)
        ? { ...set, code: moves[set.code] }
        : set,
    );
  const codeOf = async (id: string) => (await sets()).find((set) => set.scryfallId === id)?.code;

  it.each([
    ["two sets trade codes", { trk: "pf25", pf25: "trk" }],
    [
      "each of three sets takes the code the next gives up",
      { trk: "pf25", pf25: "altc", altc: "zzz" },
    ],
  ])("loads a run in which %s, every set still listed (LCB-239)", async (_, moves) => {
    const fake = fakeScryfall();
    await load(fake);
    const moved = paperSets.filter((set) => Object.hasOwn(moves, set.code));
    const result = await load(nextFile(fake, { sets: recoded(moves) }));
    expect(result.counts.sets).toEqual({ ...nothing, changed: moved.length });
    for (const set of moved)
      expect(await codeOf(set.id)).toBe(moves[set.code as keyof typeof moves]);
    expect(await missingCount(cardSet)).toBe(0);
    const again = await load(nextFile(fake));
    expect(again.counts.sets).toEqual(nothing);
  });

  it("keeps alias matches by ID and retires ambiguous legacy codes across a swap and return", async () => {
    const original: FakeScryfallState["sets"] = [
      ...others,
      { ...starTrek, arena_code: "arena", mtgo_code: "online" },
    ];
    const fake = fakeScryfall({ sets: original, lines: [...fixtureLines, inStarTrek] });
    await load(fake);
    const legacy = syntheticPrinting(71, { name: "Legacy Relic", set: "trk", set_id: null });
    await database.rows(sql`INSERT INTO card_printing (data) VALUES (${legacy}::text::jsonb)`);
    const legacyNames = async () => {
      const result = await search(database.db, {
        text: '!"Legacy Relic" (st:expansion OR st:promo) include:extras include:unstocked',
      });
      if (!result.ok) throw new Error(result.message);
      return result.cards.map((card) => card.name);
    };
    expect(await legacyNames()).toEqual(["Legacy Relic"]);
    const swapped = original.map((set) => {
      if (set.code === "trk") return { ...set, code: "pf25" };
      if (set.code === "pf25") return { ...set, code: "trk" };
      return set;
    });
    for (const sets of [swapped, swapped, original, original]) {
      fake.state.sets = sets;
      expect((await load(fake)).status).toBe("unchanged");
      expect(await legacyNames()).toEqual([]);
      const entries = ["arena", "online", "trk"].map((setCode) => ({
        section: "main" as const,
        name: "Lightning Bolt",
        setCode,
        collectorNumber: "s1",
      }));
      for (const answer of await findWrittenCards(database.db, entries)) {
        expect(answer).toMatchObject({
          by: "set-and-number",
          printing: { scryfallId: syntheticId(1) },
        });
      }
    }
    fake.state.sets = swapped.map((set) =>
      set.code === "pf25" ? { ...set, mtgo_code: "pf25" } : set,
    );
    await load(fake);
    const [literal] = await findWrittenCards(database.db, [
      { section: "main", name: "Lightning Bolt", setCode: "pf25", collectorNumber: "s1" },
    ]);
    expect(literal).toMatchObject({ by: "name", printing: null });
  });

  it("stores no second set that isn't missing under a code, though a missing one may share it", async () => {
    await load(fakeScryfall());
    const insert = (missingSince: string | null) =>
      database.rows(
        sql`INSERT INTO card_set (data, missing_since) VALUES (${JSON.stringify(newTrek)}::text::jsonb, ${missingSince})`,
      );
    await expect(insert(null)).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/card_set_current_code_idx/) },
    });
    await insert("2026-11-01");
    expect((await sets()).filter((set) => set.code === "trk")).toHaveLength(2);
  });
});

// A printing ID on more than one line (decision 143): read once when its lines would store
// the same data; otherwise an odd record, its stored rows kept and an unseen one left out,
// whichever line comes first.
describe("a printing ID on more than one line", () => {
  // Listed at the ID's first line that passed its checks, naming one that disagrees.
  const disagreement = (lines: string[], first: string, other: string) => ({
    file: "default-cards.jsonl",
    line: lines.indexOf(first) + 1,
    problem: `line ${lines.indexOf(other) + 1} has this printing ID too, with other data`,
  });
  const stored = async () =>
    (await printings()).map(({ scryfallId, data, missingSince }) => ({
      scryfallId,
      data,
      missingSince,
    }));

  it("reads it once when its lines differ only in prices and purchase links, which aren't stored", async () => {
    await load(fakeScryfall());
    const once = await stored();
    const digitalOnce = await digitalPrintings();

    const repriced = changedLine(ids.bolt, { prices: { usd: "99.99" }, purchase_uris: {} });
    const repeats = [repriced, line(ids.split), line(ids.digital)];
    for (const lines of [
      [...fixtureLines, ...repeats],
      [...repeats, ...fixtureLines],
    ]) {
      await resetScryfall(database);
      const result = await load(fakeScryfall({ lines }));
      expect(result.counts).toMatchObject({
        printings: { ...nothing, added: PAPER_PRINTINGS },
        lines: 21,
        kept: PAPER_PRINTINGS,
        repeated: 3,
        digitalSkipped: 2,
        digitalKept: 2,
        oddRecords: [],
      });
      expect(accountedFor(result.counts)).toBe(21);
      expect(await stored()).toEqual(once);
      expect(await digitalPrintings()).toEqual(digitalOnce);
    }
  });

  it.each([
    ["the stored line first", false],
    ["the changed line first", true],
  ])(
    "keeps the stored printing and leaves an unseen one out when two lines with its ID would store different data (%s)",
    async (_, changedFirst) => {
      const fake = fakeScryfall();
      await load(fake);
      const bolt = await printing(ids.bolt);
      const renamed = changedLine(ids.bolt, { name: "Changed" });
      const [unseen, unseenOther] = [syntheticPrinting(1), syntheticPrinting(1, { name: "Other" })];
      // A good change beside them still lands.
      const split = changedLine(ids.split, { new_field: "good change" });
      const file = fixtureLines.map((each) => (each === line(ids.split) ? split : each));
      const lines = changedFirst
        ? [renamed, unseenOther, ...file, unseen]
        : [unseen, ...file, renamed, unseenOther];

      const saved = (await load(nextFile(fake, { lines }))).counts;
      expect(saved.printings).toEqual({ ...nothing, changed: 1 });
      const [boltFirst, boltLater] = changedFirst
        ? [renamed, line(ids.bolt)]
        : [line(ids.bolt), renamed];
      const [unseenFirst, unseenLater] = changedFirst
        ? [unseenOther, unseen]
        : [unseen, unseenOther];
      expect([...(saved.oddRecords ?? [])].sort((a, b) => a.line - b.line)).toEqual(
        [
          { ...disagreement(lines, boltFirst, boltLater), id: ids.bolt },
          { ...disagreement(lines, unseenFirst, unseenLater), id: syntheticId(1) },
        ].sort((a, b) => a.line - b.line),
      );
      expect(saved).toMatchObject({ kept: PAPER_PRINTINGS - 1, repeated: 2, digitalSkipped: 2 });
      expect(accountedFor(saved)).toBe(lines.length);
      expect(await printing(ids.bolt)).toEqual(bolt);
      expect(await printing(syntheticId(1))).toBeUndefined();
      expect((await printing(ids.split))?.data.new_field).toBe("good change");
      expect(await missingCount(cardPrinting)).toBe(0);
    },
  );

  // A field of the wrong kind fails the shape check; a NUL is text Postgres can't store.
  const failing = {
    shape: { changes: { collector_number: 149 }, problem: /^collector_number: / },
    storage: { changes: { artist: "a\u0000b" }, problem: /^artist: has U\+0000/ },
  };
  it.each([
    { check: "shape", passingFirst: false },
    { check: "shape", passingFirst: true },
    { check: "storage", passingFirst: false },
    { check: "storage", passingFirst: true },
  ] as const)(
    "keeps the stored printing when one line with its ID fails its $check check and another passes (passing line first: $passingFirst)",
    async ({ check, passingFirst }) => {
      const fake = fakeScryfall();
      await load(fake);
      const bolt = await printing(ids.bolt);
      const broken = changedLine(ids.bolt, failing[check].changes);
      const renamed = changedLine(ids.bolt, { name: "Changed" });
      const others = fixtureLines.filter((each) => each !== line(ids.bolt));
      const lines = passingFirst ? [renamed, ...others, broken] : [broken, ...others, renamed];

      const saved = (await load(nextFile(fake, { lines }))).counts;
      expect(saved.printings).toEqual(nothing);
      expect(saved.oddRecords).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: ids.bolt,
            line: lines.indexOf(broken) + 1,
            problem: expect.stringMatching(failing[check].problem),
          }),
          { ...disagreement(lines, renamed, broken), id: ids.bolt },
        ]),
      );
      expect(saved.oddRecords).toHaveLength(2);
      expect(saved).toMatchObject({ kept: PAPER_PRINTINGS - 1, repeated: 0 });
      expect(accountedFor(saved)).toBe(lines.length);
      expect(await printing(ids.bolt)).toEqual(bolt);
    },
  );

  it("keeps a digital-only printing's stored row when its lines differ, and adds no paper printing for a digital-only one's ID", async () => {
    const fake = fakeScryfall();
    await load(fake);
    const before = await digitalPrintings();
    const varied = changedLine(ids.digital, { variation: true });
    const inPaper = changedLine(ids.notInPaper, { games: ["paper"] });
    const lines = [varied, ...fixtureLines, inPaper];

    const saved = (await load(nextFile(fake, { lines }))).counts;
    expect(saved).toMatchObject({
      printings: nothing,
      digitalSkipped: 0,
      digitalKept: 2,
      oddRecords: [
        { ...disagreement(lines, varied, line(ids.digital)), id: ids.digital },
        { ...disagreement(lines, line(ids.notInPaper), inPaper), id: ids.notInPaper },
      ],
    });
    expect(accountedFor(saved)).toBe(lines.length);
    expect(await digitalPrintings()).toEqual(before);
    expect(await printing(ids.notInPaper)).toBeUndefined();
  });

  it("counts a stored printing kept for its differing lines as present, so the safety brake doesn't trip", async () => {
    const fake = fakeScryfall();
    await load(fake);
    const before = await stored();
    // 5 of 16 printings, which the brake would stop if they went missing.
    const paper = fixtureLines.filter(
      (each) => !each.includes(ids.digital) && !each.includes(ids.notInPaper),
    );
    const renamed = paper
      .slice(0, 5)
      .map((each) => JSON.stringify({ ...JSON.parse(each), name: "Changed" }));

    const saved = (await load(nextFile(fake, { lines: [...renamed, ...fixtureLines] }))).counts;
    expect(saved.printings).toEqual(nothing);
    expect(saved.oddRecords).toHaveLength(5);
    expect(saved).not.toHaveProperty("brakeOverridden");
    expect(await stored()).toEqual(before);
  });

  it("lists 10 printing IDs whose lines differ and loads the rest, and fails at the 11th, changing nothing", async () => {
    const fake = fakeScryfall();
    await load(fake);
    const differing = (n: number) =>
      Array.from({ length: n }, (_, i) => [
        syntheticPrinting(i + 1),
        syntheticPrinting(i + 1, { name: "Other" }),
      ]).flat();
    const split = changedLine(ids.split, { new_field: "good change" });
    const file = fixtureLines.map((each) => (each === line(ids.split) ? split : each));

    const ten = (await load(nextFile(fake, { lines: [...file, ...differing(10)] }))).counts;
    expect(ten.printings).toEqual({ ...nothing, changed: 1 });
    expect(ten.oddRecords).toHaveLength(10);
    const before = await stored();

    // The 11th is a stored printing's, read first.
    const renamed = changedLine(ids.bolt, { name: "Changed" });
    const eleven = [renamed, ...differing(10).reverse(), ...fixtureLines];
    expect(await run(nextFile(fake, { lines: eleven }))).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/^more than 10 odd records/),
    });
    expect(await stored()).toEqual(before);
    const failed = (await runs()).at(-1);
    expect((failed?.counts as { oddRecords: unknown[] }).oddRecords).toHaveLength(11);
  });

  it.each([
    ["the respelled lines first", true],
    ["the respelled lines last", false],
  ])(
    "reads a printing ID in either letter case, its keys in another order, as one (%s)",
    async (_, respelledFirst) => {
      const fake = fakeScryfall();
      await load(fake);
      const before = {
        stored: await stored(),
        digital: await digitalPrintings(),
        keywords: await keywords(),
      };
      const unseen = syntheticPrinting(1);
      const again = [
        respelledLine(ids.bolt),
        respelledLine(ids.transform),
        respelledLine(ids.digital),
        respelledLine(ids.notInPaper),
        respelledLine(syntheticId(1), unseen),
      ];
      const file = [...fixtureLines, unseen];
      const lines = respelledFirst ? [...again, ...file] : [...file, ...again];

      const saved = (await load(nextFile(fake, { lines }))).counts;
      expect(saved).toMatchObject({
        printings: { ...nothing, added: 1 },
        kept: PAPER_PRINTINGS + 1,
        repeated: 5,
        digitalSkipped: 2,
        digitalKept: 2,
        oddRecords: [],
      });
      expect(accountedFor(saved)).toBe(lines.length);
      expect((await printing(syntheticId(1)))?.data.id).toBe(syntheticId(1));
      expect((await stored()).filter((row) => row.scryfallId !== syntheticId(1))).toEqual(
        before.stored,
      );
      expect(await digitalPrintings()).toEqual(before.digital);
      expect(await keywords()).toEqual(before.keywords);
    },
  );

  const upper = ids.digital.toUpperCase();
  const varied = changedLine(ids.digital, { id: upper, variation: true });
  const asStored = changedLine(ids.digital, { id: upper });
  const others = fixtureLines.filter((each) => each !== line(ids.digital));
  it.each([
    ["on one line, before its stored line", [varied, ...fixtureLines]],
    ["on one line, after its stored line", [...fixtureLines, varied]],
    ["on both its lines", [varied, ...others, asStored]],
    ["on both its lines, the other first", [asStored, ...others, varied]],
  ])(
    "keeps a digital-only printing's stored row when its lines differ and its ID is in capitals %s",
    async (_, lines) => {
      const fake = fakeScryfall();
      await load(fake);
      const before = await digitalPrintings();

      const saved = (await load(nextFile(fake, { lines }))).counts;
      expect(saved).toMatchObject({
        printings: nothing,
        repeated: 1,
        digitalSkipped: 1,
        digitalKept: 2,
        oddRecords: [
          { id: ids.digital, problem: expect.stringMatching(/ has this printing ID too/) },
        ],
      });
      expect(accountedFor(saved)).toBe(lines.length);
      expect(await digitalPrintings()).toEqual(before);
    },
  );

  // kw: reads a stored paper printing's keywords from its row, kept as it was. A
  // digital-only printing's row keeps no keywords, so one only it had goes until its lines
  // agree: Flash is Saru's alone.
  it.each([
    ["the stored lines first", false],
    ["the changed lines first", true],
  ])(
    "adds no keyword from the lines of a printing ID kept as stored, and keeps a stored paper printing's own (%s)",
    async (_, changedFirst) => {
      const fake = fakeScryfall();
      await load(fake);
      expect(await keywords()).toEqual(["Flash", "Flying", "Storm", "Transform", "Vigilance"]);
      const changed = [
        // Vigilance is the Knight token's alone.
        changedLine(ids.token, { keywords: ["Paper phantom"], set: "unlisted" }),
        changedLine(ids.notInPaper, { keywords: ["Flash", "Digital phantom"] }),
        syntheticPrinting(1, { digital: true, keywords: ["Unseen phantom"] }),
      ];
      const file = [...fixtureLines, syntheticPrinting(1)];
      const lines = changedFirst ? [...changed, ...file] : [...file, ...changed];

      const report = await checkScryfall(
        createHttpClient({ fetch: nextFile(fake, { lines }).fetch, sleep: async () => {} }),
      );
      expect(report).toMatchObject({ repeated: 3, setsNotListed: [] });
      expect(report.oddRecords.map((odd) => odd.id).sort()).toEqual(
        [ids.notInPaper, ids.token, syntheticId(1)].sort(),
      );
      const saved = (await load(fake)).counts;
      expect(saved).toMatchObject({ printings: nothing, digitalKept: 2 });
      for (const count of ["lines", "kept", "repeated", "digitalSkipped", "oddRecords"] as const)
        expect(saved[count]).toEqual(report[count]);
      expect(await keywords()).toEqual(["Flying", "Storm", "Transform", "Vigilance"]);
    },
  );
});

describe("failures", () => {
  const bad = (n: number) => Array.from({ length: n }, (_, i) => `{"id": ${i}}`);

  it("skips and lists up to 10 odd records, and loads the rest", async () => {
    const result = await load(fakeScryfall({ lines: [...fixtureLines, ...bad(10)] }));
    expect(result.counts.printings?.added).toBe(PAPER_PRINTINGS);
    expect(result.counts.oddRecords).toHaveLength(10);
    expect(result.counts.oddRecords?.[0]).toEqual({
      file: "default-cards.jsonl",
      line: 19,
      problem: expect.stringMatching(/^id: /),
    });
  });

  it("skips a printing whose TCGplayer product ID doesn't fit, and loads the rest", async () => {
    const tooBig = 2_147_483_648;
    const result = await load(
      fakeScryfall({
        lines: [
          ...fixtureLines,
          syntheticPrinting(1, { tcgplayer_id: tooBig }),
          syntheticPrinting(2, { tcgplayer_etched_id: tooBig }),
        ],
      }),
    );
    expect(result.counts.printings?.added).toBe(PAPER_PRINTINGS);
    expect(result.counts.oddRecords).toMatchObject([
      { id: syntheticId(1), problem: /^tcgplayer_id: / },
      { id: syntheticId(2), problem: /^tcgplayer_etched_id: / },
    ]);
  });

  it("skips a reversible card without exactly two sides, and loads the rest", async () => {
    const [front, back] = reversible.card_faces;
    const result = await load(
      fakeScryfall({
        lines: [
          ...fixtureLines,
          reversibleWith(1, [front]),
          reversibleWith(2, [front, back, back]),
          JSON.stringify({ ...reversible, id: syntheticId(3), card_faces: undefined }),
        ],
      }),
    );
    expect(result.counts.printings?.added).toBe(PAPER_PRINTINGS);
    expect(result.counts.oddRecords).toMatchObject([
      { id: syntheticId(1), problem: /^card_faces: / },
      { id: syntheticId(2), problem: /^card_faces: / },
      { id: syntheticId(3), problem: /^card_faces: / },
    ]);
  });

  it("skips a printing dated in year 0, which Postgres has no date for", async () => {
    const result = await load(
      fakeScryfall({
        lines: [...fixtureLines, syntheticPrinting(1, { released_at: "0000-01-01" })],
      }),
    );
    expect(result.counts.printings?.added).toBe(PAPER_PRINTINGS);
    expect(result.counts.oddRecords).toMatchObject([
      { id: syntheticId(1), problem: /^released_at: / },
    ]);
  });

  it("leaves a stored printing that fails the shape check as it was, not marked missing", async () => {
    const fake = fakeScryfall();
    await load(fake);
    const bolt = await printing(ids.bolt);
    // A field of the wrong kind, plus a change that must not reach the database.
    const broken = (id: string) =>
      JSON.stringify({ ...JSON.parse(line(id)), name: "Changed", collector_number: 149 });

    // Bolt fails the check and the split card is dropped: only the split card goes missing.
    const lines = fixtureLines
      .filter((l) => l !== line(ids.split))
      .map((l) => (l === line(ids.bolt) ? broken(ids.bolt) : l));
    const saved = (await load(nextFile(fake, { lines }))).counts;
    expect(saved.printings).toEqual({ ...nothing, markedMissing: 1 });
    expect(saved.oddRecords).toMatchObject([{ id: ids.bolt, problem: /^collector_number: / }]);
    expect(await printing(ids.bolt)).toEqual(bolt);

    // The split card comes back failing the check too: it stays missing.
    const split = await printing(ids.split);
    expect(split?.missingSince).not.toBeNull();
    const splitBack = await load(nextFile(fake, { lines: [...lines, broken(ids.split)] }));
    expect(splitBack.counts.printings).toEqual(nothing);
    expect(await printing(ids.split)).toEqual(split);
  });

  it("fails, changing nothing, when there are more than 10 odd records, logging what it read", async () => {
    const fake = fakeScryfall();
    await run(fake);
    fake.state.lines = [...fixtureLines.slice(1), ...bad(11)];
    fake.state.symbols = fixtureSymbolList.data.slice(1);

    expect(await run(fake, { force: true })).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/more than 10 odd records.*default-cards\.jsonl line 18/),
    });
    expect(await missingCount(cardPrinting)).toBe(0);
    expect(await missingCount(cardSymbol)).toBe(0);
    const [, failed] = await runs();
    expect((failed?.counts as { oddRecords: unknown[] }).oddRecords).toHaveLength(11);
  });

  it("fails at the set list, naming the set, when a set's TCGplayer group ID doesn't fit", async () => {
    const fake = fakeScryfall();
    await run(fake);
    const before = await printings();
    const setsBefore = await sets();
    fake.state.sets = fixtureSetList.data.map((set) =>
      set.code === "m11" ? { ...set, tcgplayer_id: 2_147_483_648 } : set,
    );
    fake.requests.length = 0;

    expect(await run(fake, { force: true })).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/^Scryfall set list: set 'm11': tcgplayer_id: /),
    });
    // Before any database work, so the card file was never downloaded.
    expect(
      fake.requests.some((request) => request.url.startsWith("https://data.scryfall.io/")),
    ).toBe(false);
    expect(await printings()).toEqual(before);
    expect(await sets()).toEqual(setsBefore);
    // The listing was read first, so the failed row still names the card file.
    const [, failed] = await runs();
    expect(failed).toMatchObject({
      status: "failed",
      fileUri: "https://data.scryfall.io/default-cards/default-cards-2026-10-28.jsonl.gz",
      fileUpdatedAt: new Date("2026-10-28T09:05:49.381Z"),
    });
  });
});

// Postgres's jsonb refuses U+0000 and half of a surrogate pair wherever they are, in a
// key as in a string. A printing holding one is an odd record; a set, symbol, type or
// listing holding one fails the run, as those lists have no odd records (decision 39).
describe("text Postgres can't store", () => {
  const refused = "has U+0000 or half of a surrogate pair, which Postgres can't store";
  const unstorable = [
    ["U+0000", "\u0000"],
    ["half of a pair, high", "\ud800"],
    ["half of a pair, low", "\udfff"],
  ] as const;
  const transform = JSON.parse(line(ids.transform)) as { card_faces: object[] };
  const lastRun = async () => (await runs()).at(-1);

  it.each(unstorable)(
    "skips a printing with %s in any key or text it stores, and logs each problem",
    async (_, bad) => {
      const key = `k${bad}`;
      const shownKey = JSON.stringify(key);
      const [front, back] = transform.card_faces;
      const faces = [{ ...front, artist: `a${bad}b` }, back];
      const lines = [
        syntheticPrinting(1, { artist: `a${bad}b` }),
        JSON.stringify({ ...transform, id: syntheticId(2), card_faces: faces }),
        syntheticPrinting(3, { new_field: `a${bad}b` }),
        syntheticPrinting(4, { new_field: { inner: [{ [key]: 1 }] } }),
        syntheticPrinting(5, { keywords: [`Fly${bad}ing`] }),
        syntheticPrinting(6, { legalities: { standard: "legal", [key]: "legal" } }),
        // A digital-only printing keeps its keywords and set for kw: and the print counts.
        syntheticPrinting(7, { digital: true, keywords: [`Fly${bad}ing`] }),
        syntheticPrinting(8, { digital: true, set: `m${bad}11` }),
        // Failing the shape check under such a key: the problem names the key as JSON.
        syntheticPrinting(9, { legalities: { [key]: 5 } }),
        // Scryfall's prices aren't kept, so they may hold anything.
        syntheticPrinting(10, { prices: { usd: `1${bad}` } }),
      ];
      const result = await load(fakeScryfall({ lines: [...fixtureLines, ...lines] }));

      expect(result.counts.printings?.added).toBe(PAPER_PRINTINGS + 1);
      expect(result.counts.oddRecords?.map(({ id, problem }) => ({ id, problem }))).toEqual([
        { id: syntheticId(1), problem: `artist: ${refused}` },
        { id: syntheticId(2), problem: `card_faces.0.artist: ${refused}` },
        { id: syntheticId(3), problem: `new_field: ${refused}` },
        { id: syntheticId(4), problem: `new_field.inner.0.${shownKey}: ${refused}` },
        { id: syntheticId(5), problem: `keywords.0: ${refused}` },
        { id: syntheticId(6), problem: `legalities.${shownKey}: ${refused}` },
        { id: syntheticId(7), problem: `keywords.0: ${refused}` },
        { id: syntheticId(8), problem: `set: ${refused}` },
        {
          id: syntheticId(9),
          problem: `legalities.${shownKey}: Invalid input: expected string, received number`,
        },
      ]);
      expect(await printing(syntheticId(10))).toBeDefined();
      expect(await keywords()).not.toContain(`Fly${bad}ing`);
      const [logged] = await runs();
      expect(logged?.counts).toEqual(JSON.parse(JSON.stringify(result.counts)));
    },
  );

  it("stores escaped backslashes and characters outside the Basic Multilingual Plane as they are", async () => {
    const artist = '\\u0000 \\ud800 \\\\ \\"';
    const bolt = { ...JSON.parse(line(ids.bolt)), artist, flavor_text: "\u{1F600} \u{1F600}" };
    // The first as an escaped pair, the second written out, as JSON.stringify writes it.
    const escaped = JSON.stringify(bolt).replace("\u{1F600}", "\\ud83d\\ude00");
    expect(escaped).toContain("\\ud83d\\ude00 \u{1F600}");
    const result = await load(fakeScryfall({ lines: [escaped] }));
    expect(result.counts.oddRecords).toEqual([]);
    expect((await printing(ids.bolt))?.data).toMatchObject({
      artist,
      flavor_text: bolt.flavor_text,
    });
  });

  it.each(unstorable)(
    "keeps a stored printing as it was when it comes back with %s, and applies the file's other changes",
    async (_, bad) => {
      const fake = fakeScryfall();
      await load(fake);
      const bolt = await printing(ids.bolt);
      const lines = fixtureLines.map((text) => {
        const changes =
          text === line(ids.bolt)
            ? { name: "Changed", artist: `a${bad}b` }
            : text === line(ids.split)
              ? { new_field: 1 }
              : undefined;
        return changes ? JSON.stringify({ ...JSON.parse(text), ...changes }) : text;
      });
      const saved = (await load(nextFile(fake, { lines }))).counts;
      expect(saved.printings).toEqual({ ...nothing, changed: 1 });
      expect(saved.oddRecords).toMatchObject([{ id: ids.bolt, problem: `artist: ${refused}` }]);
      expect(await printing(ids.bolt)).toEqual(bolt);
      expect((await printing(ids.split))?.data.new_field).toBe(1);
    },
  );

  const badArtists = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      syntheticPrinting(i + 1, { artist: `a${unstorable[i % 3]![1]}b` }),
    );

  it("skips 10 such printings and loads the rest", async () => {
    const result = await load(fakeScryfall({ lines: [...fixtureLines, ...badArtists(10)] }));
    expect(result.counts.printings?.added).toBe(PAPER_PRINTINGS);
    expect(result.counts.oddRecords).toHaveLength(10);
  });

  it("fails at the 11th, changing nothing, and logs what it read", async () => {
    const fake = fakeScryfall();
    await load(fake);
    const before = await printings();
    fake.state.lines = [...fixtureLines.slice(1), ...badArtists(11)];
    fake.state.symbols = fixtureSymbolList.data.slice(1);

    const outcome = await run(fake, { force: true });
    if (outcome.status !== "failed") throw new Error(`the run ${outcome.status}`);
    expect(outcome.error).toMatch(/^more than 10 odd records.*\): artist: has U\+0000/);
    expect(await printings()).toEqual(before);
    expect(await missingCount(cardSymbol)).toBe(0);
    const failed = await lastRun();
    expect(failed).toMatchObject({ status: "failed", error: outcome.error });
    expect((failed?.counts as { oddRecords: unknown[] }).oddRecords).toHaveLength(11);
    expect(failed?.counts.oddRecords).toEqual(
      JSON.parse(JSON.stringify(outcome.counts.oddRecords)),
    );
  });

  const setWith = (code: string, changes: Record<string, unknown>) =>
    fixtureSetList.data.map((set) => (set.code === code ? { ...set, ...changes } : set));
  const symbolWith = (symbol: string, changes: Record<string, unknown>) =>
    fixtureSymbolList.data.map((entry) =>
      entry.symbol === symbol ? { ...entry, ...changes } : entry,
    );
  const landTypes = (data: string[]) => {
    const catalog = { ...fixtureTypeCatalogs["land-types"], total_values: data.length, data };
    return { ...fixtureTypeCatalogs, "land-types": catalog };
  };
  const listCases: [string, Partial<FakeScryfallState>, string][] = [
    [
      "a set's name",
      { sets: setWith("m11", { name: "Magic\u00002011" }) },
      `Scryfall set list: set 'm11': name: ${refused}`,
    ],
    [
      "a key inside a set",
      { sets: setWith("m11", { new_field: { "k\ud800": 1 } }) },
      `Scryfall set list: set 'm11': new_field."k\\ud800": ${refused}`,
    ],
    [
      "a set's code",
      { sets: setWith("m11", { code: "m\udc0011" }) },
      `Scryfall set list: set "m\\udc0011": code: ${refused}`,
    ],
    [
      "a symbol's text",
      { symbols: symbolWith("{T}", { english: "tap\udfff" }) },
      `Scryfall symbol list: symbol '{T}': english: ${refused}`,
    ],
    [
      "a symbol itself",
      { symbols: symbolWith("{T}", { symbol: "{T\u0000}" }) },
      `Scryfall symbol list: symbol "{T\\u0000}": symbol: ${refused}`,
    ],
    [
      "a type with U+0000",
      { catalogs: landTypes(["Desert", "For\u0000est"]) },
      `Scryfall type catalog land-types: data.1: ${refused}`,
    ],
    // Sent as text, which jsonb doesn't check, half of a pair would be stored as U+FFFD.
    [
      "a type with half of a pair",
      { catalogs: landTypes(["Desert", "Is\udfffland"]) },
      `Scryfall type catalog land-types: data.1: ${refused}`,
    ],
    [
      "a type listed twice",
      { catalogs: landTypes(["Desert", "\ud800", "\ud800"]) },
      `Scryfall type catalog land-types: data.1: ${refused}; data.2: ${refused}; data: "lists \\ud800 twice"`,
    ],
  ];

  it.each(listCases)(
    "fails the run at %s, changing nothing and logging why",
    async (_, change, error) => {
      const fake = fakeScryfall();
      await load(fake);
      const stored = async () => ({
        printings: await printings(),
        sets: await sets(),
        types: await storedTypeCounts(),
      });
      const before = await stored();
      Object.assign(fake.state, change);

      expect(await run(fake, { force: true })).toMatchObject({ status: "failed", error });
      expect(await stored()).toEqual(before);
      expect(await lastRun()).toMatchObject({ status: "failed", error });
    },
  );

  it("fails the run when the card file's address can't be stored, logging why", async () => {
    const fake = fakeScryfall();
    const fetch: typeof fake.fetch = async (input, init) => {
      const response = await fake.fetch(input, init);
      if (!String(input).endsWith("/bulk-data/default_cards")) return response;
      const listing = (await response.json()) as { jsonl_download_uri: string };
      return Response.json({
        ...listing,
        jsonl_download_uri: `${listing.jsonl_download_uri}\u0000`,
      });
    };
    const error = `Scryfall bulk listing: jsonl_download_uri: ${refused}`;
    expect(await run({ ...fake, fetch })).toMatchObject({ status: "failed", error });
    expect(await lastRun()).toMatchObject({ status: "failed", fileUri: null, error });
    expect(await printings()).toEqual([]);
  });

  it("leaves out a digital-only set whatever its text, as it stores none of it", async () => {
    const sets = fixtureSetList.data.map((set) => (set.digital ? { ...set, name: "\u0000" } : set));
    const result = await load(fakeScryfall({ sets }));
    expect(result.counts.sets).toEqual({ ...nothing, added: PAPER_SETS });
  });
});

// Scryfall's January 2027 image change (research note §6): pictures are shown from the
// WebP links, so a printing that loses one is an odd record (decision 39).
describe("picture links", () => {
  type Pictures = Record<string, string>;
  const bolt = JSON.parse(line(ids.bolt)) as { image_uris: Pictures };
  const without = (pictures: Pictures, key: string) =>
    Object.fromEntries(Object.entries(pictures).filter(([name]) => name !== key));

  it("skips a printing missing its grid link as an odd record", async () => {
    const result = await load(
      fakeScryfall({
        lines: [
          ...fixtureLines,
          syntheticPrinting(1, { image_uris: without(bolt.image_uris, "grid") }),
        ],
      }),
    );
    expect(result.counts.printings?.added).toBe(PAPER_PRINTINGS);
    expect(result.counts.oddRecords).toMatchObject([
      { id: syntheticId(1), problem: /^image_uris\.grid: / },
    ]);
  });

  it("checks each face's picture links on a two-faced printing", async () => {
    const transform = JSON.parse(line(ids.transform)) as {
      card_faces: [{ image_uris: Pictures }, { image_uris: Pictures }];
    };
    const [front, back] = transform.card_faces;
    const result = await load(
      fakeScryfall({
        lines: [
          ...fixtureLines,
          JSON.stringify({
            ...transform,
            id: syntheticId(1),
            collector_number: "s1",
            card_faces: [front, { ...back, image_uris: without(back.image_uris, "display") }],
          }),
        ],
      }),
    );
    expect(result.counts.printings?.added).toBe(PAPER_PRINTINGS);
    expect(result.counts.oddRecords).toMatchObject([
      { id: syntheticId(1), problem: /^card_faces\.1\.image_uris\.display: / },
    ]);
  });

  it("loads a printing with no picture links, on the card or on its faces", async () => {
    // Like the 162 art series cards with no pictures yet (research note §2.4).
    const artSeries = fixtureLines.find((each) => each.includes('"layout":"art_series"'))!;
    const parsed = JSON.parse(artSeries) as { card_faces: object[] };
    const result = await load(
      fakeScryfall({
        lines: [
          ...fixtureLines,
          syntheticPrinting(1, { image_uris: undefined }),
          JSON.stringify({
            ...parsed,
            id: syntheticId(2),
            collector_number: "s2",
            card_faces: parsed.card_faces.map((face) => ({ ...face, image_uris: undefined })),
          }),
        ],
      }),
    );
    expect(result.counts.oddRecords).toEqual([]);
    expect(result.counts.printings?.added).toBe(PAPER_PRINTINGS + 2);
  });

  it("fails, changing nothing, when more than 10 printings lose a picture link", async () => {
    const fake = fakeScryfall();
    await load(fake);
    fake.state.lines = [
      ...fixtureLines.slice(1),
      ...Array.from({ length: 11 }, (_, i) =>
        syntheticPrinting(i + 1, { image_uris: without(bolt.image_uris, "thumb") }),
      ),
    ];

    expect(await run(fake, { force: true })).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/more than 10 odd records.*image_uris\.thumb: /),
    });
    expect(await missingCount(cardPrinting)).toBe(0);
  });
});

describe("a set list that repeats a page", () => {
  const first = "https://api.scryfall.com/sets";
  const second = "https://api.scryfall.com/sets?page=2";

  // The fake, with its set list answered from `links`: each page holds its share of the
  // sets and links to the page beside it, or to none. It answers three asks for a page at
  // most and a 404 after them, so a run that keeps following the links still stops.
  function withSetPages(
    fake: ReturnType<typeof fakeScryfall>,
    links: Record<string, string | null>,
  ): ReturnType<typeof fakeScryfall> {
    const pages = Object.keys(links);
    const size = Math.ceil(fake.state.sets.length / pages.length);
    let asked = 0;
    const fetch: typeof fake.fetch = async (input, init) => {
      const response = await fake.fetch(input, init);
      const url = String(input);
      if (!(url in links)) return response;
      if (++asked > 3) return new Response("no more pages", { status: 404 });
      const next = links[url];
      const index = pages.indexOf(url);
      return Response.json({
        object: "list",
        has_more: next !== null,
        ...(next && { next_page: next }),
        data: fake.state.sets.slice(index * size, (index + 1) * size),
      });
    };
    return { ...fake, fetch };
  }

  it.each<{ pages: string; links: Record<string, string | null>; problem: string }>([
    { pages: "A to A", links: { [first]: first }, problem: `page 1 links back to ${first}` },
    {
      pages: "A to its own empty query and fragment",
      links: { [first]: first + "?#first" },
      problem: `page 1 links back to ${first}`,
    },
    {
      pages: "A to its own fragment containing NUL",
      links: { [first]: first + "#bad\0fragment" },
      problem: `page 1 links back to ${first}`,
    },
    {
      pages: "A to B to A",
      links: { [first]: second, [second]: first },
      problem: `page 2 links back to ${first}`,
    },
  ])(
    "fails at $pages, naming the list and asking for each page once, and changes nothing",
    async ({ links, problem }) => {
      const fake = fakeScryfall();
      await load(fake);
      const stored = async () => ({ printings: await printings(), sets: await sets() });
      const before = await stored();
      // A new card file the run would have loaded, had the set list been whole.
      nextFile(fake, { lines: [...fixtureLines.slice(1), syntheticPrinting(1)] });
      fake.requests.length = 0;

      const outcome = await run(withSetPages(fake, links));
      expect(fake.requests.map((request) => request.url)).toEqual([
        "https://api.scryfall.com/bulk-data/default_cards",
        ...Object.keys(links),
      ]);
      const error = `Scryfall set list: ${problem}, already read`;
      expect(outcome).toMatchObject({ status: "failed", error });
      expect(await stored()).toEqual(before);
      expect((await runs()).map(({ status, error }) => ({ status, error }))).toEqual([
        { status: "succeeded", error: null },
        { status: "failed", error },
      ]);
    },
  );

  it("loads a set list over two pages, asking for each once", async () => {
    const fake = fakeScryfall();
    const result = await load(withSetPages(fake, { [first]: second, [second]: null }));
    expect(result.counts.sets).toEqual({ ...nothing, added: PAPER_SETS });
    expect(await sets()).toHaveLength(PAPER_SETS);
    expect(fake.requests.filter((request) => request.url.startsWith(first))).toHaveLength(2);
  });
});

describe("--check", () => {
  const check = (fake: ReturnType<typeof fakeScryfall>) =>
    checkScryfall(createHttpClient({ fetch: fake.fetch, sleep: async () => {} }));

  it("reads Scryfall's files and reports what it read, writing nothing", async () => {
    // Two printings in sets Scryfall doesn't list, and one odd record.
    const fake = fakeScryfall({
      lines: [
        ...fixtureLines,
        syntheticPrinting(1, { set: "zzz" }),
        syntheticPrinting(2, { set: "aaa" }),
        '{"id": 1}',
      ],
    });
    const report = await check(fake);

    expect(report).toMatchObject({
      fileUri: "https://data.scryfall.io/default-cards/default-cards-2026-10-28.jsonl.gz",
      fileUpdatedAt: "2026-10-28T09:05:49.381+00:00",
      lines: 21,
      kept: PAPER_PRINTINGS + 2,
      digitalSkipped: 2,
      withoutTcgplayerProductId: 2,
      oddRecords: [
        { file: "default-cards.jsonl", line: 21, problem: expect.stringMatching(/^id: /) },
      ],
      sets: PAPER_SETS,
      symbols: SYMBOLS,
      // Counted from Scryfall's own answers (Nov 1, 2026): 561 types.
      types: {
        "card-types": 19,
        supertypes: 7,
        "artifact-types": 21,
        "battle-types": 1,
        "creature-types": 377,
        "enchantment-types": 13,
        "land-types": 18,
        "planeswalker-types": 99,
        "spell-types": 6,
      },
      setsNotListed: ["aaa", "zzz"],
    });
    expect(report.compressedBytes).toBeGreaterThan(0);
    expect(report.peakMemoryMb).toBeGreaterThan(0);
    // Each of Scryfall's files asked for once, as the run asks for them (decision 36).
    expect(fake.requests.map((request) => request.url)).toEqual([
      "https://api.scryfall.com/bulk-data/default_cards",
      "https://api.scryfall.com/sets",
      "https://api.scryfall.com/symbology",
      ...TYPE_CATALOGS.map((name) => `https://api.scryfall.com/catalog/${name}`),
      report.fileUri,
    ]);
    for (const request of fake.requests) expect(request.userAgent).toBe(userAgent);
    expect(await runs()).toEqual([]);
    expect(await printings()).toEqual([]);
  });

  it("reads a printing ID on more than one line as the run does", async () => {
    const renamed = changedLine(ids.bolt, { name: "Changed" });
    const lines = [
      ...fixtureLines,
      line(ids.split),
      renamed,
      syntheticPrinting(1),
      syntheticPrinting(1),
    ];
    const fake = fakeScryfall({ lines });
    const report = await check(fake);
    expect(report).toMatchObject({
      lines: 22,
      kept: PAPER_PRINTINGS,
      repeated: 3,
      digitalSkipped: 2,
      oddRecords: [
        {
          file: "default-cards.jsonl",
          line: lines.indexOf(line(ids.bolt)) + 1,
          id: ids.bolt,
          problem: "line 20 has this printing ID too, with other data",
        },
      ],
    });
    const { lines: read, kept, repeated, digitalSkipped, oddRecords } = (await load(fake)).counts;
    expect({ lines: read, kept, repeated, digitalSkipped, oddRecords }).toEqual({
      lines: report.lines,
      kept: report.kept,
      repeated: report.repeated,
      digitalSkipped: report.digitalSkipped,
      oddRecords: report.oddRecords,
    });
  });

  it("reads the card file as the run does", async () => {
    const fake = fakeScryfall({ lines: [...fixtureLines, '{"id": 1}'] });
    const report = await check(fake);
    const { lines, kept, digitalSkipped, withoutTcgplayerProductId, oddRecords } = (
      await load(fake)
    ).counts;
    expect({ lines, kept, digitalSkipped, withoutTcgplayerProductId, oddRecords }).toEqual({
      lines: report.lines,
      kept: report.kept,
      digitalSkipped: report.digitalSkipped,
      withoutTcgplayerProductId: report.withoutTcgplayerProductId,
      oddRecords: report.oddRecords,
    });
  });
});

// The command itself, its downloads answered by the fake Scryfall (test/fake-downloads.ts)
// and its run on the worker's database: what it prints and its exit code.
// Each command takes 1 to 3 seconds to start and run, more on a loaded machine.
describe.runIf(hasRealPostgres)("npm run import:scryfall", { timeout: 30_000 }, () => {
  const importScryfallCommand = async (args: string[], scryfall = {}) => {
    const ran = await runCommand("src/imports/scryfall.ts", args, { downloads: { scryfall } });
    return { ...ran, stdout: steadyOutput(ran.stdout) };
  };
  const fileUri = "https://data.scryfall.io/default-cards/default-cards-2026-10-28.jsonl.gz";
  const types =
    "561 known to t: (card-types 19, supertypes 7, artifact-types 21, battle-types 1, creature-types 377, enchantment-types 13, land-types 18, planeswalker-types 99, spell-types 6)";
  const none = "0 added, 0 changed, 0 marked missing, 0 came back";
  // A printing whose rarity isn't text: an odd record.
  const oddLine = (n: number) => syntheticPrinting(n, { rarity: 7 });
  const badRarity = "rarity: Invalid input: expected string, received number";

  it("with --check, reports what it read with every value in one column, and writes nothing", async () => {
    const bytes = gzipSync(fixtureLines.join("\n") + "\n").length;
    expect(await importScryfallCommand(["--check"])).toEqual({
      status: 0,
      stdout: [
        "import:scryfall --check (nothing written)",
        `  file              ${fileUri} (${bytes} bytes)`,
        "  lines read        18",
        `  kept              ${PAPER_PRINTINGS}`,
        "  repeated          0 lines with a printing ID read before",
        "  digital-only      2 skipped",
        "  no TCGplayer      2",
        "  odd records       0",
        `  sets              ${PAPER_SETS} (digital-only left out)`,
        `  symbols           ${SYMBOLS}`,
        `  types             ${types}`,
        "  sets not listed   0",
        "  peak memory       N MB",
        "",
      ].join("\n"),
      stderr: "",
    });
    expect(await printings()).toEqual([]);
  });

  it("prints what a run loaded with every value in one column, each odd record as a warning, then a night with no newer file", async () => {
    expect(await importScryfallCommand([], { lines: [oddLine(1), ...fixtureLines] })).toEqual({
      status: 0,
      stdout: [
        `import:scryfall: succeeded, ${fileUri}`,
        `  printings   ${PAPER_PRINTINGS} added, 0 changed, 0 marked missing, 0 came back`,
        `  sets        ${PAPER_SETS} added, 0 changed, 0 marked missing, 0 came back`,
        `  symbols     ${SYMBOLS} added, 0 changed, 0 marked missing, 0 came back`,
        `  types       ${types}`,
        "  keywords    5 known to kw:",
        "  digital     2 digital-only kept for the print counts",
        "  19 lines, 0 with a printing ID read before, 2 digital-only skipped, 1 odd records skipped",
        "  peak memory N MB",
        "",
      ].join("\n"),
      stderr: `  warning: default-cards.jsonl line 1 (${syntheticId(1)}): ${badRarity}\n`,
    });
    expect(await importScryfallCommand([])).toEqual({
      status: 0,
      stdout: [
        `import:scryfall: unchanged, ${fileUri}`,
        "  printings   card file unchanged; left alone",
        `  sets        ${none}`,
        `  symbols     ${none}`,
        `  types       ${types}`,
        "  peak memory N MB",
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  it("exits with 1 in one line when the run fails, and changes nothing", async () => {
    const odd = Array.from({ length: 11 }, (_, i) => oddLine(i + 1));
    const first = [1, 2, 3].map(
      (n) => `default-cards.jsonl line ${n} (${syntheticId(n)}): ${badRarity}`,
    );
    expect(await importScryfallCommand([], { lines: [...odd, ...fixtureLines] })).toEqual({
      status: 1,
      stdout: "",
      stderr: `import:scryfall: more than 10 odd records, so the format may have changed; nothing was changed. First problems: ${first.join("; ")}\n`,
    });
    expect(await printings()).toEqual([]);
  });
});

// A card file deleted or cut short after it was downloaded, before it is read, in a process
// of its own: a stream error nothing listens for stops the process, where the run must
// fail and be logged (test/damaged-download.ts).
// It is read again for its repeated printing ID (decision 143), and fails the same when
// spoiled after its first reading.
describe.runIf(hasRealPostgres)("a card file that can't be read", { timeout: 30_000 }, () => {
  const next = {
    updatedAt: "2026-10-29T09:05:49.381+00:00",
    lines: [...fixtureLines, syntheticPrinting(1), syntheticPrinting(1)],
  };
  const missing = /^ENOENT: no such file or directory, open '.*default-cards\.jsonl\.gz'$/;
  const cutShort = /^unexpected end of file$/;

  it.each([
    ["deleted", "missing", "saved", missing],
    ["cut short", "truncated", "saved", cutShort],
    ["deleted before it is read again", "missing", "read once", missing],
    ["cut short before it is read again", "truncated", "read once", cutShort],
  ] as const)(
    "%s, fails the run and logs it, changing nothing and leaving no download behind; a retry loads it",
    async (_, damage, when, error) => {
      await load(fakeScryfall());
      const stored = async () => ({ printings: await printings(), sets: await sets() });
      const before = await stored();

      const failed = await runDamagedImport("scryfall", damage, { scryfall: next }, when);
      expect(failed.outcome).toMatchObject({
        status: "failed",
        error: expect.stringMatching(error),
      });
      expect(failed.leftovers).toEqual([]);
      expect(await stored()).toEqual(before);
      expect((await runs()).map((run) => run.status)).toEqual(["succeeded", "failed"]);

      const retried = await runDamagedImport("scryfall", undefined, { scryfall: next });
      expect(retried.outcome).toMatchObject({ status: "succeeded", counts: { repeated: 1 } });
      expect(await printing(syntheticId(1))).toBeDefined();
    },
  );
});
