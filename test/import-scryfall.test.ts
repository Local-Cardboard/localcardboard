import { asc, desc, eq, isNotNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cardKeyword,
  cardPrinting,
  cardSet,
  cardSymbol,
  digitalPrinting,
  importRun,
} from "@/db/schema";
import { tooManyMissing } from "@/db/scryfall";
import { userAgent } from "@/lib/http-client";
import { createScryfallClient } from "@/lib/scryfall/client";
import { importScryfall, type ImportOptions } from "@/lib/scryfall/import";
import { openTestDatabase, resetScryfall, testStager, type TestDatabase } from "./db";
import {
  fakeScryfall,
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
    client: createScryfallClient({ fetch: fake.fetch, sleep: async () => {}, minApiIntervalMs: 0 }),
    stageRows: testStager(database),
    ...options,
  });
}

const printings = () =>
  database.db.select().from(cardPrinting).orderBy(asc(cardPrinting.scryfallId));
const printing = async (id: string) =>
  (await database.db.select().from(cardPrinting).where(eq(cardPrinting.scryfallId, id)))[0];
const sets = () => database.db.select().from(cardSet).orderBy(asc(cardSet.scryfallId));
const runs = () => database.db.select().from(importRun).orderBy(asc(importRun.id));
const missingCount = async (table: typeof cardPrinting | typeof cardSymbol) =>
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

