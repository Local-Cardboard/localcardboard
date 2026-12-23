// Laws the imports break today. Each test states the right behaviour and fails on it, so it
// goes red once the bug is fixed. Then make it a plain test.
import { hash } from "node:crypto";
import { renameSync } from "node:fs";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { MTGJSON_SOURCE } from "@/db/prices";
import { search } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import type { ImportDb } from "@/db/staging";
import { parseHiddenTagFile } from "@/lib/hidden-tag-file";
import { createHttpClient } from "@/lib/http-client";
import { importPrices } from "@/lib/mtgjson/import";
import { importScryfall } from "@/lib/scryfall/import";
import { processPrintingLine } from "@/lib/scryfall/printings";
import { importTagFile } from "@/lib/scryfall/tag-import";
import { TAG_FILES } from "@/lib/scryfall/tags";
import { importStockFile } from "@/lib/stock-import";
import { resetScryfall, resetShops, resetTags } from "../db";
import { dayAfter, withTestDatabase } from "../import-helpers";
import {
  cardIdentifierLines,
  fakeMtgjson,
  FIXTURE_DATE,
  identifierRow,
  priceLines,
  priceRow,
  uuids,
} from "../mtgjson-fixtures";
import {
  fakeScryfall,
  fixtureLines,
  ids,
  line,
  syntheticId,
  syntheticPrinting,
} from "../scryfall-fixtures";
import { testShops } from "../search-fixtures";
import {
  artTagLines,
  changedTagLine,
  fakeScryfallTags,
  functionTagLines,
  tagIds,
} from "../tag-fixtures";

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

const changedLine = (id: string, changes: Record<string, unknown>) =>
  JSON.stringify({ ...(JSON.parse(line(id)) as object), ...changes });
const isShown = async (id: string) =>
  (
    await database.rows(
      sql`SELECT FROM card_printing WHERE scryfall_id = ${id} AND missing_since IS NULL`,
    )
  ).length === 1;

// The tests share two nights' card files and one function tag file. Each reads what one odd
// thing in them became, and none changes it.
const reversible = JSON.parse(line(ids.reversible)) as { name: string };
const PREVIEW = syntheticId(1);
const TABBED = syntheticId(2);
const digital = (changes: object) =>
  changedLine(ids.digital, { keywords: ["Specialize"], ...changes });
const cards = fakeScryfall({
  lines: fixtureLines.map((each) => (each === line(ids.digital) ? digital({}) : each)),
});
const secondNight = [
  ...fixtureLines.filter((each) => each !== line(ids.bolt) && each !== line(ids.digital)),
  changedLine(ids.bolt, { flavor_text: "One\u2028two" }),
  digital({ set: "" }),
  JSON.stringify({ ...reversible, id: PREVIEW, games: [] }),
  syntheticPrinting(2, { keywords: ["First\tstrike"] }),
];
// A tag ID as Scryfall may give it: RFC 9562 has no such version or variant.
const UNVERSIONED = "963f4924-4857-0831-1fd5-1f44f8f6e3fd";

const database = withTestDatabase();
beforeAll(async () => {
  await resetShops(database);
  await resetTags(database);
  await resetScryfall(database);
  await loaded(importScryfall(importing(cards)));
  Object.assign(cards.state, {
    updatedAt: dayAfter(cards.state.updatedAt),
    lines: secondNight,
  });
  await loaded(importScryfall(importing(cards)));
  const tags = fakeScryfallTags({
    oracle_tags: [
      ...functionTagLines.slice(1),
      changedTagLine(tagIds.triggerOnceEachTurn, { id: UNVERSIONED }),
      changedTagLine(tagIds.triggerOnceEachTurn, { id: PREVIEW, description: "One\u2029two" }),
    ],
  });
  await loaded(importTagFile({ ...importing(tags), kind: "function" }));
});
// Later files in this Vitest worker may load tags of their own on top of these.
afterAll(() => resetTags(database));

describe("a line of Scryfall's files that holds U+2028 or U+2029 as it is", () => {
  // JSON allows both inside a string, and Node's readline ends a line at either.
  it.fails("keeps its printing shown", async () => {
    expect(await isShown(ids.bolt)).toBe(true);
  });

  it.fails("keeps its tag", async () => {
    expect(await database.rows(sql`SELECT id FROM tag WHERE id = ${PREVIEW}`)).toEqual([
      { id: PREVIEW },
    ]);
  });
});

describe("a digital-only printing whose line turns odd", () => {
  it.fails("keeps its keywords known, as it keeps its row", async () => {
    const [kept] = await database.rows(sql`SELECT
      (SELECT count(*)::int FROM digital_printing WHERE scryfall_id = ${ids.digital}) AS printing,
      (SELECT count(*)::int FROM card_keyword WHERE keyword = 'Specialize') AS keyword`);
    expect(kept).toEqual({ printing: 1, keyword: 1 });
  });
});

describe("a reversible card's printing that no game lists yet", () => {
  // Its oracle ID is only on its sides. A paper one takes the ID its sides share.
  it.fails("counts in prints as a printing of its card", async () => {
    const found = await search(database.db, {
      text: `!"${reversible.name}" prints=2 include:unstocked`,
    });
    expect.assert(found.ok);
    expect(found.cards.map((card) => card.name)).toEqual([reversible.name]);
  });
});

