import { asc, eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cardPrice, importRun } from "@/db/schema";
import { createHttpClient, userAgent } from "@/lib/http-client";
import { MtgjsonTally } from "@/lib/mtgjson/csv";
import { checkPrices, importPrices, type PriceImportOptions } from "@/lib/mtgjson/import";
import { importScryfall } from "@/lib/scryfall/import";
import { resetScryfall } from "./db";
import { dayAfter, expectPublication, withTestDatabase } from "./import-helpers";
import {
  cardIdentifierLines,
  EXPECTED_PRICES,
  expectedPrices,
  fakeMtgjson,
  FIXTURE_DATE,
  identifierRow,
  IDENTIFIER_ROWS,
  PRICE_ROWS,
  priceLines,
  priceRow,
  pricesOn,
  TCGPLAYER_ROWS,
  tokenIdentifierLines,
  uuids,
} from "./mtgjson-fixtures";
import {
  fakeScryfall,
  fixtureLines,
  ids,
  syntheticId,
  syntheticPrinting,
} from "./scryfall-fixtures";

const database = withTestDatabase();
const resetPrices = async () => {
  await database.rows(sql`TRUNCATE card_price`);
  await database.rows(sql`DELETE FROM import_run WHERE source = 'mtgjson'`);
};

// The Scryfall fixture printings are the catalogue every price test runs against.
beforeAll(async () => {
  await resetScryfall(database);
  await importScryfall({ db: database.db, client: clientFor(fakeScryfall()) });
});
beforeEach(resetPrices);

type Fake = ReturnType<typeof fakeMtgjson>;
function clientFor(fake: { fetch: Fake["fetch"] }) {
  return createHttpClient({ fetch: fake.fetch, sleep: async () => {} });
}
const check = (fake: Fake) => checkPrices(clientFor(fake));
const run = (
  fake: Fake,
  options: Partial<Pick<PriceImportOptions, "db" | "force" | "allowMissing">> = {},
) => importPrices({ db: database.db, client: clientFor(fake), ...options });

async function load(...args: Parameters<typeof run>) {
  const result = await run(...args);
  if (result.status !== "succeeded") throw new Error(`expected a load, got ${result.status}`);
  return result;
}

async function fail(...args: Parameters<typeof run>) {
  const result = await run(...args);
  if (result.status !== "failed") throw new Error(`expected a failure, got ${result.status}`);
  return result.error;
}

// MTGJSON's next build, as the fake serves it: `date`'s file, with `prices` (the
// fixture's, re-dated, unless given).
function nextBuild(fake: Fake, date: string, prices = pricesOn(date)) {
  Object.assign(fake.state, { date, version: `5.3.0+${date.replaceAll("-", "")}`, prices });
}

// The fixture's build loaded, with the fake and the prices it stored.
async function loaded() {
  const fake = fakeMtgjson();
  await load(fake);
  return { fake, before: await storedPrices() };
}

const birds = "0003aa31-d42e-4972-9fb9-086aefe29a2c";
const fireIce = ids.split;
// Lightning Bolt's only non-foil TCGplayer row, in any build's file.
const isBoltNonfoil = (line: string) =>
  line.includes(uuids.bolt) && line.startsWith("normal,") && line.includes("tcgplayer");
// The Oct 29 file without Birds of Paradise's TCGplayer prices, or only its foil one.
const withoutBirds = () =>
  pricesOn("2026-10-29").filter(
    (line) =>
      !(line.endsWith("67e1f03c-37c4-5752-9ee2-ac5049cb0a8b") && line.includes("tcgplayer")),
  );
const birdsFoil =
  "foil,USD,2026-10-29,paper,14.37,tcgplayer,retail,67e1f03c-37c4-5752-9ee2-ac5049cb0a8b";
const withoutBirdsFoil = () => pricesOn("2026-10-29").filter((line) => line !== birdsFoil);

const peakMemory = expect.any(Number);

const storedPrices = () =>
  database.db.select().from(cardPrice).orderBy(asc(cardPrice.scryfallId), asc(cardPrice.finish));
const priceOf = (rows: Awaited<ReturnType<typeof storedPrices>>, id: string, finish: string) =>
  rows.find((row) => row.scryfallId === id && row.finish === finish);

// Scryfall ID → finish → price, like `expectedPrices`.
async function priceTable() {
  const table: Record<string, Record<string, string>> = {};
  for (const row of await storedPrices()) (table[row.scryfallId] ??= {})[row.finish] = row.price;
  return table;
}

const runs = () =>
  database.db
    .select()
    .from(importRun)
    .where(eq(importRun.source, "mtgjson"))
    .orderBy(asc(importRun.id));

