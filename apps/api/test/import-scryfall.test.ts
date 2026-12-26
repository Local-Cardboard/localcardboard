import { hash } from "node:crypto";
import { asc, eq, isNotNull, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  cardKeyword,
  cardPrinting,
  cardPrintingHash,
  cardSet,
  digitalPrinting,
  importRun,
} from "@/db/schema";
import { search } from "@/db/search/engine";
import type { ImportDb, StagingRow } from "@/db/staging";
import { findWrittenCards } from "@/db/written-cards";
import { userAgent, createHttpClient } from "@/lib/http-client";
import { TYPE_CATALOGS } from "@/lib/scryfall/api";
import { checkScryfall, importScryfall, type ImportOptions } from "@/lib/scryfall/import";
import { processPrintingLine } from "@/lib/scryfall/printings";
import { resetScryfall } from "./db";
import { dayAfter, expectPublication, withTestDatabase } from "./import-helpers";
import {
  fakeScryfall,
  type FakeScryfallState,
  fixtureLines,
  fixtureSetList,
  fixtureTypeCatalogs,
  ids,
  line,
  PAPER_PRINTINGS,
  PAPER_SETS,
  syntheticId,
  syntheticPrinting,
} from "./scryfall-fixtures";

const database = withTestDatabase(resetScryfall);

type Fake = ReturnType<typeof fakeScryfall>;
const clientFor = (fake: Fake) => createHttpClient({ fetch: fake.fetch, sleep: async () => {} });
const run = (fake: Fake, options: Partial<Pick<ImportOptions, "force" | "allowMissing">> = {}) =>
  importScryfall({ db: database.db, client: clientFor(fake), ...options });

async function load(...args: Parameters<typeof run>) {
  const outcome = await run(...args);
  if (outcome.status === "failed") throw new Error(outcome.error);
  return outcome;
}

// A fake Scryfall answering `state`, loaded once.
async function loaded(state?: Partial<FakeScryfallState>) {
  const fake = fakeScryfall(state);
  await load(fake);
  return fake;
}

// The next night's file: a day newer than the one the fake lists now, with `changes`
// made to what it answers.
function nextFile(fake: Fake, changes: Partial<FakeScryfallState> = {}) {
  Object.assign(fake.state, changes, { updatedAt: dayAfter(fake.state.updatedAt) });
  return fake;
}

const printings = () =>
  database.db.select().from(cardPrinting).orderBy(asc(cardPrinting.scryfallId));
const printing = async (id: string) =>
  (await database.db.select().from(cardPrinting).where(eq(cardPrinting.scryfallId, id)))[0];
const sets = () => database.db.select().from(cardSet).orderBy(asc(cardSet.scryfallId));
const setsCoded = (code: string) =>
  database.db.select().from(cardSet).where(eq(cardSet.code, code));
const stored = async () => ({ printings: await printings(), sets: await sets() });
const runs = () => database.db.select().from(importRun).orderBy(asc(importRun.id));
const missingCount = async (table: typeof cardPrinting | typeof cardSet) =>
  (await database.db.select().from(table).where(isNotNull(table.missingSince))).length;
const keywords = async () =>
  (await database.db.select().from(cardKeyword)).map((row) => row.keyword).sort();
const digitalPrintings = () =>
  database.db.select().from(digitalPrinting).orderBy(asc(digitalPrinting.scryfallId));
