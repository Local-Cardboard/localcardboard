import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { suggest } from "@/db/search/suggest";
import { findWrittenCards } from "@/db/written-cards";
import { createHttpClient } from "@/lib/http-client";
import { importScryfall } from "@/lib/scryfall/import";
import { openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import { cardNames } from "./search-data";
import {
  fakeScryfall,
  fixtureLines,
  fixtureSetList,
  syntheticId,
  syntheticPrinting,
} from "./scryfall-fixtures";

// A set Scryfall dropped, and the set that took its code (decision 145): what the
// printings of each read of their own set, and what a code or name a player types reads.
// The fixture's Star Trek set, trk, is the dropped one, as a memorabilia set, and a
// made-up expansion takes its code. The card file still lists printings of the dropped
// set: Trek Banner, a Trek Relic promo numbered 4, which no printing of the new set is,
// a Starfleet Pennant numbered 3 as the new set's is, and a digital-only Holo Emitter,
// whose one paper printing is in m11. Trek Relic numbered 1 moved to the new set.

const starTrek = fixtureSetList.data.find((set) => set.code === "trk") as { id: string };
const others = fixtureSetList.data.filter((set) => set !== starTrek);
const oldTrek = {
  ...starTrek,
  set_type: "memorabilia",
  released_at: "2020-01-01",
  arena_code: "otr",
  mtgo_code: "otr",
};
const newTrek = {
  ...starTrek,
  id: syntheticId(900),
  name: "Star Trek Again",
  set_type: "expansion",
  released_at: "2024-06-01",
  arena_code: "ntr",
  mtgo_code: "ntr",
};

// The printing numbered n in the set with that ID, which holds the code trk.
const inTrek = (n: number, setId: string, fields: Record<string, unknown>) =>
  syntheticPrinting(n, { set: "trk", set_id: setId, ...fields });
const relic = { name: "Trek Relic", oracle_id: syntheticId(901), collector_number: "1" };
const relicOld = inTrek(1, oldTrek.id, { ...relic, released_at: "2020-01-01" });
const relicNew = inTrek(2, newTrek.id, { ...relic, released_at: "2024-06-01" });
const banner = { name: "Trek Banner", oracle_id: syntheticId(902), collector_number: "2" };
const bannerOld = inTrek(3, oldTrek.id, { ...banner, released_at: "2020-01-01" });
const promo = { ...relic, collector_number: "4", released_at: "2024-06-01" };
const relicPromo = inTrek(4, oldTrek.id, promo);
const pennant = { name: "Starfleet Pennant", oracle_id: syntheticId(903), collector_number: "3" };
const pennantOld = inTrek(5, oldTrek.id, pennant);
const pennantNew = inTrek(6, newTrek.id, pennant);
const m11 = fixtureSetList.data.find((set) => set.code === "m11") as { id: string };
const emitter = { name: "Holo Emitter", oracle_id: syntheticId(904) };
const emitterPaper = syntheticPrinting(7, { ...emitter, set: "m11", set_id: m11.id });
const digital = { ...emitter, collector_number: "5", digital: true, games: ["arena"] };
const emitterDigital = inTrek(8, oldTrek.id, digital);
const stillListed = [bannerOld, relicPromo, pennantOld, emitterPaper, emitterDigital];

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  const fake = fakeScryfall({
    sets: [...others, oldTrek],
    lines: [...fixtureLines, relicOld, ...stillListed],
  });
  const client = createHttpClient({ fetch: fake.fetch, sleep: async () => {} });
  const load = async () => {
    const outcome = await importScryfall({ db: database.db, client });
    if (outcome.status === "failed") throw new Error(outcome.error);
  };
  await load();
  const nextDay = new Date(Date.parse(fake.state.updatedAt) + 24 * 60 * 60 * 1000);
  Object.assign(fake.state, {
    sets: [...others, newTrek],
    lines: [...fixtureLines, ...stillListed, relicNew, pennantNew],
    updatedAt: nextDay.toISOString().replace("Z", "+00:00"),
  });
  await load();
});

afterAll(async () => {
  await database.close();
});