describe("importPrices", () => {
  it("stores TCGplayer's price for each fixture printing and finish, and logs the run", async () => {
    const result = await load(fakeMtgjson());
    expect(result).toMatchObject({
      status: "succeeded",
      date: "2026-10-28",
      fileUri: "https://mtgjson.com/api/v5/csv/cardPrices.csv.gz",
    });
    expect(await priceTable()).toEqual(expectedPrices);

    const rows = await storedPrices();
    expect(rows).toHaveLength(EXPECTED_PRICES);
    for (const row of rows) {
      expect(row).toMatchObject({
        provider: "tcgplayer",
        currency: "USD",
        priceDate: "2026-10-28",
      });
    }

    expect(result.counts).toMatchObject({
      identifierRows: IDENTIFIER_ROWS,
      withoutScryfallId: 0,
      priceRows: PRICE_ROWS,
      tcgplayerRows: TCGPLAYER_ROWS,
      tcgplayerByFinish: { nonfoil: 21, foil: 15, etched: 1 },
      oddRecords: [],
      notInCatalogue: 0,
      finishNotOnPrinting: 0,
      added: EXPECTED_PRICES,
      changed: 0,
      redated: 0,
      keptFromBefore: 0,
      mtgjsonVersion: "5.3.0+20261028",
      peakMemoryMb: peakMemory,
    });
    const [logged] = await runs();
    expect(logged).toMatchObject({
      status: "succeeded",
      fileUri: "https://mtgjson.com/api/v5/csv/cardPrices.csv.gz",
      fileUpdatedAt: new Date("2026-10-28T00:00:00Z"),
      error: null,
    });
    expect(logged?.counts).toEqual(JSON.parse(JSON.stringify(result.counts)));
  });

  it("skips a night MTGJSON hasn't rebuilt after reading only Meta.json and its checksum, naming the build", async () => {
    const { fake } = await loaded();
    fake.requests.length = 0;

    expect(await run(fake)).toEqual({
      status: "unchanged",
      date: "2026-10-28",
      fileUri: "https://mtgjson.com/api/v5/csv/cardPrices.csv.gz",
      counts: { peakMemoryMb: peakMemory },
    });
    expect(fake.requests.map((r) => r.url)).toEqual([
      "https://mtgjson.com/api/v5/Meta.json.sha256",
      "https://mtgjson.com/api/v5/Meta.json",
    ]);
  });

  describe("failures change nothing", () => {
    it("counts faces that disagree toward the limit of 10 odd records, and rolls back past it, logging the build and what was read", async () => {
      const { fake, before } = await loaded();
      fake.state.date = "2026-10-29";
      const tenOdd = Array.from({ length: 10 }, () =>
        priceRow({ uuid: uuids.bolt, price: "lots", date: "2026-10-29" }),
      );
      fake.state.prices = [
        ...pricesOn("2026-10-29").map((line) =>
          line.startsWith("foil,") && line.endsWith(uuids.fireIce[1]) && line.includes("tcgplayer")
            ? line.replace(",60.0,", ",65.0,")
            : line,
        ),
        ...tenOdd,
      ];
      expect(await fail(fake)).toContain(
        "more than 10 odd records, so the format may have changed",
      );
      expect(await storedPrices()).toEqual(before);
      const [, failed] = await runs();
      expect(failed).toMatchObject({
        status: "failed",
        fileUpdatedAt: new Date("2026-10-29T00:00:00Z"),
        counts: {
          mtgjsonVersion: "5.3.0+20261028",
          tcgplayerRows: TCGPLAYER_ROWS + 10,
          peakMemoryMb: peakMemory,
        },
      });
    });

    it("stops at 8 odd rows and 3 printings whose faces disagree, logging all 11", async () => {
      const { fake, before } = await loaded();
      fake.state.date = "2026-10-29";
      // Fire // Ice's second face disagrees on both its prices, Delver's on its non-foil.
      const disagreeing = [
        `foil,USD,2026-10-29,paper,60.0,tcgplayer,retail,${uuids.fireIce[1]}`,
        `normal,USD,2026-10-29,paper,3.46,tcgplayer,retail,${uuids.fireIce[1]}`,
        `normal,USD,2026-10-29,paper,0.31,tcgplayer,retail,${uuids.delver[1]}`,
      ];
      const prices = pricesOn("2026-10-29").map((line) =>
        disagreeing.includes(line) ? line.replace(/,paper,[\d.]+,/, ",paper,99.0,") : line,
      );
      const eightOdd = Array.from({ length: 8 }, () =>
        priceRow({ uuid: uuids.bolt, price: "lots", date: "2026-10-29" }),
      );
      fake.state.prices = [...prices, ...eightOdd];
      const first = prices.length + 1;
      expect(await fail(fake)).toBe(
        "more than 10 odd records, so the format may have changed; nothing was changed. " +
          `First problems: cardPrices.csv line ${first}: price 'lots' isn't a number; ` +
          `cardPrices.csv line ${first + 1}: price 'lots' isn't a number; ` +
          `cardPrices.csv line ${first + 2}: price 'lots' isn't a number`,
      );
      expect(await storedPrices()).toEqual(before);
      const [, failed] = await runs();
      const logged = (failed?.counts as { oddRecords: { problem: string }[] }).oddRecords;
      expect(logged).toHaveLength(11);
      expect(logged.filter((odd) => odd.problem.startsWith("different "))).toHaveLength(3);
    });

    it("fails when the price file is from a different day than Meta.json", async () => {
      const { fake, before } = await loaded();
      fake.state.date = "2026-10-29";
      expect(await fail(fake)).toContain(
        "but Meta.json says 2026-10-29. MTGJSON may be partway through publishing",
      );
      expect(await storedPrices()).toEqual(before);
    });

    // Prices are never replaced by older ones, so a build from 2999 would keep every later one out.
    it("fails when the build is dated ahead of time, with --force too, and loads the next one", async () => {
      const { fake, before } = await loaded();
      nextBuild(fake, "2999-01-01");
      expect(await fail(fake)).toContain("over a day in the future");
      expect(await fail(fake, { force: true })).toContain("over a day in the future");
      expect(await storedPrices()).toEqual(before);

      nextBuild(fake, "2026-10-29");
      await load(fake);
      expect(priceOf(await storedPrices(), ids.bolt, "nonfoil")?.priceDate).toBe("2026-10-29");
    });

    it("fails when a download never matches its published checksum", async () => {
      const fake = fakeMtgjson({ badChecksumFor: "csv/cardPrices.csv.gz" });
      expect(await fail(fake)).toContain(
        "https://mtgjson.com/api/v5/csv/cardPrices.csv.gz: gave up after 4 tries (SHA-256",
      );
      expect(await storedPrices()).toEqual([]);
    });

    it("fails when the next build's Meta.json never matches its published checksum", async () => {
      const { fake, before } = await loaded();
      nextBuild(fake, "2026-10-29");
      fake.state.badChecksumFor = "Meta.json";
      expect(await fail(fake)).toContain(
        "https://mtgjson.com/api/v5/Meta.json: gave up after 4 tries (SHA-256",
      );
      expect(await storedPrices()).toEqual(before);
    });

    it("fails when a download sends more than its file may hold", async () => {
      const { fake, before } = await loaded();
      nextBuild(fake, "2026-10-29");
      // Meta.json is the smallest file, so a long version oversizes it cheaply.
      fake.state.version = "5.3.0+".padEnd(64 * 1024, "0");
      expect(await fail(fake)).toContain(
        "https://mtgjson.com/api/v5/Meta.json: gave up after 4 tries " +
          "(sent more than the 65536 bytes the file may hold)",
      );
      const [, failed] = await runs();
      expect(failed?.status).toBe("failed");
      expect(await storedPrices()).toEqual(before);
    });

    it("fails when the file has no TCGplayer prices at all, even on the first run", async () => {
      const fake = fakeMtgjson({
        prices: priceLines.filter((line) => !line.includes("tcgplayer")),
      });
      expect(await fail(fake)).toContain("MTGJSON's price file has no TCGplayer prices");
      expect(await storedPrices()).toEqual([]);
    });
  });
});