// Whether the run downloaded the card file.
const downloadedCards = (fake: Fake) =>
  fake.requests.some((request) => request.url.startsWith("https://data.scryfall.io/"));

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
// Counted from Scryfall's own answers (Nov 1, 2026): 561 types.
const TYPE_COUNTS = {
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

const nothing = { added: 0, changed: 0, markedMissing: 0, returned: 0 };
const only = (counts: Partial<typeof nothing>) => ({ ...nothing, ...counts });
const pick = <T extends object, K extends keyof T>(from: T, keys: readonly K[]) =>
  Object.fromEntries(keys.map((key) => [key, from[key]]));

// The fixture's reversible printing (both sides Jinnie Fay), and made-up copies of it
// with other sides.
const reversible = JSON.parse(line(ids.reversible)) as {
  name: string;
  card_faces: [object, object];
};
const reversibleWith = (n: number, faces: object[]) =>
  JSON.stringify({ ...reversible, id: syntheticId(n), card_faces: faces });
const boltOracleId = "4457ed35-7c10-48c8-9776-456485fdf070";

// A fixture printing's line with `changes` made to it.
const changedLine = (id: string, changes: Record<string, unknown>) =>
  JSON.stringify({ ...(JSON.parse(line(id)) as object), ...changes });
// The fixture's lines, with each printing named in `changes` changed so.
const withChanged = (changes: Record<string, Record<string, unknown>>) =>
  fixtureLines.map((each) => {
    const id = Object.keys(changes).find((key) => each === line(key));
    return id ? changedLine(id, changes[id]!) : each;
  });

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
  it("loads every paper printing and set on the first run", async () => {
    const result = await load(fakeScryfall());
    expect(result.status).toBe("succeeded");
    expect(result.counts).toMatchObject({
      printings: only({ added: PAPER_PRINTINGS }),
      sets: only({ added: PAPER_SETS }),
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
      oracleId: boltOracleId,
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

    expect((await setsCoded("tm21"))[0]).toMatchObject({
      name: "Core Set 2021 Tokens",
      setType: "token",
      parentSetCode: "m21",
    });
    expect((await setsCoded("isd"))[0]).toMatchObject({ blockCode: "isd", block: "Innistrad" });
    expect(await setsCoded("yone")).toEqual([]);

    // Stored as objects, not as JSON text wrapped in a string.
    const kinds = await database.rows<{ kind: string }>(sql`
      SELECT DISTINCT jsonb_typeof(data) AS kind FROM card_printing
      UNION SELECT DISTINCT jsonb_typeof(data) FROM card_set`);
    expect(kinds).toEqual([{ kind: "object" }]);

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
    const [front, back] = reversible.card_faces;
    const faces = [front, { ...back, oracle_id: boltOracleId }];
    await run(fakeScryfall({ lines: withChanged({ [ids.reversible]: { card_faces: faces } }) }));
    expect(await printing(ids.reversible)).toMatchObject({ oracleId: null });
  });

  it("stores edge-case printings' lookup columns exactly", async () => {
    const [front, back] = reversible.card_faces;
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

  it("derives lookup columns from the stored object", async () => {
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
    expect((await setsCoded("tm21x"))[0]).toMatchObject({
      name: "Changed Tokens",
      setType: "memorabilia",
      releasedAt: "2024-02-29",
      blockCode: "m21",
      block: "Core Set 2021",
      parentSetCode: null,
      tcgplayerId: 3,
      iconSvgUri: "https://svgs.scryfall.io/sets/changed.svg",
    });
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
    const fake = await loaded();
    await expectPublication(database, 1n, 1n);
    const before = await printings();
    expect((await load(fake, { force: true })).counts).toMatchObject({
      printings: nothing,
      sets: nothing,
    });
    expect(await printings()).toEqual(before);
    await expectPublication(database, 1n, 1n);
  });

  it("requests a full build for a new type or set on an unchanged card file, once per change", async () => {
    const fake = await loaded();
    fake.state.catalogs = {
      ...fixtureTypeCatalogs,
      "battle-types": { ...fixtureTypeCatalogs["battle-types"]!, data: ["Skirmish"] },
    };
    expect((await load(fake)).status).toBe("unchanged");
    expect(await storedTypeCounts()).toEqual(TYPE_COUNTS);
    expect(await typesIn("battle-types")).toEqual(["Skirmish"]);
    await expectPublication(database, 2n, 2n);
    fake.state.sets = fixtureSetList.data.map((set) =>
      set.code === "m11" ? { ...set, name: "Magic 2011 (renamed)" } : set,
    );
    expect((await load(fake)).status).toBe("unchanged");
    await expectPublication(database, 3n, 3n);
    expect((await load(fake)).status).toBe("unchanged");
    await expectPublication(database, 3n, 3n);
  });

  it("requests a full build when only digital print counts or keywords change", async () => {
    const fake = await loaded();
    const digital = { variation: true };
    const lines = withChanged({ [ids.digital]: digital });
    expect((await load(nextFile(fake, { lines }))).counts.printings).toEqual(nothing);
    await expectPublication(database, 2n, 2n);
    const keywords = withChanged({ [ids.digital]: { ...digital, keywords: ["Specialize"] } });
    expect((await load(nextFile(fake, { lines: keywords }))).counts.printings).toEqual(nothing);
    await expectPublication(database, 3n, 3n);
  });

  it("leaves an unchanged card file unread, but still refreshes sets and types, and logs the run as unchanged", async () => {
    const fake = fakeScryfall();
    await run(fake);
    const before = await printings();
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
      sets: only({ changed: 1 }),
      types: expect.objectContaining({ "battle-types": 1 }),
      peakMemoryMb: expect.any(Number),
    };
    expect(result).toEqual({ status: "unchanged", fileUri: expect.any(String), counts });
    expect(downloadedCards(fake)).toBe(false);
    expect(await printings()).toEqual(before);
    expect(await typesIn("battle-types")).toEqual(["Skirmish"]);
    expect((await runs())[1]).toMatchObject({ status: "unchanged", counts });
  });

  it("updates only the printing that changed", async () => {
    const fake = await loaded();
    const before = await printing(ids.split);
    const lines = withChanged({ [ids.bolt]: { tcgplayer_id: 99999 } });
    expect((await load(nextFile(fake, { lines }))).counts.printings).toEqual(only({ changed: 1 }));
    expect(await printing(ids.bolt)).toMatchObject({ tcgplayerId: 99999 });
    expect(await printing(ids.split)).toEqual(before);
    await expectPublication(database, 2n, 2n);
  });

  it("marks a dropped printing missing, and clears it when the printing comes back", async () => {
    const fake = await loaded();
    const withoutBolt = fixtureLines.filter((l) => l !== line(ids.bolt));
    expect((await load(nextFile(fake, { lines: withoutBolt }))).counts.printings).toEqual(
      only({ markedMissing: 1 }),
    );
    expect((await printing(ids.bolt))?.missingSince).not.toBeNull();

    expect((await load(nextFile(fake, { lines: fixtureLines }))).counts.printings).toEqual(
      only({ returned: 1 }),
    );
    expect((await printing(ids.bolt))?.missingSince).toBeNull();
  });

  it("keeps the keywords of every printing it reads, digital-only ones too, for kw:", async () => {
    // Specialize is listed only by Arena cards; Saru's Flash by a preview no game lists yet.
    const lines = withChanged({ [ids.digital]: { keywords: ["Specialize", "Flying"] } });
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
    const fake = await loaded();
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
    await load(nextFile(fake, { lines: withChanged({ [ids.notInPaper]: { games: ["paper"] } }) }));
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
    const fake = await loaded();
    await load(nextFile(fake, { lines: withChanged({ [ids.digital]: { set: "" } }) }));
    expect((await digitalPrintings()).map((row) => row.setCode)).toEqual(["yone", "trk"]);
  });

  it("keeps the keywords of a digital-only printing that turns odd, and drops them once its line reads without them", async () => {
    const specialized = (changes = {}) =>
      withChanged({ [ids.digital]: { keywords: ["Specialize"], ...changes } });
    const fake = await loaded({ lines: specialized() });
    // Its row has no keywords, so which were its own isn't known: the list stays whole.
    const night = await load(nextFile(fake, { lines: specialized({ set: "" }) }));
    expect(night.counts.keywords).toBe(6);
    expect(await keywords()).toEqual([
      "Flash",
      "Flying",
      "Specialize",
      "Storm",
      "Transform",
      "Vigilance",
    ]);
    expect((await load(nextFile(fake, { lines: fixtureLines }))).counts.keywords).toBe(5);
    expect(await keywords()).not.toContain("Specialize");
  });

  it("counts a reversible card's printing that no game lists yet in prints", async () => {
    const preview = JSON.stringify({ ...reversible, id: syntheticId(1), games: [] });
    await loaded({ lines: [...fixtureLines, preview] });
    const { name } = reversible;
    const found = await search(database.db, { text: `!"${name}" prints=2 include:unstocked` });
    expect.assert(found.ok);
    expect(found.cards.map((card) => card.name)).toEqual([name]);
  });

  it("keeps Scryfall's type catalogs for t:, asked for as its other API requests are", async () => {
    const fake = fakeScryfall();
    expect((await load(fake)).counts.types).toEqual(TYPE_COUNTS);
    expect(await storedTypeCounts()).toEqual(TYPE_COUNTS);
    expect(await typesIn("battle-types")).toEqual(["Siege"]);
    expect(await typesIn("artifact-types")).toContain("Communicator");

    const catalogRequests = fake.requests.filter((request) =>
      request.url.startsWith("https://api.scryfall.com/catalog/"),
    );
    expect(catalogRequests.map((request) => request.url).sort()).toEqual(
      Object.keys(TYPE_COUNTS)
        .map((name) => `https://api.scryfall.com/catalog/${name}`)
        .sort(),
    );
    for (const request of catalogRequests) {
      expect(request).toMatchObject({ userAgent, accept: "application/json" });
    }
  });

  it.each([
    ["comes back empty", [], 0, /^Scryfall type catalog land-types: data: no types/],
    ["holds something other than a type", ["Desert", 7], 2, /land-types/],
    ["holds a blank type", ["Desert", " "], 2, /land-types/],
    ["holds fewer types than it says", ["Desert", "Forest"], 3, /land-types/],
    [
      "lists a type twice",
      ["Desert", "Forest", "Desert"],
      3,
      /^Scryfall type catalog land-types: data: lists Desert twice/,
    ],
  ])("fails, changing nothing, when a type catalog %s", async (_, data, total, error) => {
    const fake = fakeScryfall();
    await run(fake);
    const before = await storedTypeCounts();
    fake.state.catalogs = {
      ...fixtureTypeCatalogs,
      "land-types": { ...fixtureTypeCatalogs["land-types"]!, total_values: total, data },
    };
    fake.requests.length = 0;

    expect(await run(fake, { force: true })).toMatchObject({
      status: "failed",
      error: expect.stringMatching(error),
    });
    // Before any database work, so the card file was never downloaded.
    expect(downloadedCards(fake)).toBe(false);
    expect(await storedTypeCounts()).toEqual(before);
  });

  it("stores JSON with backslashes, quotes and tabs exactly", async () => {
    // On real Postgres this goes through COPY, whose escaping is the risky part.
    const tricky = 'C:\\path "quoted"\ttab\nline \\N end\\';
    await run(fakeScryfall({ lines: [changedLine(ids.bolt, { flavor_text: tricky })] }));
    expect((await printing(ids.bolt))?.data.flavor_text).toBe(tricky);
  });
});

// The limit itself is in safety-brake.test.ts's table.
describe("the safety brake", () => {
  it("leaves sets already missing out of the share", async () => {
    const fake = await loaded();
    const paper = fixtureSetList.data.filter((set) => !set.digital);
    const oneGone = await load(nextFile(fake, { sets: paper.slice(1) }));
    expect(oneGone.counts.sets.markedMissing).toBe(1);

    expect(await run(nextFile(fake, { sets: paper.slice(6) }))).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/^safety brake: 5 of 15 sets/),
    });
    expect(await missingCount(cardSet)).toBe(1);
  });

  it("stops a run that would mark 5 of 16 printings missing, changing nothing and logging what would have gone; --allow-missing lets it through", async () => {
    const fake = await loaded();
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

    expect((await load(fake, { allowMissing: true })).counts).toMatchObject({
      printings: { markedMissing: 5 },
      brakeOverridden: [share],
    });
    expect((await runs())[2]).toMatchObject({
      status: "succeeded",
      counts: { brakeOverridden: [share] },
    });
  });

  it("measures sets replaced under their codes against the sets stored before the run", async () => {
    const fake = await loaded();
    const replaced = fixtureSetList.data.filter((set) => !set.digital).slice(0, 5);
    const sets = fixtureSetList.data.map((set) => {
      const at = replaced.indexOf(set);
      return at === -1 ? set : { ...set, id: syntheticId(910 + at) };
    });
    expect(await run(nextFile(fake, { sets }))).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/^safety brake: 5 of 16 sets/),
    });
    expect(await missingCount(cardSet)).toBe(0);

    const allowed = await load(fake, { allowMissing: true });
    expect(allowed.counts.sets).toEqual(only({ markedMissing: 5, added: 5 }));
    expect(allowed.counts.brakeOverridden).toEqual([
      { what: "sets", wouldGo: 5, outOf: PAPER_SETS },
    ]);
  });
});