describe("a keyword that holds a control character", () => {
  it.fails("reads the same on its printing as in the keyword list", async () => {
    const listed = await database.rows<{ folded: string }>(
      sql`SELECT folded FROM card_keyword WHERE keyword = ${"First\tstrike"}`,
    );
    expect(
      await database.rows(
        sql`SELECT folded_keywords FROM card_printing WHERE scryfall_id = ${TABBED}`,
      ),
    ).toEqual(listed.map(({ folded }) => ({ folded_keywords: `|${folded}|` })));
  });
});

describe("a tag the import stores", () => {
  // Scryfall's IDs are read without RFC 9562's rules on versions and variants.
  it.fails("can be switched off in the hidden tag file", async () => {
    expect.assert(
      (await database.rows(sql`SELECT FROM tag WHERE id = ${UNVERSIONED}`)).length === 1,
    );
    expect(() => parseHiddenTagFile([{ id: UNVERSIONED, reason: "vandalised" }])).not.toThrow();
  });
});

describe("a printing with a field too large for the columns read from it", () => {
  // It passes the shape, but a number in Postgres has 131,072 digits at most.
  it.fails("costs one odd record, not the whole file", async () => {
    const huge = syntheticPrinting(3, { collector_number: "9".repeat(131_073) });
    const next = { updatedAt: dayAfter(cards.state.updatedAt), lines: [...secondNight, huge] };

    expect(await importScryfall(importing(fakeScryfall(next)))).toMatchObject({
      status: "succeeded",
    });
  });
});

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

  it.fails("dated in the future doesn't keep the next day's file out", async () => {
    const fake = fakeScryfallTags({ ...older, updatedAt: "2999-01-01T09:00:00.000+00:00" });
    await load(fake);
    Object.assign(fake.state, newer);
    await load(fake);

    expect(await isStored()).toBe(true);
  });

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

  it.fails("loses one odd record, not every tag, to an alias too long for the name index", async () => {
    // Letters and digits that hold no repeats, which Postgres would compress.
    const alias = Array.from({ length: 63 }, (_, i) => hash("sha256", `alias ${i}`)).join("");
    const long = changedTagLine(tagIds.elwing, { id: syntheticId(9), aliases: [alias] });
    await load(fakeScryfallTags({ art_tags: [...artTagLines, long] }));

    expect(await isStored()).toBe(true);
  });
});

describe("a price build", () => {
  beforeEach(async () => {
    await database.rows(sql`DELETE FROM card_price`);
    await database.rows(sql`DELETE FROM import_run WHERE source = ${MTGJSON_SOURCE}`);
  });
  const priceOf = async (id: string) =>
    (
      await database.rows<{ price: string }>(
        sql`SELECT price::text FROM card_price WHERE scryfall_id = ${id} AND finish = 'nonfoil'`,
      )
    )[0]?.price;

  it.fails("dated in the future doesn't keep the next day's prices out, even with --force", async () => {
    const build = (date: string, price: string) => ({
      date,
      prices: [priceLines[0]!, priceRow({ uuid: uuids.fireIce[0]!, price, date })],
    });
    const fake = fakeMtgjson(build("2999-01-01", "1.00"));
    await importPrices(importing(fake));
    Object.assign(fake.state, build(FIXTURE_DATE, "2.00"));
    await importPrices({ ...importing(fake), force: true });

    expect(await priceOf(ids.split)).toBe("2.00");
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

    expect(await priceOf(scryfallId)).toBe("1.00");
  });
});

describe("a stock file replaced while its run starts", () => {
  it.fails("is dated by the file whose stock lines were read", async () => {
    await loadShops(database.db, testShops);
    const folder = await mkdtemp(join(tmpdir(), "lcb-replaced-stock-"));
    onTestFinished(() => rm(folder, { recursive: true, force: true }));
    const delivery = async (name: string, modified: Date, quantity: number) => {
      const path = join(folder, name);
      const stock = { finish: "nonfoil", condition: "near_mint", lang: "en", shopPrice: "1.00" };
      await writeFile(path, JSON.stringify([{ scryfallId: ids.split, ...stock, quantity }]));
      await utimes(path, modified, modified);
      return path;
    };
    const first = new Date("2026-11-03T08:00:00.000Z");
    const second = new Date("2026-11-04T08:00:00.000Z");
    const path = await delivery("stock.json", first, 1);
    const next = await delivery("next.json", second, 2);
    // The run reads the file's time, then asks Postgres for the newest file loaded, then
    // opens the file. The next delivery is moved into place in between.
    const db: ImportDb = {
      withSession: (work) =>
        database.db.withSession((session, stage) => {
          const select = session.select.bind(session);
          const asked = vi.spyOn(session, "select").mockImplementationOnce(((fields: never) => {
            renameSync(next, path);
            return select(fields);
          }) as typeof session.select);
          onTestFinished(() => asked.mockRestore());
          return work(session, stage);
        }),
    };
    await loaded(importStockFile(db, testShops[0]!.slug, path));

    expect(
      await database.rows(sql`SELECT quantity, arrived_at = ${second.toISOString()} AS dated
        FROM stock_line JOIN stock_arrival USING (shop_id)`),
    ).toEqual([{ quantity: 2, dated: true }]);
  });
});