const nothingLinked =
  "safety brake: the run found 37 of 37 TCGplayer prices linked to no printing (100.0%), " +
  "so nothing was changed. If that is real, rerun with --allow-missing.";

// The merge and the brake, through the run: each test's earlier night is a real run, so
// the brake compares with a real run's row.
describe("importPrices: the merge and the brake", () => {
  it("drops a finish the printing doesn't come in, and ignores printings not in the catalogue", async () => {
    const { counts } = await load(
      fakeMtgjson({
        prices: [
          ...priceLines,
          // Lightning Bolt's M11 printing doesn't come in etched.
          priceRow({ uuid: uuids.bolt, finish: "etched", price: "9.99" }),
          // Digital-only, so never loaded; and an ID in no list.
          priceRow({ uuid: uuids.digital, price: "0.50" }),
          priceRow({ uuid: uuids.unknown, price: "0.50" }),
        ],
      }),
    );
    expect(counts).toMatchObject({
      finishNotOnPrinting: 1,
      notInCatalogue: 2,
      added: EXPECTED_PRICES,
      oddRecords: [],
    });
    expect(await priceTable()).toEqual(expectedPrices);
  });

  it("lists faces that disagree on a price as odd, and leaves that price as it was", async () => {
    const { fake } = await loaded();
    nextBuild(
      fake,
      "2026-10-29",
      pricesOn("2026-10-29").map((line) =>
        line ===
        priceRow({ uuid: uuids.fireIce[1], finish: "foil", price: "60.0", date: "2026-10-29" })
          ? priceRow({ uuid: uuids.fireIce[1], finish: "foil", price: "65.0", date: "2026-10-29" })
          : line,
      ),
    );
    const { counts } = await load(fake);
    expect(counts).toMatchObject({ keptFromBefore: 0 });
    expect(counts.oddRecords).toEqual([
      {
        file: "cardPrices.csv",
        line: 2,
        problem: `different foil prices for one printing (${fireIce}): 60.00, 65.00`,
      },
    ]);
    const stored = await storedPrices();
    expect(priceOf(stored, fireIce, "foil")).toMatchObject({
      price: "60.00",
      priceDate: "2026-10-28",
    });
    expect(priceOf(stored, fireIce, "nonfoil")).toMatchObject({
      price: "3.46",
      priceDate: "2026-10-29",
    });
  });

  it("lists a price skipped as odd once, not also as kept from before, and leaves it as it was", async () => {
    const { fake } = await loaded();
    // Oct 29: Lightning Bolt's only non-foil TCGplayer row has a broken price.
    nextBuild(
      fake,
      "2026-10-29",
      pricesOn("2026-10-29").map((line) =>
        isBoltNonfoil(line)
          ? priceRow({ uuid: uuids.bolt, price: "lots", date: "2026-10-29" })
          : line,
      ),
    );
    const { counts } = await load(fake);
    expect(counts).toMatchObject({ keptFromBefore: 0, redated: EXPECTED_PRICES - 1 });
    expect(counts.oddRecords).toMatchObject([
      { file: "cardPrices.csv", problem: "price 'lots' isn't a number" },
    ]);
    expect(priceOf(await storedPrices(), ids.bolt, "nonfoil")).toMatchObject({
      price: "1.02",
      priceDate: "2026-10-28",
    });
  });

  it("never replaces a price with an older one", async () => {
    const fake = fakeMtgjson();
    nextBuild(fake, "2026-10-29");
    await load(fake);
    await expectPublication(database, 1n, 1n);
    // An older build is left unread, so only a person's --force gets it to the merge.
    nextBuild(
      fake,
      FIXTURE_DATE,
      priceLines.map((line) =>
        isBoltNonfoil(line) ? priceRow({ uuid: uuids.bolt, price: "5.00" }) : line,
      ),
    );
    expect(await run(fake)).toMatchObject({ status: "unchanged" });
    const { counts } = await load(fake, { force: true });
    expect(counts).toMatchObject({ added: 0, changed: 0, redated: 0 });
    await expectPublication(database, 1n, 1n);
    expect(priceOf(await storedPrices(), ids.bolt, "nonfoil")).toMatchObject({
      price: "1.02",
      priceDate: "2026-10-29",
    });
  });

  it("skips a search refresh when only the market price date changes, and requests a full build when a price changes", async () => {
    const { fake } = await loaded();
    nextBuild(fake, "2026-10-29");
    const { counts } = await load(fake);
    expect(counts.added).toBe(0);
    expect(counts.changed).toBe(0);
    expect(counts.redated).toBeGreaterThan(0);
    await expectPublication(database, 1n, 1n);

    nextBuild(
      fake,
      "2026-10-30",
      pricesOn("2026-10-30").map((line) =>
        isBoltNonfoil(line)
          ? priceRow({ uuid: uuids.bolt, price: "1.10", date: "2026-10-30" })
          : line,
      ),
    );
    const updated = await load(fake);
    expect(updated.counts.changed).toBe(1);
    await expectPublication(database, 2n, 2n);
  });

  it("on the next day, updates changed prices, re-dates the rest, and keeps ones that dropped out", async () => {
    const { fake, before } = await loaded();

    // Oct 29: Lightning Bolt's non-foil price moves, and Birds of Paradise's foil
    // price drops out of the file.
    nextBuild(
      fake,
      "2026-10-29",
      withoutBirdsFoil().map((line) =>
        line ===
        "normal,USD,2026-10-29,paper,1.02,tcgplayer,retail,6ca7af0b-4b6a-59ba-90be-6da4f62bcff1"
          ? "normal,USD,2026-10-29,paper,1.10,tcgplayer,retail,6ca7af0b-4b6a-59ba-90be-6da4f62bcff1"
          : line,
      ),
    );
    const { counts } = await load(fake);
    expect(counts).toMatchObject({
      added: 0,
      changed: 1,
      redated: EXPECTED_PRICES - 2,
      keptFromBefore: 1,
    });
    const after = await storedPrices();
    expect(priceOf(after, ids.bolt, "nonfoil")).toMatchObject({
      price: "1.10",
      priceDate: "2026-10-29",
    });
    expect(priceOf(after, ids.bolt, "nonfoil")?.updatedAt.getTime()).toBeGreaterThanOrEqual(
      priceOf(before, ids.bolt, "nonfoil")!.updatedAt.getTime(),
    );
    expect(priceOf(after, ids.bolt, "foil")).toMatchObject({
      price: "6.89",
      priceDate: "2026-10-29",
    });
    expect(priceOf(after, ids.bolt, "foil")?.updatedAt).toEqual(
      priceOf(before, ids.bolt, "foil")?.updatedAt,
    );
    expect(priceOf(after, birds, "foil")).toMatchObject({
      price: "14.37",
      priceDate: "2026-10-28",
    });
    expect(after).toHaveLength(EXPECTED_PRICES);
  });

  it("loads the rest when there are 10 odd records", async () => {
    const { counts } = await load(
      fakeMtgjson({
        prices: [
          ...priceLines,
          ...Array.from({ length: 10 }, () => priceRow({ uuid: uuids.bolt, price: "lots" })),
        ],
      }),
    );
    expect(counts).toMatchObject({ added: EXPECTED_PRICES });
    expect(counts.oddRecords).toHaveLength(10);
    expect(await priceTable()).toEqual(expectedPrices);
  });

  // The brake compares with the last successful run's row, so these start with a run.
  describe("the safety brake", () => {
    it("stops when TCGplayer prices drop by more than 5%, changing nothing, unless a person allows it", async () => {
      const { fake, before } = await loaded();
      // Birds of Paradise's two prices leave: 35 of 37 rows, a 5.4% drop.
      nextBuild(fake, "2026-10-29", withoutBirds());
      expect(await fail(fake)).toBe(
        "safety brake: 2 of 37 TCGplayer prices (5.4%) would go, so nothing was changed. " +
          "If the drop is real, rerun with --allow-missing.",
      );
      expect(await storedPrices()).toEqual(before);

      const { counts } = await load(fake, { allowMissing: true });
      expect(counts).toMatchObject({
        brakeOverridden: [{ what: "TCGplayer prices", wouldGo: 2, outOf: 37 }],
        keptFromBefore: 2,
      });
    });

    it("has no earlier file to compare a first run's with", async () => {
      const { counts } = await load(
        fakeMtgjson({ prices: [priceLines[0]!, priceRow({ uuid: uuids.bolt, price: "1.02" })] }),
      );
      expect(counts).toMatchObject({ added: 1 });
    });

    it("lets a drop of 5% or less through", async () => {
      const { fake } = await loaded();
      // Birds of Paradise's foil price leaves: 36 of 37 rows, a 2.7% drop.
      nextBuild(fake, "2026-10-29", withoutBirdsFoil());
      const { counts } = await load(fake);
      expect(counts).toMatchObject({ keptFromBefore: 1 });
      expect(counts).not.toHaveProperty("brakeOverridden");
    });

    const headerOnlyIdLists = {
      cardIdentifiers: [cardIdentifierLines[0]!],
      tokenIdentifiers: [tokenIdentifierLines[0]!],
    };

    it("stops a first run whose ID lists link none of its prices to a printing", async () => {
      expect(await fail(fakeMtgjson(headerOnlyIdLists))).toBe(nothingLinked);
      expect(await storedPrices()).toEqual([]);
      const [failed] = await runs();
      expect(failed?.counts).toMatchObject({
        brakeStopped: [{ what: "TCGplayer prices linked to no printing", wouldGo: 37, outOf: 37 }],
      });
    });

    it("stops a night whose ID lists link none of its prices, leaving every price as it was, and loads that build once its lists link", async () => {
      const { fake, before } = await loaded();
      nextBuild(fake, "2026-10-29");
      const lists = {
        cardIdentifiers: fake.state.cardIdentifiers,
        tokenIdentifiers: fake.state.tokenIdentifiers,
      };
      Object.assign(fake.state, headerOnlyIdLists);
      expect(await fail(fake)).toBe(nothingLinked);
      expect(await storedPrices()).toEqual(before);

      Object.assign(fake.state, lists);
      const { counts } = await load(fake);
      expect(counts).toMatchObject({ notInCatalogue: 0, redated: EXPECTED_PRICES });
    });

    it("lets ID lists that link none of the prices through when a person allows it, keeping every price", async () => {
      const { fake } = await loaded();
      nextBuild(fake, "2026-10-29");
      Object.assign(fake.state, headerOnlyIdLists);
      const { counts } = await load(fake, { allowMissing: true });
      expect(counts).toMatchObject({
        brakeOverridden: [
          { what: "TCGplayer prices linked to no printing", wouldGo: 37, outOf: 37 },
        ],
        notInCatalogue: TCGPLAYER_ROWS,
        keptFromBefore: EXPECTED_PRICES,
      });
    });

    it("names both limits, each with its share, when a night trips both, and logs both", async () => {
      const { fake, before } = await loaded();
      // Birds of Paradise's two prices leave, and the ID lists link none of the other 35.
      nextBuild(fake, "2026-10-29", withoutBirds());
      Object.assign(fake.state, headerOnlyIdLists);
      const both = [
        { what: "TCGplayer prices", wouldGo: 2, outOf: 37 },
        { what: "TCGplayer prices linked to no printing", wouldGo: 35, outOf: 35 },
      ];
      expect(await fail(fake)).toBe(
        "safety brake: 2 of 37 TCGplayer prices (5.4%) would go and the run found 35 of 35 " +
          "TCGplayer prices linked to no printing (100.0%), so nothing was changed. " +
          "If each is real, rerun with --allow-missing.",
      );
      expect(await storedPrices()).toEqual(before);
      const [, failed] = await runs();
      expect(failed?.counts).toMatchObject({ brakeStopped: both });

      const { counts } = await load(fake, { allowMissing: true });
      expect(counts).toMatchObject({ brakeOverridden: both });
    });
  });
});