// The fixture's Star Trek set, and a made-up set Scryfall lists in its place under the
// same code, trk.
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
    const fake = await loaded({ lines: [...fixtureLines, inStarTrek] });
    const dropped = await load(nextFile(fake, { sets: others, lines: fixtureLines }));
    expect(dropped.counts).toMatchObject({
      sets: only({ markedMissing: 1 }),
      printings: only({ markedMissing: 1 }),
    });

    const lines = [...fixtureLines, inNewTrek];
    const taken = await load(nextFile(fake, { sets: [...others, newTrek], lines }));
    expect(taken.counts).toMatchObject({ sets: only({ added: 1 }), printings: only({ added: 1 }) });
    expect(await trekSets()).toEqual(newTrekHoldsTrk);
    expect(await printing(syntheticId(1))).toMatchObject({ setCode: "trk", setId: starTrek.id });
    expect((await printing(syntheticId(1)))?.missingSince).not.toBeNull();
    expect(await printing(syntheticId(2))).toMatchObject({ setCode: "trk", setId: newTrek.id });

    const again = await load(nextFile(fake));
    expect(again.counts).toMatchObject({ sets: nothing, printings: nothing });
    expect(await trekSets()).toEqual(newTrekHoldsTrk);
    expect((await runs()).map((logged) => logged.status)).toEqual(Array(4).fill("succeeded"));
  });

  it("hands a code to a new set in the run that drops the old one", async () => {
    const fake = await loaded();
    const replaced = await load(nextFile(fake, { sets: [...others, newTrek] }));
    expect(replaced.counts.sets).toEqual(only({ markedMissing: 1, added: 1 }));
    expect(await trekSets()).toEqual(newTrekHoldsTrk);
  });

  it("gives a set that comes back its code again, marking the set that took it missing", async () => {
    const fake = await loaded();
    await load(nextFile(fake, { sets: [...others, newTrek] }));
    const renamed = { ...starTrek, name: "Star Trek, Back" };
    const back = await load(nextFile(fake, { sets: [...others, renamed] }));
    expect(back.counts.sets).toEqual(only({ markedMissing: 1, changed: 1, returned: 1 }));
    expect(await trekSets()).toEqual([
      { id: newTrek.id, missing: true },
      { id: starTrek.id, missing: false },
    ]);
  });

  const upperId = starTrek.id.toUpperCase();
  const sharedCode = `sets ${starTrek.id} and ${newTrek.id} both have code 'trk'`;
  it.each([
    ["two sets have one code", [newTrek], sharedCode],
    [
      "one set is listed twice, its ID in capitals",
      [{ ...starTrek, id: upperId }],
      `set ${upperId} is listed twice`,
    ],
  ])(
    "fails at the set list, before the card file, when %s, changing nothing",
    async (_, added, why) => {
      const fake = await loaded();
      const before = await stored();
      fake.requests.length = 0;

      const result = await run(nextFile(fake, { sets: [...fixtureSetList.data, ...added] }));
      const error = `Scryfall set list: ${why}`;
      expect(result).toMatchObject({ status: "failed", error });
      expect(await stored()).toEqual(before);
      expect(downloadedCards(fake)).toBe(false);
      expect((await runs())[1]).toMatchObject({ status: "failed", error });
    },
  );

  it("fails at the set list when a code isn't in lower case, the form a typed code is read in", async () => {
    const shouted = [...others, { ...starTrek, code: "TRK" }];
    expect(await run(nextFile(fakeScryfall(), { sets: shouted }))).toMatchObject({
      status: "failed",
      error: `Scryfall set list: set ${starTrek.id} has code 'TRK', not in lower case`,
    });
    expect(await sets()).toEqual([]);
  });

  // Paper sets from the fixture's list, and what each code becomes in the next file.
  const paperSets = fixtureSetList.data.filter((set) => !set.digital) as {
    id: string;
    code: string;
  }[];
  const recoded = (moves: Record<string, string>, list = fixtureSetList.data) =>
    list.map((set) =>
      typeof set.code === "string" && Object.hasOwn(moves, set.code)
        ? { ...set, code: moves[set.code] }
        : set,
    );
  const codeOf = async (id: string) => (await sets()).find((set) => set.scryfallId === id)?.code;

  it("gives a set's printings its new code from the set list, before the card file has it", async () => {
    const fake = await loaded({ lines: [...fixtureLines, inStarTrek] });
    // The digital-only printing too, or a card in both would count as in two sets.
    const codes = async () => [
      (await printing(syntheticId(1)))?.setCode,
      (await digitalPrintings()).find((row) => row.setId === starTrek.id)?.setCode,
    ];
    expect(await codes()).toEqual(["trk", "trk"]);
    const found = async (text: string) => {
      const result = await search(database.db, { text: `${text} include:unstocked` });
      expect.assert(result.ok);
      return result.cards.map((card) => card.name);
    };

    // The card file is the same, so it isn't read.
    fake.state.sets = recoded({ trk: "new" });
    const renamed = await load(fake);
    expect(renamed).toMatchObject({ status: "unchanged", counts: { setCodesUpdated: 2 } });
    await expectPublication(database, 2n, 2n);
    expect(await codes()).toEqual(["new", "new"]);
    expect(await found("s:new")).toEqual(["Lightning Bolt"]);
    expect(await found('s:"Star Trek" name:bolt')).toEqual(["Lightning Bolt"]);

    expect((await load(fake)).counts).not.toHaveProperty("setCodesUpdated");
    // The next card file still has the old code, and then the new one.
    const old = await load(nextFile(fake));
    expect(old.counts).toMatchObject({ printings: nothing });
    expect(old.counts).not.toHaveProperty("setCodesUpdated");
    expect(await codes()).toEqual(["new", "new"]);
    const lines = [...fixtureLines, inStarTrek].map((each) =>
      each.replaceAll('"set":"trk"', '"set":"new"'),
    );
    const caughtUp = await load(nextFile(fake, { lines }));
    expect(caughtUp.counts).toMatchObject({ printings: nothing });
    expect(caughtUp.counts).not.toHaveProperty("setCodesUpdated");
    await expectPublication(database, 2n, 2n);
  });

  it("gives printings stored with a set's old code its new one, and rebuilds search", async () => {
    const fake = await loaded({ lines: [...fixtureLines, inStarTrek] });
    await database.rows(sql`
      UPDATE card_printing SET data = jsonb_set(data, '{set}', '"old"')
      WHERE scryfall_id = ${syntheticId(1)}`);
    const mended = await load(fake);
    expect(mended).toMatchObject({ status: "unchanged", counts: { setCodesUpdated: 1 } });
    expect((await printing(syntheticId(1)))?.setCode).toBe("trk");
    await expectPublication(database, 2n, 2n);
  });

  it("loads a run in which sets rotate codes, every set still listed (LCB-239)", async () => {
    const moves = { trk: "pf25", pf25: "altc", altc: "zzz" };
    const fake = await loaded();
    const moved = paperSets.filter((set) => Object.hasOwn(moves, set.code));
    const result = await load(nextFile(fake, { sets: recoded(moves) }));
    expect(result.counts.sets).toEqual(only({ changed: moved.length }));
    for (const set of moved)
      expect(await codeOf(set.id)).toBe(moves[set.code as keyof typeof moves]);
    expect(await missingCount(cardSet)).toBe(0);
    expect((await load(nextFile(fake))).counts.sets).toEqual(nothing);
  });

  it("keeps alias matches by ID and retires ambiguous legacy codes across a swap and return", async () => {
    const original: FakeScryfallState["sets"] = [
      ...others,
      { ...starTrek, arena_code: "arena", mtgo_code: "online" },
    ];
    const fake = await loaded({ sets: original, lines: [...fixtureLines, inStarTrek] });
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
    const swapped = recoded({ trk: "pf25", pf25: "trk" }, original);
    for (const sets of [swapped, swapped, original, original]) {
      fake.state.sets = sets;
      expect((await load(fake)).status).toBe("unchanged");
      expect(await legacyNames()).toEqual([]);
      // The card file still has the old code, and the printing takes its set's own.
      const code = sets === swapped ? "pf25" : "trk";
      const entries = ["arena", "online", code].map((setCode) => ({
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
    const [literal, old] = await findWrittenCards(
      database.db,
      ["pf25", "trk"].map((setCode) => ({
        ...{ section: "main", name: "Lightning Bolt", setCode, collectorNumber: "s1" },
      })) as Parameters<typeof findWrittenCards>[1],
    );
    expect(literal).toMatchObject({ by: "set-and-number", printing: { setCode: "pf25" } });
    expect(old).toMatchObject({ by: "name", printing: null });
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

// A printing ID on more than one line: read once when its lines would store
// the same data; otherwise an odd record, its stored rows kept and an unseen one left out,
// whichever line comes first.
describe("a printing ID on more than one line", () => {
  // Listed at the ID's first line that passed its checks, naming one that disagrees.
  const disagreement = (lines: string[], first: string, other: string) => ({
    file: "default-cards.jsonl",
    line: lines.indexOf(first) + 1,
    problem: `line ${lines.indexOf(other) + 1} has this printing ID too, with other data`,
  });
  const storedRows = async () =>
    (await printings()).map(({ scryfallId, data, missingSince }) => ({
      scryfallId,
      data,
      missingSince,
    }));
  const splitChanged = withChanged({ [ids.split]: { new_field: "good change" } });

  it("reads it once when its lines differ only in prices and purchase links, which aren't stored", async () => {
    await load(fakeScryfall());
    const once = await storedRows();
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
        printings: only({ added: PAPER_PRINTINGS }),
        lines: 21,
        kept: PAPER_PRINTINGS,
        repeated: 3,
        digitalSkipped: 2,
        digitalKept: 2,
        oddRecords: [],
      });
      expect(accountedFor(result.counts)).toBe(21);
      expect(await storedRows()).toEqual(once);
      expect(await digitalPrintings()).toEqual(digitalOnce);
    }
  });

  it.each([
    ["the stored line first", false],
    ["the changed line first", true],
  ])(
    "keeps the stored printing and leaves an unseen one out when two lines with its ID would store different data (%s)",
    async (_, changedFirst) => {
      const fake = await loaded();
      const bolt = await printing(ids.bolt);
      const renamed = changedLine(ids.bolt, { name: "Changed" });
      const [unseen, unseenOther] = [syntheticPrinting(1), syntheticPrinting(1, { name: "Other" })];
      // A good change beside them still lands.
      const lines = changedFirst
        ? [renamed, unseenOther, ...splitChanged, unseen]
        : [unseen, ...splitChanged, renamed, unseenOther];

      const saved = (await load(nextFile(fake, { lines }))).counts;
      expect(saved.printings).toEqual(only({ changed: 1 }));
      const order = <T>(pair: [T, T]) => (changedFirst ? pair.reverse() : pair) as [T, T];
      const [boltFirst, boltLater] = order([line(ids.bolt), renamed]);
      const [unseenFirst, unseenLater] = order([unseen, unseenOther]);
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

  // Scryfall's January 2027 image change (research note §6): pictures are shown from the
  // WebP links, so a printing that loses one is an odd record.
  type Pictures = Record<string, string>;
  const without = (pictures: Pictures, key: string) =>
    Object.fromEntries(Object.entries(pictures).filter(([name]) => name !== key));
  const boltPictures = (JSON.parse(line(ids.bolt)) as { image_uris: Pictures }).image_uris;
  const transform = JSON.parse(line(ids.transform)) as {
    card_faces: [{ image_uris: Pictures }, { image_uris: Pictures }];
  };
  const [front] = reversible.card_faces;
  const tooBig = 2_147_483_648;

  it("skips printings with invalid IDs, sides, dates, lists, or missing picture links as odd records, and loads the rest", async () => {
    const odd = [
      syntheticPrinting(1, { tcgplayer_id: tooBig }),
      syntheticPrinting(2, { tcgplayer_etched_id: tooBig }),
      reversibleWith(3, [front]),
      syntheticPrinting(4, { released_at: "0000-01-01" }),
      syntheticPrinting(5, { image_uris: without(boltPictures, "grid") }),
      JSON.stringify({
        ...transform,
        id: syntheticId(6),
        collector_number: "s6",
        card_faces: [
          transform.card_faces[0],
          {
            ...transform.card_faces[1],
            image_uris: without(transform.card_faces[1].image_uris, "display"),
          },
        ],
      }),
      // A null list the lookup columns can't read: counting null artists would fail every
      // printing's insert, and null faces would empty the rules text.
      syntheticPrinting(7, { artist_ids: null }),
      syntheticPrinting(8, { card_faces: null }),
    ];
    const problems = [
      /^tcgplayer_id: /,
      /^tcgplayer_etched_id: /,
      /^card_faces: /,
      /^released_at: /,
      /^image_uris\.grid: /,
      /^card_faces\.1\.image_uris\.display: /,
      /^artist_ids: /,
      /^card_faces: /,
    ];
    const result = await load(fakeScryfall({ lines: [...fixtureLines, ...odd] }));
    expect(result.counts.printings?.added).toBe(PAPER_PRINTINGS);
    expect(result.counts.oddRecords).toMatchObject(
      problems.map((problem, i) => ({ id: syntheticId(i + 1), problem })),
    );
  });

  // As much of `letters` as fits in so many bytes, in an order that never repeats, as
  // Postgres would compress repeats. A fold splits a Hangul syllable's 3 bytes into 9.
  const LETTERS = Array.from("abcdefghijklmnopqrstuvwxyz0123456789");
  const HANGUL = Array.from({ length: 11_172 }, (_, i) => String.fromCodePoint(0xac00 + i));
  let texts = 0;
  const filling = (bytes: number, letters = LETTERS) => {
    const seed = texts++;
    const size = Buffer.byteLength(letters[0]!);
    return Array.from({ length: Math.floor(bytes / size) }, (_, i) => {
      const at = hash("sha256", `${seed} ${i}`, "buffer").readUInt32LE();
      return letters[at % letters.length]!;
    }).join("");
  };
  // Every field Postgres indexes or counts, at the most the import takes, plus `over`.
  const longest = (letters = LETTERS, over = 0) => {
    const text = (bytes: number) => filling(bytes + over, letters);
    const code = () => text(100);
    const stats = { power: "9".repeat(100 + over), toughness: code(), loyalty: code() };
    // As JSON, ten texts take 31 bytes more than their own.
    const promoTypes = Array.from({ length: 10 }, (_, i) => text(i ? 76 : 85));
    const card = {
      ...{ name: text(800), flavor_name: text(800), printed_name: text(800) },
      ...{ layout: code(), set: code(), collector_number: code(), watermark: code() },
      ...{ border_color: code(), security_stamp: code(), type_line: text(1000) },
      ...{ keywords: [text(200)], promo_types: promoTypes, ...stats },
      artist_ids: Array.from({ length: 1000 + over }, (_, i) => syntheticId(i)),
    };
    const face = (n: number) => ({
      ...{ name: text(800), flavor_name: text(500), type_line: text(500), watermark: code() },
      ...{ oracle_text: "Draw a card.", colors: [], cmc: 1, ...(n < 2 && stats) },
    });
    return { card, faces: Array.from({ length: 5 }, (_, n) => face(n)) };
  };

  it("loads printings whose every field is as long as it may be", async () => {
    let n = 0;
    const printingOf = (fields: Record<string, unknown>, vintage: string) => {
      n += 1;
      const own = { oracle_id: syntheticId(n), legalities: { vintage }, flavor_text: null };
      return syntheticPrinting(n, { ...own, ...fields });
    };
    const lines = [LETTERS, HANGUL].flatMap((letters) =>
      ["legal", "not_legal"].flatMap((vintage) => {
        const { card, faces } = longest(letters);
        const faced = { ...card, flavor_name: undefined, card_faces: faces };
        const sides = { ...faced, type_line: undefined, card_faces: faces.slice(0, 2) };
        // Its exact names are read from its faces when its own name joins three or more.
        const joined = { ...faced, name: `A // B // ${filling(789, letters)}` };
        return [card, joined, sides].map((fields) => printingOf(fields, vintage));
      }),
    );
    const { counts } = await load(fakeScryfall({ lines }));
    expect(counts.oddRecords).toEqual([]);
    expect(counts.printings?.added).toBe(lines.length);
  });

  it("reads a printing as odd when any of those fields is longer", () => {
    const { card, faces } = longest(LETTERS, 1);
    const plain = { name: "Face 1", oracle_text: "Draw a card." };
    const { oracle_text: _, colors: __, cmc: ___, ...face } = faces[0]!;
    const cases = [
      ...Object.entries(card).map(([field, value]) => [field, { [field]: value }] as const),
      ...Object.entries(face).map(([field, value]) => {
        const changes = { flavor_text: null, card_faces: [{ ...plain, [field]: value }] };
        return [`card_faces.0.${field}`, changes] as const;
      }),
    ];
    expect(cases).toHaveLength(23);
    for (const [field, changes] of cases) {
      const result = processPrintingLine(syntheticPrinting(1, changes), 1);
      const problem = result.kind === "odd" ? result.odd.problem : result.kind;
      expect(problem.split(/[.]0: |: /)[0]).toBe(field);
      expect(problem).not.toContain("; ");
    }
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

  const webp = ["thumb", "grid", "display", "art", "crop"];
  const keeping = (pictures: Pictures, keys: string[]) =>
    Object.fromEntries(Object.entries(pictures).filter(([name]) => keys.includes(name)));

  it.each([
    ["only WebP picture links", webp],
    ["only WebP and jpeg picture links", [...webp, "jpeg"]],
  ])("loads a printing and a two-faced printing with %s", async (_, keys) => {
    const result = await load(
      fakeScryfall({
        lines: [
          ...fixtureLines,
          syntheticPrinting(1, { image_uris: keeping(boltPictures, keys) }),
          JSON.stringify({
            ...transform,
            id: syntheticId(2),
            collector_number: "s2",
            card_faces: transform.card_faces.map((face) => ({
              ...face,
              image_uris: keeping(face.image_uris, keys),
            })),
          }),
        ],
      }),
    );
    expect(result.counts.oddRecords).toEqual([]);
    expect(result.counts.printings?.added).toBe(PAPER_PRINTINGS + 2);
  });

  it("fails, changing nothing, when more than 10 printings lose a picture link", async () => {
    const fake = await loaded();
    fake.state.lines = [
      ...fixtureLines.slice(1),
      ...Array.from({ length: 11 }, (_, i) =>
        syntheticPrinting(i + 1, { image_uris: without(boltPictures, "thumb") }),
      ),
    ];
    expect(await run(fake, { force: true })).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/more than 10 odd records.*image_uris\.thumb: /),
    });
    expect(await missingCount(cardPrinting)).toBe(0);
  });

  it("leaves a stored printing that fails the shape check as it was, not marked missing", async () => {
    const fake = await loaded();
    const bolt = await printing(ids.bolt);
    // A field of the wrong kind, plus a change that must not reach the database.
    const broken = { name: "Changed", collector_number: 149 };

    // Bolt fails the check and the split card is dropped: only the split card goes missing.
    const lines = withChanged({ [ids.bolt]: broken }).filter((l) => l !== line(ids.split));
    const saved = (await load(nextFile(fake, { lines }))).counts;
    expect(saved.printings).toEqual(only({ markedMissing: 1 }));
    expect(saved.oddRecords).toMatchObject([{ id: ids.bolt, problem: /^collector_number: / }]);
    expect(await printing(ids.bolt)).toEqual(bolt);

    // The split card comes back failing the check too: it stays missing.
    const split = await printing(ids.split);
    expect(split?.missingSince).not.toBeNull();
    const back = [...lines, changedLine(ids.split, broken)];
    expect((await load(nextFile(fake, { lines: back }))).counts.printings).toEqual(nothing);
    expect(await printing(ids.split)).toEqual(split);
  });

  it("fails, changing nothing, when there are more than 10 odd records, logging what it read", async () => {
    const fake = fakeScryfall();
    await run(fake);
    fake.state.lines = [...fixtureLines.slice(1), ...bad(11)];

    expect(await run(fake, { force: true })).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/more than 10 odd records.*default-cards\.jsonl line 18/),
    });
    expect(await missingCount(cardPrinting)).toBe(0);
    const [, failed] = await runs();
    expect((failed?.counts as { oddRecords: unknown[] }).oddRecords).toHaveLength(11);
  });

  it("fails at the set list, naming the set, when a set's TCGplayer group ID doesn't fit", async () => {
    const fake = fakeScryfall();
    await run(fake);
    const before = await stored();
    fake.state.sets = fixtureSetList.data.map((set) =>
      set.code === "m11" ? { ...set, tcgplayer_id: tooBig } : set,
    );
    fake.requests.length = 0;

    expect(await run(fake, { force: true })).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/^Scryfall set list: set 'm11': tcgplayer_id: /),
    });
    // Before any database work, so the card file was never downloaded.
    expect(downloadedCards(fake)).toBe(false);
    expect(await stored()).toEqual(before);
    // The listing was read first, so the failed row still names the card file.
    expect((await runs())[1]).toMatchObject({
      status: "failed",
      fileUri: "https://data.scryfall.io/default-cards/default-cards-2026-10-28.jsonl.gz",
      fileUpdatedAt: new Date("2026-10-28T09:05:49.381Z"),
    });
  });
});