describe("importScryfall", () => {
  it("loads every paper printing, set and symbol on the first run", async () => {
    const result = await run(fakeScryfall());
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
    const result = await run(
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
      LEFT JOIN card_set s ON s.code = p.set_code
      WHERE s.code IS NULL`);
    expect(orphans).toEqual([]);
  });

  it("changes nothing when the same data comes again", async () => {
    const fake = fakeScryfall();
    await run(fake);
    const before = await printings();
    const again = await run(fake, { force: true });
    expect(again.counts).toMatchObject({ printings: nothing, sets: nothing, symbols: nothing });
    expect(await printings()).toEqual(before);
  });

  it("skips the card file when it hasn't changed, but still refreshes sets and symbols", async () => {
    const fake = fakeScryfall();
    await run(fake);
    fake.state.symbols = [
      ...fixtureSymbolList.data,
      { symbol: "{NEW}", english: "a new symbol", represents_mana: false, svg_uri: null },
    ];
    fake.requests.length = 0;

    const result = await run(fake);
    expect(result.status).toBe("unchanged");
    expect(result.counts.printings).toBeNull();
    expect(result.counts.symbols).toEqual({ ...nothing, added: 1 });
    expect(
      fake.requests.some((request) => request.url.startsWith("https://data.scryfall.io/")),
    ).toBe(false);
    expect((await runs()).map((r) => r.status)).toEqual(["succeeded", "unchanged"]);
  });

  it("loads an unchanged card file anyway with --force", async () => {
    const fake = fakeScryfall();
    await run(fake);
    const result = await run(fake, { force: true });
    expect(result.status).toBe("succeeded");
    expect(result.counts.printings).toEqual(nothing);
  });

  it("skips an older card file, as a stale listing might offer, and keeps the newer printings", async () => {
    const fake = fakeScryfall();
    await run(fake);
    const before = await printings();
    // The day before's file, from before the split card was added.
    fake.state.updatedAt = "2026-10-27T09:05:00.000+00:00";
    fake.state.lines = fixtureLines.filter((l) => l !== line(ids.split));
    fake.requests.length = 0;

    const result = await run(fake);
    expect(result.status).toBe("unchanged");
    expect(result.counts.printings).toBeNull();
    expect(
      fake.requests.some((request) => request.url.startsWith("https://data.scryfall.io/")),
    ).toBe(false);
    expect(await printings()).toEqual(before);

    // The next night's listing is back to the file already loaded: skipped too.
    fake.state.updatedAt = "2026-10-28T09:05:49.381+00:00";
    fake.state.lines = fixtureLines;
    expect((await run(fake)).status).toBe("unchanged");
    expect((await runs()).map((r) => r.status)).toEqual(["succeeded", "unchanged", "unchanged"]);
  });

  it("updates only the printing that changed", async () => {
    const fake = fakeScryfall();
    await run(fake);
    const before = await printing(ids.split);
    const bolt = JSON.parse(line(ids.bolt));
    fake.state.lines = fixtureLines.map((l) =>
      l === line(ids.bolt) ? JSON.stringify({ ...bolt, tcgplayer_id: 99999 }) : l,
    );
    fake.state.updatedAt = "2026-10-29T09:05:00.000+00:00";

    const result = await run(fake);
    expect(result.counts.printings).toEqual({ ...nothing, changed: 1 });
    expect(await printing(ids.bolt)).toMatchObject({ tcgplayerId: 99999 });
    expect(await printing(ids.split)).toEqual(before);
  });

  it("marks a dropped printing missing, and clears it when the printing comes back", async () => {
    const fake = fakeScryfall();
    await run(fake);
    fake.state.lines = fixtureLines.filter((l) => l !== line(ids.bolt));
    fake.state.updatedAt = "2026-10-29T09:05:00.000+00:00";
    expect((await run(fake)).counts.printings).toEqual({ ...nothing, markedMissing: 1 });
    expect((await printing(ids.bolt))?.missingSince).not.toBeNull();

    fake.state.lines = fixtureLines;
    fake.state.updatedAt = "2026-10-30T09:05:00.000+00:00";
    expect((await run(fake)).counts.printings).toEqual({ ...nothing, returned: 1 });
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
    await run(fakeScryfall());
    const withoutVigilance = fixtureLines.map((each) =>
      each.includes('"Vigilance"') ? each.replace('["Vigilance"]', "[]") : each,
    );
    await run(
      fakeScryfall({ lines: withoutVigilance, updatedAt: "2026-10-29T09:05:49.381+00:00" }),
    );
    expect(await keywords()).toEqual(["Flash", "Flying", "Storm", "Transform"]);
  });

  it("leaves the keywords alone when the card file hasn't changed", async () => {
    await run(fakeScryfall());
    await run(fakeScryfall());
    expect(await keywords()).toEqual(["Flash", "Flying", "Storm", "Transform", "Vigilance"]);
  });

  it("keeps what the print counts read of each digital-only printing, rebuilt from each run's card file", async () => {
    // Kemba's Outfitter, on Arena alone, and Saru, a preview no game lists yet.
    const result = await run(fakeScryfall());
    expect(result.counts.digitalPrintings).toBe(2);
    const kemba = {
      scryfallId: ids.digital,
      oracleId: "cbf8d277-35b7-4047-b17e-677a73c874f2",
      setCode: "yone",
      variation: false,
    };
    const saru = {
      scryfallId: ids.notInPaper,
      oracleId: "b6a21e53-6f62-4874-b9cc-84ae177a0da6",
      setCode: "trk",
      variation: false,
    };
    expect(await digitalPrintings()).toEqual([kemba, saru]);

    // Saru reaches paper: it is a printing like any other, and no longer one of these.
    const inPaper = JSON.stringify({ ...JSON.parse(line(ids.notInPaper)), games: ["paper"] });
    const lines = fixtureLines.map((each) => (each.includes(ids.notInPaper) ? inPaper : each));
    await run(fakeScryfall({ lines, updatedAt: "2026-10-29T09:05:49.381+00:00" }));
    expect(await digitalPrintings()).toEqual([kemba]);
    expect(await printing(ids.notInPaper)).toBeDefined();

    // An unchanged card file leaves them alone.
    await run(fakeScryfall({ lines, updatedAt: "2026-10-29T09:05:49.381+00:00" }));
    expect(await digitalPrintings()).toEqual([kemba]);
  });

  it("keeps a digital-only printing that turns odd as it was, as it keeps an odd paper printing", async () => {
    await run(fakeScryfall());
    const odd = JSON.stringify({ ...JSON.parse(line(ids.digital)), set: "" });
    const lines = fixtureLines.map((each) => (each.includes(ids.digital) ? odd : each));
    await run(fakeScryfall({ lines, updatedAt: "2026-10-29T09:05:49.381+00:00" }));
    expect((await digitalPrintings()).map((row) => row.setCode)).toEqual(["yone", "trk"]);
  });

  it("keeps Scryfall's type catalogs for t:, asked for as its other API requests are", async () => {
    const fake = fakeScryfall();
    const result = await run(fake);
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

  it("refreshes the type catalogs on every run, even when the card file hasn't changed", async () => {
    const fake = fakeScryfall();
    await run(fake);
    const battleTypes = fixtureTypeCatalogs["battle-types"]!;
    fake.state.catalogs = {
      ...fixtureTypeCatalogs,
      "battle-types": { ...battleTypes, total_values: 1, data: ["Skirmish"] },
    };
    const result = await run(fake);
    expect(result.status).toBe("unchanged");
    expect(result.counts.types?.["battle-types"]).toBe(1);
    expect(await typesIn("battle-types")).toEqual(["Skirmish"]);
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
  ])("changes nothing and logs the failure when a type catalog %s", async (_, change, error) => {
    const fake = fakeScryfall();
    await run(fake);
    const before = await storedTypeCounts();
    fake.state.catalogs = {
      ...fixtureTypeCatalogs,
      "land-types": { ...fixtureTypeCatalogs["land-types"]!, ...change },
    };
    fake.state.updatedAt = "2026-10-29T09:05:00.000+00:00";
    fake.requests.length = 0;

    await expect(run(fake)).rejects.toThrow(error);
    // Before any database work, so the card file was never downloaded.
    expect(
      fake.requests.some((request) => request.url.startsWith("https://data.scryfall.io/")),
    ).toBe(false);
    expect(await storedTypeCounts()).toEqual(before);
    expect((await runs()).map((r) => r.status)).toEqual(["succeeded", "failed"]);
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

describe("the safety brake", () => {
  it("trips above 1% and at 5 rows or more", () => {
    expect(tooManyMissing(10, 1000)).toBe(false);
    expect(tooManyMissing(11, 1000)).toBe(true);
    expect(tooManyMissing(1001, 100_000)).toBe(true);
    expect(tooManyMissing(4, 84)).toBe(false);
    expect(tooManyMissing(5, 84)).toBe(true);
  });

  // Imports 1,000 extra printings four times: about 3 s alone, past 5 s when the whole
  // suite shares the machine.
  it(
    "lets 1% of printings go, stops at more, and --allow-missing lets it through",
    { timeout: 15_000 },
    async () => {
      const many = [...fixtureLines, ...syntheticLines(1000)];
      const fake = fakeScryfall({ lines: many });
      await run(fake);
      const present = PAPER_PRINTINGS + 1000;

      fake.state.lines = many.slice(0, -10);
      fake.state.updatedAt = "2026-10-29T09:05:00.000+00:00";
      expect((await run(fake)).counts.printings?.markedMissing).toBe(10);

      fake.state.lines = many.slice(0, -21);
      fake.state.updatedAt = "2026-10-30T09:05:00.000+00:00";
      await expect(run(fake)).rejects.toThrow(
        `safety brake: 11 of ${present - 10} printings (1.1%) would be marked missing`,
      );
      expect(await missingCount(cardPrinting)).toBe(10);
      const [failed] = await database.db
        .select()
        .from(importRun)
        .orderBy(desc(importRun.id))
        .limit(1);
      expect(failed).toMatchObject({
        status: "failed",
        error: expect.stringMatching(/^safety brake/),
      });

      const allowed = await run(fake, { allowMissing: true });
      expect(allowed.counts.printings?.markedMissing).toBe(11);
      expect(allowed.counts.brakeOverridden).toEqual([
        { table: "card_printing", missing: 11, present: present - 10 },
      ]);
      expect(await missingCount(cardPrinting)).toBe(21);
    },
  );

  it("doesn't trip on one vanished symbol, but does on five", async () => {
    const fake = fakeScryfall();
    await run(fake);
    fake.state.symbols = fixtureSymbolList.data.slice(1);
    expect((await run(fake)).counts.symbols.markedMissing).toBe(1);

    fake.state.symbols = fixtureSymbolList.data.slice(6);
    await expect(run(fake)).rejects.toThrow(/safety brake: 5 of 83 symbols/);
    expect(await missingCount(cardSymbol)).toBe(1);
  });

  it("doesn't trip on 4 dropped printings of 16, but does on 5", async () => {
    const fake = fakeScryfall();
    await run(fake);
    const paper = fixtureLines.filter(
      (l) => !l.includes(ids.digital) && !l.includes(ids.notInPaper),
    );
    fake.state.lines = paper.slice(4);
    fake.state.updatedAt = "2026-10-29T09:05:00.000+00:00";
    expect((await run(fake)).counts.printings?.markedMissing).toBe(4);
    fake.state.lines = paper.slice(9);
    fake.state.updatedAt = "2026-10-30T09:05:00.000+00:00";
    await expect(run(fake)).rejects.toThrow(/safety brake: 5 of 12 printings/);
  });
});

describe("failures", () => {
  const bad = (n: number) => Array.from({ length: n }, (_, i) => `{"id": ${i}}`);

  it("skips and lists up to 10 odd records, and loads the rest", async () => {
    const result = await run(fakeScryfall({ lines: [...fixtureLines, ...bad(10)] }));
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
    const result = await run(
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
    const result = await run(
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
    const result = await run(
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
    await run(fake);
    const bolt = await printing(ids.bolt);
    // A field of the wrong kind, plus a change that must not reach the database.
    const broken = (id: string) =>
      JSON.stringify({ ...JSON.parse(line(id)), name: "Changed", collector_number: 149 });

    // Bolt fails the check and the split card is dropped: only the split card goes missing.
    fake.state.lines = fixtureLines
      .filter((l) => l !== line(ids.split))
      .map((l) => (l === line(ids.bolt) ? broken(ids.bolt) : l));
    fake.state.updatedAt = "2026-10-29T09:05:00.000+00:00";
    const result = await run(fake);
    expect(result.counts.printings).toEqual({ ...nothing, markedMissing: 1 });
    expect(result.counts.oddRecords).toMatchObject([
      { id: ids.bolt, problem: /^collector_number: / },
    ]);
    expect(await printing(ids.bolt)).toEqual(bolt);

    // The split card comes back failing the check too: it stays missing.
    const split = await printing(ids.split);
    expect(split?.missingSince).not.toBeNull();
    fake.state.lines = [...fake.state.lines, broken(ids.split)];
    fake.state.updatedAt = "2026-10-30T09:05:00.000+00:00";
    expect((await run(fake)).counts.printings).toEqual(nothing);
    expect(await printing(ids.split)).toEqual(split);
  });

  it("changes nothing and logs the failure when there are more than 10 odd records", async () => {
    const fake = fakeScryfall();
    await run(fake);
    fake.state.lines = [...fixtureLines.slice(1), ...bad(11)];
    fake.state.symbols = fixtureSymbolList.data.slice(1);
    fake.state.updatedAt = "2026-10-29T09:05:00.000+00:00";

    await expect(run(fake)).rejects.toThrow(/more than 10 odd records/);
    expect(await missingCount(cardPrinting)).toBe(0);
    expect(await missingCount(cardSymbol)).toBe(0);
    const [, failed] = await runs();
    expect(failed).toMatchObject({
      status: "failed",
      fileUpdatedAt: new Date("2026-10-29T09:05:00.000Z"),
      error: expect.stringMatching(/more than 10 odd records.*default-cards\.jsonl line 18/),
    });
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
    fake.state.updatedAt = "2026-10-29T09:05:00.000+00:00";
    fake.requests.length = 0;

    await expect(run(fake)).rejects.toThrow(/^Scryfall set list: set 'm11': tcgplayer_id: /);
    // Before any database work, so the card file was never downloaded.
    expect(
      fake.requests.some((request) => request.url.startsWith("https://data.scryfall.io/")),
    ).toBe(false);
    expect(await printings()).toEqual(before);
    expect(await sets()).toEqual(setsBefore);
    expect((await runs()).map((r) => r.status)).toEqual(["succeeded", "failed"]);
  });

  it("changes nothing and logs the failure when Scryfall can't be reached", async () => {
    const result = run({
      ...fakeScryfall(),
      fetch: async () => new Response("down", { status: 503 }),
    });
    await expect(result).rejects.toThrow(/gave up after 4 tries \(HTTP 503\)/);
    expect(await printings()).toEqual([]);
    expect((await runs()).map((r) => r.status)).toEqual(["failed"]);
  });
});