// MTGJSON lists each of its IDs once, in its card or its token ID list. The
// card list is staged before the token list, and each list in file order, so `first` and
// `second` below are the order the two listings of one ID are staged in.
describe("importPrices: an MTGJSON ID listed twice", () => {
  const bolt = ids.bolt;
  const asBolt = identifierRow({ uuid: uuids.bolt, scryfallId: bolt });
  const asBirds = identifierRow({ uuid: uuids.bolt, scryfallId: birds });
  // The fixture's ID lists without Lightning Bolt's own listing.
  const cards = cardIdentifierLines.filter((line) => !line.startsWith(`${uuids.bolt},`));
  const tokens = tokenIdentifierLines;

  // Lightning Bolt's MTGJSON ID listed twice, as `first` then `second`.
  function listedTwice(first: string, second: string) {
    return [
      {
        lists: "card list, then token list",
        cardIdentifiers: [...cards, first],
        tokenIdentifiers: [...tokens, second],
      },
      {
        lists: "twice in the card list",
        cardIdentifiers: [...cards, first, second],
        tokenIdentifiers: tokens,
      },
      {
        lists: "twice in the token list",
        cardIdentifiers: cards,
        tokenIdentifiers: [...tokens, first, second],
      },
    ];
  }
  const withoutBolt = Object.fromEntries(
    Object.entries(expectedPrices).filter(([id]) => id !== bolt),
  );
  const conflict = (line: number) => ({
    file: "cardPrices.csv",
    line,
    problem: `different printings for one MTGJSON ID (${uuids.bolt}): ${birds}, ${bolt}`,
  });

  it.each(listedTwice(asBolt, asBolt))(
    "links an ID listed twice with one Scryfall ID once: $lists",
    async (lists) => {
      const { counts } = await load(fakeMtgjson(lists));
      expect(await priceTable()).toEqual(expectedPrices);
      expect(counts).toMatchObject({
        identifierRows: IDENTIFIER_ROWS + 1,
        notInCatalogue: 0,
        finishNotOnPrinting: 0,
        added: EXPECTED_PRICES,
        oddRecords: [],
      });
    },
  );

  it.each([...listedTwice(asBolt, asBirds), ...listedTwice(asBirds, asBolt)])(
    "withholds the prices of an ID listed with two Scryfall IDs, in either order, and loads the rest: $lists",
    async (lists) => {
      const { counts } = await load(fakeMtgjson(lists));
      // Birds of Paradise's own prices, under its own MTGJSON ID, still load.
      expect(await priceTable()).toEqual(withoutBolt);
      expect(counts).toMatchObject({
        identifierRows: IDENTIFIER_ROWS + 1,
        tcgplayerRows: TCGPLAYER_ROWS,
        notInCatalogue: 0,
        finishNotOnPrinting: 0,
        added: EXPECTED_PRICES - 2,
        keptFromBefore: 0,
      });
      expect(counts.oddRecords).toEqual([conflict(10), conflict(11)]);
    },
  );

  it("leaves a withheld price as it was, re-dating every other, and counts it odd, not kept from before", async () => {
    const { fake, before } = await loaded();
    nextBuild(fake, "2026-10-29");
    Object.assign(fake.state, {
      cardIdentifiers: [...cards, asBirds],
      tokenIdentifiers: [...tokens, asBolt],
    });
    const { counts } = await load(fake);
    expect(counts).toMatchObject({
      added: 0,
      changed: 0,
      redated: EXPECTED_PRICES - 2,
      keptFromBefore: 0,
      notInCatalogue: 0,
    });
    expect(counts.oddRecords).toEqual([conflict(10), conflict(11)]);
    const after = await storedPrices();
    expect(after.filter((p) => p.scryfallId === bolt)).toEqual(
      before.filter((p) => p.scryfallId === bolt),
    );
    expect(after.filter((p) => p.scryfallId !== bolt).map((p) => p.priceDate)).toEqual(
      Array.from({ length: EXPECTED_PRICES - 2 }, () => "2026-10-29"),
    );
  });

  it("counts withheld prices toward the limit of 10 odd records, and rolls back past it", async () => {
    const { fake, before } = await loaded();
    nextBuild(fake, "2026-10-29", [
      ...pricesOn("2026-10-29"),
      ...Array.from({ length: 9 }, () =>
        priceRow({ uuid: uuids.bolt, price: "lots", date: "2026-10-29" }),
      ),
    ]);
    Object.assign(fake.state, { cardIdentifiers: [...cards, asBolt, asBirds] });
    expect(await fail(fake)).toContain("more than 10 odd records, so the format may have changed");
    expect(await storedPrices()).toEqual(before);
    const [, failed] = await runs();
    const logged = (failed?.counts as { oddRecords: { problem: string }[] }).oddRecords;
    expect(logged).toHaveLength(11);
    expect(logged.filter((odd) => odd.problem.startsWith("different printings"))).toHaveLength(2);
  });

  it("leaves withheld prices out of the share linked to no printing, which still stops the run", async () => {
    // The ID lists hold only Lightning Bolt's two listings: its 2 prices are withheld and
    // the other 35 link to nothing.
    const lists = {
      cardIdentifiers: [cardIdentifierLines[0]!, asBolt],
      tokenIdentifiers: [tokenIdentifierLines[0]!, asBirds],
    };
    expect(await fail(fakeMtgjson(lists))).toBe(
      "safety brake: the run found 35 of 37 TCGplayer prices linked to no printing (94.6%), " +
        "so nothing was changed. If that is real, rerun with --allow-missing.",
    );
    expect(await storedPrices()).toEqual([]);
  });

  it("reads to the same counts as --check, which can't see what the save withholds", async () => {
    const fake = fakeMtgjson({
      cardIdentifiers: [...cards, asBolt],
      tokenIdentifiers: [...tokens, asBirds],
    });
    const report = await check(fake);
    const { counts } = await load(fake);
    expect(report).toMatchObject({
      identifierRows: counts.identifierRows,
      priceRows: counts.priceRows,
      tcgplayerRows: counts.tcgplayerRows,
      tcgplayerByFinish: counts.tcgplayerByFinish,
      oddRecords: [],
    });
    expect(counts.oddRecords).toEqual([conflict(10), conflict(11)]);
  });
});