// Postgres's jsonb refuses U+0000 and half of a surrogate pair wherever they are, in a
// key as in a string. A printing holding one is an odd record; a set, type or listing
// holding one fails the run, as those lists have no odd records.
describe("text Postgres can't store", () => {
  const refused = "has U+0000 or half of a surrogate pair, which Postgres can't store";
  const unstorable = [
    ["U+0000", "\u0000"],
    ["half of a pair, high", "\ud800"],
    ["half of a pair, low", "\udfff"],
  ] as const;
  const lastRun = async () => (await runs()).at(-1);

  it("skips a printing with U+0000 or an unpaired surrogate and fails at the 11th", async () => {
    const lines = [
      syntheticPrinting(1, { artist: "a\u0000b" }),
      syntheticPrinting(2, { artist: "a\ud800b" }),
      // Scryfall's prices aren't kept, so they may hold anything.
      syntheticPrinting(3, { prices: { usd: "1\u0000" } }),
    ];
    const result = await load(fakeScryfall({ lines: [...fixtureLines, ...lines] }));
    expect(result.counts.printings?.added).toBe(PAPER_PRINTINGS + 1);
    expect(result.counts.oddRecords?.map(({ id, problem }) => ({ id, problem }))).toEqual([
      { id: syntheticId(1), problem: `artist: ${refused}` },
      { id: syntheticId(2), problem: `artist: ${refused}` },
    ]);
    expect(await printing(syntheticId(3))).toBeDefined();

    const fake = await loaded();
    const before = await printings();
    const eleven = Array.from({ length: 11 }, (_, i) =>
      syntheticPrinting(i + 1, { artist: `a${unstorable[i % 3]![1]}b` }),
    );
    const outcome = await run(nextFile(fake, { lines: [...fixtureLines, ...eleven] }));
    expect(outcome).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/^more than 10 odd records.*\): artist: has U\+0000/),
    });
    expect(await printings()).toEqual(before);
    expect(await lastRun()).toMatchObject({ status: "failed" });
  });

  it("fails the run when a set holds unstorable text", async () => {
    const fake = await loaded();
    const before = await stored();
    const sets = fixtureSetList.data.map((set) =>
      set.code === "m11" ? { ...set, name: "Magic\u00002011" } : set,
    );
    expect(await run(nextFile(fake, { sets }), { force: true })).toMatchObject({
      status: "failed",
      error: `Scryfall set list: set 'm11': name: ${refused}`,
    });
    expect(await stored()).toEqual(before);
  });
});

