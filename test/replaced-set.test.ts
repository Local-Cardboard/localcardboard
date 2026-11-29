import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { suggest } from "@/db/search/suggest";
import { findWrittenCards } from "@/db/written-cards";
import { createHttpClient } from "@/lib/http-client";
import { importScryfall } from "@/lib/scryfall/import";
import { openTestDatabase, resetScryfall, type TestDatabase } from "./db";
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
// made-up expansion takes its code. The card file still lists one printing of the
// dropped set, Trek Banner, and Trek Relic moved to the new set.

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

const relic = { name: "Trek Relic", oracle_id: syntheticId(901), collector_number: "1" };
const relicOld = syntheticPrinting(1, {
  ...relic,
  set: "trk",
  set_id: oldTrek.id,
  released_at: "2020-01-01",
});
const relicNew = syntheticPrinting(2, {
  ...relic,
  set: "trk",
  set_id: newTrek.id,
  released_at: "2024-06-01",
});
const bannerOld = syntheticPrinting(3, {
  name: "Trek Banner",
  oracle_id: syntheticId(902),
  collector_number: "2",
  set: "trk",
  set_id: oldTrek.id,
  released_at: "2020-01-01",
});

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  const fake = fakeScryfall({
    sets: [...others, oldTrek],
    lines: [...fixtureLines, relicOld, bannerOld],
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
    lines: [...fixtureLines, bannerOld, relicNew],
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

const names = async (text: string) => (await found(text)).cards.map((card) => card.name);
const printings = async (text: string) =>
  (await found(`${text} unique:prints include:extras`)).cards.map(
    (card) => `${card.name} ${card.printing.setCode} ${card.printing.collectorNumber}`,
  );

describe("a printing's own set", () => {
  it("gives each printing its own set's type, though both carry the code", async () => {
    expect(await printings("trek st:memorabilia")).toEqual(["Trek Banner trk 2"]);
    expect(await printings("trek st:expansion")).toEqual(["Trek Relic trk 1"]);
  });

  it("hides a printing of the dropped memorabilia set as an extra, and leaves it out of autocomplete", async () => {
    expect(await names("trek")).toEqual(["Trek Relic"]);
    expect(await names("trek include:extras")).toEqual(["Trek Banner", "Trek Relic"]);
    const suggested = await suggest(database.db, "trek");
    expect(suggested.mode === "name" && suggested.names.map((shown) => shown.name)).toEqual([
      "Trek Relic",
    ]);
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
      "Trek Banner trk 2",
      "Trek Relic trk 1",
    ]);
    const typedOldName = await found('trek in:"Star Trek"');
    expect(typedOldName.warnings.map((warning) => warning.reason)).toEqual([
      `in: "Star Trek" isn't a set, set type, game, rarity or language`,
    ]);
  });

  it("reads a deck entry's Arena code as the set that holds it, and the dropped set's as none", async () => {
    const entry = (setCode: string) => ({
      section: "main" as const,
      name: "Trek Relic",
      setCode,
      collectorNumber: "1",
    });
    const [byNewCode, byOldCode, byOldPrinting] = await findWrittenCards(database.db, [
      entry("ntr"),
      entry("otr"),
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