describe("checkPrices (--check)", () => {
  // What reading MTGJSON's files found, as a run logs it and --check reports it.
  const reading = (counts: ReturnType<MtgjsonTally["summary"]>) => ({
    identifierRows: counts.identifierRows,
    withoutScryfallId: counts.withoutScryfallId,
    priceRows: counts.priceRows,
    tcgplayerRows: counts.tcgplayerRows,
    tcgplayerByFinish: counts.tcgplayerByFinish,
    oddRecords: counts.oddRecords,
  });

  it("reads the same files as a run does, to the same counts and odd records", async () => {
    const twoOdd = Array.from({ length: 2 }, () =>
      priceRow({ uuid: uuids.bolt, price: "lots", date: FIXTURE_DATE }),
    );
    const fake = fakeMtgjson({ prices: [...priceLines, ...twoOdd] });
    const { counts } = await load(fake);
    const report = await check(fake);

    expect(reading(report)).toEqual(reading(counts));
    // An odd row still counts as read, as a TCGplayer row.
    expect(report).toMatchObject({ priceRows: PRICE_ROWS + 2, tcgplayerRows: TCGPLAYER_ROWS + 2 });
    expect(report.oddRecords).toEqual([
      { file: "cardPrices.csv", line: PRICE_ROWS + 2, problem: "price 'lots' isn't a number" },
      { file: "cardPrices.csv", line: PRICE_ROWS + 3, problem: "price 'lots' isn't a number" },
    ]);
  });

  it("reports zero TCGplayer rows when their absence would stop the import", async () => {
    const fake = fakeMtgjson({
      prices: priceLines.filter((line) => !line.includes("tcgplayer")),
    });
    const report = await check(fake);
    expect(report).toMatchObject({
      tcgplayerRows: 0,
      tcgplayerByFinish: { nonfoil: 0, foil: 0, etched: 0 },
      oddRecords: [],
    });
    expect(await fail(fake)).toContain("MTGJSON's price file has no TCGplayer prices");
  });

  it("downloads and reads the real files' worth of steps without touching the database", async () => {
    const fake = fakeMtgjson();
    const report = await check(fake);
    expect(report).toMatchObject({
      date: "2026-10-28",
      version: "5.3.0+20261028",
      identifierRows: IDENTIFIER_ROWS,
      withoutScryfallId: 0,
      priceRows: PRICE_ROWS,
      tcgplayerRows: TCGPLAYER_ROWS,
      tcgplayerByFinish: { nonfoil: 21, foil: 15, etched: 1 },
      oddRecords: [],
    });
    expect(report.peakMemoryMb).toBeGreaterThan(0);
    expect(fake.requests.map((r) => r.url.replace("https://mtgjson.com/api/v5/", ""))).toEqual([
      "Meta.json.sha256",
      "Meta.json",
      "csv/cardIdentifiers.csv.gz.sha256",
      "csv/cardIdentifiers.csv.gz",
      "csv/tokenIdentifiers.csv.gz.sha256",
      "csv/tokenIdentifiers.csv.gz",
      "csv/cardPrices.csv.gz.sha256",
      "csv/cardPrices.csv.gz",
    ]);
    expect(fake.requests.every((r) => r.userAgent === userAgent)).toBe(true);
    expect(fake.requests.map((r) => r.accept)).toEqual(Array.from({ length: 8 }, () => "*/*"));
  });
});