describe("a set list that repeats a page", () => {
  const first = "https://api.scryfall.com/sets";
  const second = "https://api.scryfall.com/sets?page=2";

  // The fake, with its set list answered from `links`: each page holds its share of the
  // sets and links to the page beside it, or to none. It answers three asks for a page at
  // most and a 404 after them, so a run that keeps following the links still stops.
  function withSetPages(fake: Fake, links: Record<string, string | null>): Fake {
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

  const backToFirst = `page 1 links back to ${first}`;
  it.each<{ pages: string; links: Record<string, string | null>; problem: string }>([
    { pages: "A to A", links: { [first]: first }, problem: backToFirst },
    {
      pages: "A to B to A",
      links: { [first]: second, [second]: first },
      problem: `page 2 links back to ${first}`,
    },
  ])(
    "fails at $pages, naming the list and asking for each page once, and changes nothing",
    async ({ links, problem }) => {
      const fake = await loaded();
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
    expect(result.counts.sets).toEqual(only({ added: PAPER_SETS }));
    expect(await sets()).toHaveLength(PAPER_SETS);
    expect(fake.requests.filter((request) => request.url.startsWith(first))).toHaveLength(2);
  });
});

describe("--check", () => {
  const check = (fake: Fake) => checkScryfall(clientFor(fake));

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
      types: TYPE_COUNTS,
      setsNotListed: ["aaa", "zzz"],
    });
    expect(report.compressedBytes).toBeGreaterThan(0);
    expect(report.peakMemoryMb).toBeGreaterThan(0);
    // Each of Scryfall's files asked for once, as the run asks for them.
    expect(fake.requests.map((request) => request.url)).toEqual([
      "https://api.scryfall.com/bulk-data/default_cards",
      "https://api.scryfall.com/sets",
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
    const keys = ["lines", "kept", "repeated", "digitalSkipped", "oddRecords"] as const;
    expect(pick((await load(fake)).counts, keys)).toEqual(pick(report, keys));
  });

  it("reads the card file as the run does", async () => {
    const fake = fakeScryfall({ lines: [...fixtureLines, '{"id": 1}'] });
    const report = await check(fake);
    const keys = [
      "lines",
      "kept",
      "digitalSkipped",
      "withoutTcgplayerProductId",
      "oddRecords",
    ] as const;
    expect(pick((await load(fake)).counts, keys)).toEqual(pick(report, keys));
  });
});