async function found(text: string) {
  const result = await search(database.db, { text: `${text} include:unstocked` });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result;
}

const names = async (text: string) => cardNames(await found(text));
// A deck entry naming a card by its set and collector number.
const entry = (name: string, setCode: string, collectorNumber: string) => ({
  section: "main" as const,
  ...{ name, setCode, collectorNumber },
});

const printings = async (text: string) =>
  (await found(`${text} unique:prints include:extras`)).cards.map(
    (card) => `${card.name} ${card.printing.setCode} ${card.printing.collectorNumber}`,
  );

describe("a printing's own set", () => {
  it("gives each printing its own set's type, though both carry the code", async () => {
    expect(await printings("trek st:memorabilia")).toEqual([
      "Trek Banner trk 2",
      "Trek Relic trk 4",
    ]);
    expect(await printings("trek st:expansion")).toEqual(["Trek Relic trk 1"]);
  });

  it("hides a printing of the dropped memorabilia set as an extra, and leaves it out of autocomplete", async () => {
    expect(await names("trek")).toEqual(["Trek Relic"]);
    expect(await names("trek include:extras")).toEqual(["Trek Banner", "Trek Relic"]);
    const suggested = await suggest(database.db, "trek");
    const shown = suggested.mode === "name" && suggested.names.map((name) => name.name);
    expect(shown).toEqual(["Trek Relic"]);
  });
});

describe("a code or set name a player types", () => {
  it("reads the release date of the set that holds the code now", async () => {
    expect(await names("trek date>=trk include:extras")).toEqual(["Trek Relic"]);
    expect(await names("trek date<trk include:extras")).toEqual(["Trek Banner"]);
    expect((await found("trek date=trk")).warnings).toEqual([]);
  });

  it("names the set that holds the code, not the dropped set, by name", async () => {
    expect(await printings('s:"Star Trek"')).toEqual([]);
    expect(await printings('s:"Star Trek Again"')).toEqual([
      ...["Starfleet Pennant trk 3", "Starfleet Pennant trk 3", "Trek Banner trk 2"],
      ...["Trek Relic trk 1", "Trek Relic trk 4"],
    ]);
    const typedOldName = await found('trek in:"Star Trek"');
    expect(typedOldName.warnings.map((warning) => warning.reason)).toEqual([
      `in: "Star Trek" isn't a set, set type, game, rarity or language`,
    ]);
  });

  it("reads a deck entry's Arena code as the set that holds it, and the dropped set's as none", async () => {
    const [byNewCode, byOldCode, byOldPrinting] = await findWrittenCards(database.db, [
      entry("Trek Relic", "ntr", "1"),
      entry("Trek Relic", "otr", "1"),
      { section: "main", name: "Trek Relic", scryfallId: syntheticId(1) },
    ]);
    expect(byNewCode).toMatchObject({
      found: "card",
      by: "set-and-number",
      printing: { scryfallId: syntheticId(2), setCode: "trk", collectorNumber: "1" },
    });
    expect(byOldCode).toMatchObject({ found: "card", by: "name", name: "Trek Relic" });
    expect(byOldPrinting).toMatchObject({ found: "card", name: "Trek Relic" });
  });
});

describe("a deck entry's set and number", () => {
  it("finds by the new set's Arena code only that set's own printings, though a dropped set's carry its code", async () => {
    const [promoByNewCode, promoByCode, pennantByNewCode, pennantByCode, pennantByOldCode] =
      await findWrittenCards(database.db, [
        entry("Trek Relic", "NTR", "4"),
        entry("Trek Relic", "TRK", "4"),
        entry("Starfleet Pennant", "NTR", "3"),
        entry("Starfleet Pennant", "TRK", "3"),
        entry("Starfleet Pennant", "OTR", "3"),
      ]);
    expect(promoByNewCode).toMatchObject({ found: "card", by: "name", printing: null });
    expect(promoByCode).toMatchObject({
      by: "set-and-number",
      printing: { scryfallId: syntheticId(4), setCode: "trk", collectorNumber: "4" },
    });
    for (const found of [pennantByNewCode, pennantByCode]) {
      expect(found).toMatchObject({
        by: "set-and-number",
        printing: { scryfallId: syntheticId(6), setCode: "trk", collectorNumber: "3" },
      });
    }
    expect(pennantByOldCode).toMatchObject({ found: "card", by: "name", printing: null });
  });
});