// MTGJSON builds once a day, and a card import can add a printing or a finish after the day's
// build has loaded.
describe("importPrices: a build that loaded before a card import", () => {
  const [plain, another] = [syntheticId(4), syntheticId(5)];
  const [plainUuid, anotherUuid] = [syntheticId(0xb01), syntheticId(0xb02)];
  // The printing comes in nonfoil only until its line says otherwise.
  const plainLine = (changes = {}) => syntheticPrinting(4, { finishes: ["nonfoil"], ...changes });
  const cards = fakeScryfall();
  async function importCards(lines: string[]) {
    Object.assign(cards.state, {
      updatedAt: dayAfter(cards.state.updatedAt),
      lines: [...fixtureLines, ...lines],
    });
    const outcome = await importScryfall({ db: database.db, client: clientFor(cards) });
    if (outcome.status !== "succeeded") throw new Error(`the card import: ${outcome.status}`);
  }
  // The day's build, with prices for the printing in both finishes and for another printing.
  const build = () =>
    fakeMtgjson({
      prices: [
        ...priceLines,
        priceRow({ uuid: plainUuid, price: "1.00" }),
        priceRow({ uuid: plainUuid, finish: "foil", price: "2.00" }),
        priceRow({ uuid: anotherUuid, price: "3.00" }),
      ],
      cardIdentifiers: [
        ...cardIdentifierLines,
        identifierRow({ uuid: plainUuid, scryfallId: plain }),
        identifierRow({ uuid: anotherUuid, scryfallId: another }),
      ],
    });
  // Whether a run asked for more than which build there is.
  const downloads = (fake: Fake) =>
    fake.requests.splice(0).some(({ url }) => url.endsWith("cardPrices.csv.gz"));
  async function skips(fake: Fake) {
    fake.requests.length = 0;
    expect(await run(fake)).toMatchObject({ status: "unchanged" });
    expect(downloads(fake)).toBe(false);
  }

  beforeEach(async () => {
    await database.rows(sql`DELETE FROM card_printing WHERE scryfall_id IN (${plain}, ${another})`);
  });

  it("is read again once when the import added a printing, and prices it", async () => {
    const fake = build();
    await load(fake);
    await skips(fake);

    await importCards([plainLine()]);
    const { counts } = await load(fake);
    expect(counts).toMatchObject({
      ...{ readAgain: true, added: 1, changed: 0, redated: 0 },
      ...{ finishNotOnPrinting: 1, notInCatalogue: 1 },
    });
    expect((await priceTable())[plain]).toEqual({ nonfoil: "1.00" });
    expect((await runs()).at(-1)!.counts).toMatchObject({ readAgain: true });
    await skips(fake);
  });

  it("is read again once when the import added a finish to a printing", async () => {
    await importCards([plainLine()]);
    const fake = build();
    expect((await load(fake)).counts).not.toHaveProperty("readAgain");

    await importCards([plainLine({ finishes: ["foil", "nonfoil"] })]);
    expect((await load(fake)).counts).toMatchObject({ readAgain: true, added: 1 });
    expect((await priceTable())[plain]).toEqual({ nonfoil: "1.00", foil: "2.00" });
    await skips(fake);
  });

  it("is read again only once when it has no price for what the import added", async () => {
    const fake = fakeMtgjson();
    await load(fake);
    await importCards([plainLine()]);
    expect((await load(fake)).counts).toMatchObject({ readAgain: true, added: 0 });
    await skips(fake);
    await skips(fake);
  });

  it("is left alone when the import only changed, dropped or returned a printing, or dropped a finish", async () => {
    await importCards([plainLine({ finishes: ["foil", "nonfoil"] })]);
    const fake = build();
    await load(fake);
    await importCards([plainLine({ artist: "Someone else" })]);
    await skips(fake);
    await importCards([]);
    await skips(fake);
    await importCards([plainLine()]);
    await skips(fake);
  });

  it("is read by the next run when reading it again failed", async () => {
    const fake = build();
    await load(fake);
    await importCards([plainLine()]);
    fake.state.badChecksumFor = "csv/cardPrices.csv.gz";
    expect(await fail(fake)).toContain("gave up after 4 tries");
    expect((await runs()).at(-1)).toMatchObject({ status: "failed", counts: { readAgain: true } });

    fake.state.badChecksumFor = undefined;
    expect((await load(fake)).counts).toMatchObject({ readAgain: true, added: 1 });
    await skips(fake);
  });

  it("is read once more when an older version loaded it, whatever that version saw", async () => {
    await importCards([plainLine()]);
    const fake = build();
    await load(fake);
    await skips(fake);
    await importCards([plainLine({ finishes: ["foil", "nonfoil"] })]);
    // An older version logged neither the card import it saw nor a finish that one gained.
    await database.rows(sql`UPDATE import_run SET counts = counts - 'cardRun' - 'gainedFinish'`);
    expect((await load(fake)).counts).toMatchObject({ readAgain: true, added: 1 });
    await skips(fake);
  });

  it("is not read again when a newer build has loaded since", async () => {
    const fake = build();
    nextBuild(fake, "2026-10-29");
    await load(fake);
    await importCards([plainLine()]);
    nextBuild(fake, FIXTURE_DATE, priceLines);
    await skips(fake);
  });

  it("holds what MTGJSON has corrected since, when it is read again", async () => {
    const fake = build();
    await load(fake);
    await importCards([plainLine()]);
    fake.state.prices = fake.state.prices.map((line) =>
      isBoltNonfoil(line) ? priceRow({ uuid: uuids.bolt, price: "5.00" }) : line,
    );
    expect((await load(fake)).counts).toMatchObject({ readAgain: true, added: 1, changed: 1 });
    expect(priceOf(await storedPrices(), ids.bolt, "nonfoil")?.price).toBe("5.00");
  });
});