describe("incremental printing hashes", () => {
  // Runs an import while counting the rows staged into each temporary table.
  async function loadWatchingStaging(
    fake: Fake,
    options: Partial<Pick<ImportOptions, "force" | "allowMissing">> = {},
  ) {
    const staged: Record<string, string[]> = {};
    const watched: ImportDb = {
      withSession(work) {
        return database.db.withSession((db, stage) =>
          work(db, (table, rows) => {
            const keys: string[] = [];
            staged[table.name] = keys;
            async function* observe(): AsyncGenerator<StagingRow> {
              for await (const row of rows) {
                keys.push(String(row[0]));
                yield row;
              }
            }
            return stage(table, observe());
          }),
        );
      },
    };
    const outcome = await importScryfall({ db: watched, client: clientFor(fake), ...options });
    if (outcome.status === "failed") throw new Error(outcome.error);
    return { outcome, staged };
  }

  const storedHashes = () => database.db.select().from(cardPrintingHash);

  it("skips staging unchanged printings while keeping tallies, keywords and digital rows identical", async () => {
    const fake = await loaded();
    expect(await storedHashes()).toHaveLength(PAPER_PRINTINGS);
    const beforePrintings = await printings();
    const beforeKeywords = await keywords();
    const beforeDigital = await digitalPrintings();

    const { outcome, staged } = await loadWatchingStaging(nextFile(fake));
    expect(staged.scryfall_changed_printings).toEqual([]);
    expect(staged.scryfall_seen_keys).toHaveLength(PAPER_PRINTINGS);
    expect(outcome.counts).toMatchObject({
      printings: nothing,
      sets: nothing,
      lines: 18,
      kept: PAPER_PRINTINGS,
      repeated: 0,
      digitalSkipped: 2,
      withoutTcgplayerProductId: 2,
      keywords: beforeKeywords.length,
      digitalKept: beforeDigital.length,
      oddRecords: [],
    });
    expect(await printings()).toEqual(beforePrintings);
    expect(await keywords()).toEqual(beforeKeywords);
    expect(await digitalPrintings()).toEqual(beforeDigital);
    await expectPublication(database, 1n, 1n);
  });

  it("stages only the printing whose field changed, and preserves updated tallies on later skipped runs", async () => {
    const fake = await loaded();
    const lines = withChanged({
      [ids.bolt]: { tcgplayer_id: 99999 },
      [ids.noTcgplayer]: { tcgplayer_id: 55555 },
    });

    const first = await loadWatchingStaging(nextFile(fake, { lines }));
    expect(first.staged.scryfall_changed_printings?.sort()).toEqual(
      [ids.bolt, ids.noTcgplayer].sort(),
    );
    expect(first.staged.scryfall_seen_keys).toHaveLength(PAPER_PRINTINGS);
    expect(first.outcome.counts).toMatchObject({
      printings: only({ changed: 2 }),
      withoutTcgplayerProductId: 1,
    });
    expect(await printing(ids.bolt)).toMatchObject({ tcgplayerId: 99999 });
    expect(await printing(ids.noTcgplayer)).toMatchObject({ tcgplayerId: 55555 });

    // The next run skips both updated rows too, and still reports the new tally.
    const second = await loadWatchingStaging(nextFile(fake));
    expect(second.staged.scryfall_changed_printings).toEqual([]);
    expect(second.outcome.counts).toMatchObject({
      printings: nothing,
      withoutTcgplayerProductId: 1,
    });
  });

  it("re-imports an unchanged printing JSON line when its set code changes in the set list", async () => {
    const starTrek = fixtureSetList.data.find((set) => set.code === "trk") as { id: string };
    const inStarTrek = syntheticPrinting(1, { set: "trk", set_id: starTrek.id });
    const fake = await loaded({ lines: [...fixtureLines, inStarTrek] });
    expect((await printing(syntheticId(1)))?.setCode).toBe("trk");

    // Rename the set in the set list while leaving the card file's JSON line untouched.
    const renamedSets = fixtureSetList.data.map((set) =>
      set.code === "trk" ? { ...set, code: "new" } : set,
    );
    const renamed = await loadWatchingStaging(nextFile(fake, { sets: renamedSets }));
    expect(renamed.staged.scryfall_changed_printings).toEqual([syntheticId(1)]);
    expect(renamed.staged.scryfall_seen_keys).toHaveLength(PAPER_PRINTINGS + 1);
    expect(renamed.outcome.counts.printings).toEqual(only({ changed: 1 }));
    expect((await printing(syntheticId(1)))?.setCode).toBe("new");

    // A later run with the same unchanged JSON line and renamed set list skips it again.
    const settled = await loadWatchingStaging(nextFile(fake));
    expect(settled.staged.scryfall_changed_printings).toEqual([]);
    expect(settled.outcome.counts.printings).toEqual(nothing);
    expect((await printing(syntheticId(1)))?.setCode).toBe("new");
  });

  it("clears missing_since when a previously missing printing returns with an unchanged hash", async () => {
    const fake = await loaded();
    const withoutBolt = fixtureLines.filter((each) => each !== line(ids.bolt));
    expect((await load(nextFile(fake, { lines: withoutBolt }))).counts.printings).toEqual(
      only({ markedMissing: 1 }),
    );
    expect((await printing(ids.bolt))?.missingSince).not.toBeNull();

    const returned = await loadWatchingStaging(nextFile(fake, { lines: fixtureLines }));
    expect(returned.staged.scryfall_changed_printings).toEqual([]);
    expect(returned.staged.scryfall_seen_keys).toHaveLength(PAPER_PRINTINGS);
    expect(returned.outcome.counts.printings).toEqual(only({ returned: 1 }));
    expect((await printing(ids.bolt))?.missingSince).toBeNull();
  });

  it("catches odd records and differing duplicates even when the first line was hash-skipped", async () => {
    const fake = await loaded();
    const boltBefore = await printing(ids.bolt);
    const splitBefore = await printing(ids.split);
    const lines = [
      ...withChanged({ [ids.bolt]: { collector_number: 149 } }),
      // Second line for split disagrees with the first (unchanged, hash-skipped) line.
      changedLine(ids.split, { name: "Changed" }),
    ];

    const { outcome, staged } = await loadWatchingStaging(nextFile(fake, { lines }));
    // Only the disagreeing duplicate's second line failed fast-path (bolt was odd before staging).
    expect(staged.scryfall_changed_printings).toEqual([]);
    expect(outcome.counts.printings).toEqual(nothing);
    expect(outcome.counts.oddRecords?.map((odd) => odd.id).sort()).toEqual(
      [ids.bolt, ids.split].sort(),
    );
    expect(accountedFor(outcome.counts)).toBe(lines.length);
    expect(await printing(ids.bolt)).toEqual(boltBefore);
    expect(await printing(ids.split)).toEqual(splitBefore);
  });

  it("backfills missing hashes on existing printings without marking rows changed or advancing publication", async () => {
    const fake = await loaded();
    const before = await printings();
    await database.db.delete(cardPrintingHash);
    expect(await storedHashes()).toEqual([]);

    const backfill = await loadWatchingStaging(nextFile(fake));
    expect(backfill.staged.scryfall_changed_printings).toHaveLength(PAPER_PRINTINGS);
    expect(backfill.outcome.counts.printings).toEqual(nothing);
    expect(await printings()).toEqual(before);
    expect(await storedHashes()).toHaveLength(PAPER_PRINTINGS);
    await expectPublication(database, 1n, 1n);

    const next = await loadWatchingStaging(nextFile(fake));
    expect(next.staged.scryfall_changed_printings).toEqual([]);
    expect(next.outcome.counts.printings).toEqual(nothing);
  });
});
