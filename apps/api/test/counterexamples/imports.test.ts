// Laws the imports break today. Each test states the right behaviour and fails on it, so it
// goes red once the bug is fixed. Then make it a plain test.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MTGJSON_SOURCE } from "@/db/prices";
import { createHttpClient } from "@/lib/http-client";
import { importPrices } from "@/lib/mtgjson/import";
import { importScryfall } from "@/lib/scryfall/import";
import { processPrintingLine } from "@/lib/scryfall/printings";
import { importTagFile } from "@/lib/scryfall/tag-import";
import { TAG_FILES } from "@/lib/scryfall/tags";
import { resetScryfall, resetShops, resetTags } from "../db";
import { withTestDatabase } from "../import-helpers";
import {
  cardIdentifierLines,
  fakeMtgjson,
  identifierRow,
  priceLines,
  priceRow,
} from "../mtgjson-fixtures";
import { fakeScryfall, syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { artTagLines, fakeScryfallTags, tagIds } from "../tag-fixtures";

type Fetch = ReturnType<typeof fakeScryfall>["fetch"];
const importing = (fake: { fetch: Fetch }) => ({
  db: database.db,
  client: createHttpClient({ fetch: fake.fetch, sleep: async () => {} }),
});

// Loads a file that must load, so a test fails on its law and not on its setup.
async function loaded<T extends { status: string }>(run: Promise<T>): Promise<T> {
  const outcome = await run;
  if (outcome.status !== "succeeded") throw new Error(JSON.stringify(outcome));
  return outcome;
}

const database = withTestDatabase();
beforeAll(async () => {
  await resetShops(database);
  await resetTags(database);
  await resetScryfall(database);
  await loaded(importScryfall(importing(fakeScryfall())));
});
// Later files in this Vitest worker may load tags of their own on top of these.
afterAll(() => resetTags(database));

// Every source's runs share the check of a file's date (src/db/import-run.ts). The art tag
// file is the quickest to load.
describe("a tag file", () => {
  beforeEach(async () => {
    await database.rows(sql`DELETE FROM tag WHERE kind = 'art'`);
    await database.rows(sql`DELETE FROM import_run WHERE source = ${TAG_FILES.art.source}`);
  });
  const isStored = async () =>
    (await database.rows(sql`SELECT FROM tag WHERE id = ${tagIds.elwing}`)).length === 1;
  const withoutElwing = artTagLines.filter((each) => !each.includes(`"id":"${tagIds.elwing}"`));
  const older = { updatedAt: "2026-10-28T09:00:00.000+00:00", art_tags: withoutElwing };
  const newer = { updatedAt: "2026-10-29T09:00:00.000+00:00", art_tags: artTagLines };
  const load = (fake: ReturnType<typeof fakeScryfallTags>, flags = {}) =>
    importTagFile({ ...importing(fake), kind: "art", ...flags });

  it.fails("listed again after an older one was forced is loaded again", async () => {
    const fake = fakeScryfallTags(newer);
    await loaded(load(fake));
    Object.assign(fake.state, older);
    await loaded(load(fake, { force: true, allowMissing: true }));
    expect.assert(!(await isStored()));
    Object.assign(fake.state, newer);
    await load(fake);

    expect(await isStored()).toBe(true);
  });
});

describe("a price build", () => {
  beforeEach(async () => {
    await database.rows(sql`DELETE FROM card_price`);
    await database.rows(sql`DELETE FROM import_run WHERE source = ${MTGJSON_SOURCE}`);
  });
  it.fails("loaded again has the price of a printing added since", async () => {
    const [uuid, scryfallId] = [syntheticId(0xb01), syntheticId(4)];
    const fake = fakeMtgjson({
      prices: [...priceLines, priceRow({ uuid, price: "1.00" })],
      cardIdentifiers: [...cardIdentifierLines, identifierRow({ uuid, scryfallId })],
    });
    await loaded(importPrices(importing(fake)));
    // The day's card file comes later, and the price import runs once more.
    const added = processPrintingLine(syntheticPrinting(4), 1);
    expect.assert(added.kind === "printing");
    await database.rows(
      sql`INSERT INTO card_printing (data) VALUES (${added.printing.json}::text::jsonb)`,
    );
    await importPrices(importing(fake));

    expect(
      await database.rows(
        sql`SELECT price::text FROM card_price WHERE scryfall_id = ${scryfallId}`,
      ),
    ).toEqual([{ price: "1.00" }]);
  });
});