describe("a digital-only printing of the dropped set", () => {
  it("counts in prints, but not in paperprints or papersets, though a paper set took its code (LCB-240)", async () => {
    for (const count of ["prints=2", "paperprints=1", "papersets=1"]) {
      expect(await names(`!"Holo Emitter" ${count}`), count).toEqual(["Holo Emitter"]);
    }
    const [stored] = await database.rows<{ set_code: string; set_id: string }>(
      sql`SELECT set_code, set_id::text FROM digital_printing WHERE scryfall_id = ${syntheticId(8)}`,
    );
    expect(stored).toEqual({ set_code: "trk", set_id: oldTrek.id });
  });
});

// A printing an import from before decision 145 stored with no set ID that reads as
// one: its object stays as it is, and its own set is the one its code names while no
// other set has held that code. altc, a memorabilia set, holds its code alone; trk is
// held by the dropped set and the one that took its code.
describe("a printing stored with no set ID", () => {
  const legacy = (n: number, name: string, set: string, setId?: string) => {
    const printing = syntheticPrinting(n, { name, set, oracle_id: syntheticId(n + 900) });
    const { set_id: _, ...object } = JSON.parse(printing) as Record<string, unknown>;
    return JSON.stringify(setId === undefined ? object : { ...object, set_id: setId });
  };
  const stored = [
    legacy(20, "Legacy Keepsake", "altc"),
    legacy(21, "Legacy Medal", "altc", "undocumented"),
    legacy(22, "Legacy Relic", "trk"),
  ];

  beforeAll(async () => {
    for (const object of stored) {
      await database.rows(sql`INSERT INTO card_printing (data) VALUES (${object}::text::jsonb)`);
    }
  });

  afterAll(async () => {
    await database.rows(sql`DELETE FROM card_printing WHERE name LIKE 'Legacy %'`);
  });

  it("keeps the object as stored, with a null set ID", async () => {
    const rows = await database.rows<{ name: string; set_id: string | null; own: string | null }>(
      sql`SELECT name, set_id, data->>'set_id' AS own FROM card_printing
        WHERE name LIKE 'Legacy %' ORDER BY name`,
    );
    expect(rows).toEqual([
      { name: "Legacy Keepsake", set_id: null, own: null },
      { name: "Legacy Medal", set_id: null, own: "undocumented" },
      { name: "Legacy Relic", set_id: null, own: null },
    ]);
  });

  it("reads its set by its code while no other set has held it, and none once one has", async () => {
    const memorabilia = await names("legacy st:memorabilia include:extras");
    expect(memorabilia).toEqual(["Legacy Keepsake", "Legacy Medal"]);
    expect(await names("legacy")).toEqual(["Legacy Relic"]);
    expect(await names("legacy st:expansion include:extras")).toEqual([]);
  });

  it("matches a deck entry by an alias code while no other set has held the code, and not once one has", async () => {
    const heldAloneLegacy = legacy(23, "Held Alone Relic", "apc");
    await database.rows(
      sql`INSERT INTO card_printing (data) VALUES (${heldAloneLegacy}::text::jsonb)`,
    );
    try {
      const [sharedAlias, aloneAlias] = await findWrittenCards(database.db, [
        entry("Legacy Relic", "NTR", "s22"),
        entry("Held Alone Relic", "AP", "s23"),
      ]);
      expect(sharedAlias).toMatchObject({ found: "card", by: "name", printing: null });
      expect(aloneAlias).toMatchObject({
        found: "card",
        by: "set-and-number",
        printing: { scryfallId: syntheticId(23), setCode: "apc", collectorNumber: "s23" },
      });
    } finally {
      await database.rows(sql`DELETE FROM card_printing WHERE name = 'Held Alone Relic'`);
    }
  });
});
